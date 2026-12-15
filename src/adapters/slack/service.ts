import { eq } from "drizzle-orm";
import { todayIn } from "../../core";
import { tagToAspect } from "../../domain/aspects";
import {
  checkTeamTimes,
  feedbackTimeOf,
  mergeSettings,
  resolveMemberSettings,
  resolveTeamSettings,
  type TeamSettings,
  teamSettingsSchema,
} from "../../domain/settings";
import { buildLlmContext, type Llm, parseWithLlm, type ToolSpec, toolsFor } from "../../llm";
import {
  DECLINE_FEEDBACK,
  feedbackFromText,
  parseByRules,
  parseTimeCommand,
  ratingOnly,
  stripSlackMarkup,
  type TextContext,
  type ToolCall,
} from "../../llm/rules";
import type { Log, LogLevel } from "../../logger";
import { slack as M } from "../../messages/slack";
import type { MapProvider } from "../../providers/map/types";
import { actorOf, createTeam, findTeam } from "../../services/admin";
import {
  feedbackClosed,
  feedbackSummary,
  type PendingAsk,
  pendingFeedback,
} from "../../services/feedback";
import {
  connectSlackChannel,
  deactivateSlackMember,
  findTeamBySlackChannel,
  linkSlackMember,
  memberBySlackId,
  registerSlackMember,
  resolveSlackMember,
  sameName,
  teamMembers,
} from "../../services/members";
import { createLoginCode } from "../../services/oauth";
import { activePlaces, placesByIds, rankPlaces } from "../../services/places";
import {
  getSession,
  latestCardSession,
  markFeedbackSent,
  saveSlackCard,
  sessionBySlackTs,
} from "../../services/recommendation";
import { issueToken } from "../../services/tokens";
import type { DB } from "../../store/db";
import { type Member, members, type Place, type Team, teams } from "../../store/schema";
import { type Actor, type ToolContext, ToolError, type ToolRegistry } from "../../tools";
import { formatResult, scheduleLine } from "../format";
import {
  type Block,
  cardLines,
  confirmBlocks,
  esc,
  feedbackForm,
  feedbackWhere,
  linkPromptBlocks,
  lunchCard,
  parseFbValue,
  readFeedbackState,
  SECTION_LIMIT,
  textBlocks,
} from "./blocks";

/**
 * Slack behaviour (DESIGN.md 5). Bolt-free so it can be tested with a fake `SlackPort`;
 * `app.ts` only wires Bolt events to these methods.
 */

export interface SlackPort {
  post(msg: {
    channel: string;
    text: string;
    blocks?: Block[];
    thread_ts?: string;
  }): Promise<{ channel: string; ts: string }>;
  update(msg: { channel: string; ts: string; text: string; blocks?: Block[] }): Promise<void>;
  ephemeral(msg: {
    channel: string;
    user: string;
    text: string;
    blocks?: Block[];
    thread_ts?: string;
  }): Promise<void>;
  openDm(user: string): Promise<string>;
  displayName(user: string): Promise<string>;
}

export interface SlackDeps {
  db: DB;
  registry: ToolRegistry;
  slack: SlackPort;
  llm: Llm | null;
  map?: MapProvider | null;
  now?: () => Date;
  log?: Log;
  /** Public base URL of the server (OAuth connectors), shown in `/jmc login`. */
  publicUrl?: string | null;
}

/** Where a reply goes. Ephemeral replies are seen only by `user`. */
export interface Where {
  channel: string;
  user: string;
  thread_ts?: string;
  ephemeral?: boolean;
}

type RunResult =
  | { kind: "ok"; result: any; eventId?: number }
  | { kind: "confirm"; token: string; summary: string }
  | { kind: "error"; message: string };

/** Tool results that read better in a fixed-width block. */
const TABLE_TOOLS = new Set([
  "search_places",
  "list_places",
  "list_bans",
  "get_history",
  "list_members",
  "get_place",
  "get_stats",
  "get_today",
  "recommend",
  "explain_recommendation",
]);
const FEEDBACK_ANSWER = new Set(["submit_feedback", "decline_feedback", "report_visit"]);
const CARD_TOOLS = new Set(["confirm_choice", "reroll_today", "skip_today"]);
const LINK_TTL_MS = 10 * 60_000;

export const HELP = M.help;

export class SlackService {
  private pending = new Map<string, { run: (actor: Actor) => Promise<void>; expires: number }>();
  private toolSchemas: ToolSpec[];

  readonly dispose: () => void;

  constructor(private d: SlackDeps) {
    this.toolSchemas = d.registry.schemas();
    // Feedback from any channel updates the card summary; card actions from MCP/CLI redraw it too.
    this.dispose = d.registry.onExecuted((e) => {
      const feedbackTool = e.tool === "submit_feedback" || e.tool === "decline_feedback";
      const cardTool = e.source !== "slack" && CARD_TOOLS.has(e.tool);
      if (!feedbackTool && !cardTool) return;
      const team = this.teamById(e.teamId);
      if (!team?.slackChannel) return;
      const redraw = cardTool ? this.afterCardTool(team, e.tool, e.result) : this.refreshCard(team);
      redraw.catch((err: Error) => this.log(`[slack] 카드 갱신 실패: ${err.message}`, "error"));
    });
  }

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  private log(msg: string, level?: LogLevel): void {
    if (this.d.log) this.d.log(msg, level);
    else (level === "error" ? console.error : console.log)(msg);
  }

  private ctx(actor: Actor, rawText?: string): ToolContext {
    return {
      db: this.d.db,
      actor,
      now: this.now(),
      source: "slack",
      rawText,
      map: this.d.map ?? null,
    };
  }

  /** The scheduler acts as the team itself. `system` is not a member; events still record it. */
  private system(team: Team): Actor {
    return { memberId: "system", teamId: team.id, role: "admin", name: "JMC" };
  }

  async run(actor: Actor, name: string, input: unknown, rawText?: string): Promise<RunResult> {
    try {
      const r = await this.d.registry.invoke(name, input, this.ctx(actor, rawText));
      if (r.status === "ok") return { kind: "ok", result: r.result, eventId: r.eventId };
      return { kind: "confirm", token: r.token, summary: r.summary };
    } catch (e) {
      if (e instanceof ToolError) return { kind: "error", message: e.message };
      this.log(`[slack] ${name} 실패: ${(e as Error).stack ?? e}`, "error");
      return { kind: "error", message: M.reply.failed };
    }
  }

  private async reply(where: Where, text: string, blocks?: Block[]): Promise<void> {
    try {
      await this.send(where, text, blocks);
    } catch (e) {
      if (!blocks) throw e;
      // never leave the user with silence: retry as plain, shortened text
      this.log(`[slack] 블록 전송 실패, 일반 텍스트로 다시 보냄: ${(e as Error).message}`, "warn");
      const short =
        text.length > SECTION_LIMIT ? `${text.slice(0, SECTION_LIMIT)}${M.reply.truncated}` : text;
      await this.send(where, short);
    }
  }

  private async send(where: Where, text: string, blocks?: Block[]): Promise<void> {
    if (where.ephemeral)
      await this.d.slack.ephemeral({
        channel: where.channel,
        user: where.user,
        text,
        blocks,
        thread_ts: where.thread_ts,
      });
    else
      await this.d.slack.post({ channel: where.channel, text, blocks, thread_ts: where.thread_ts });
  }

  teamOfChannel(channel: string): Team | null {
    return findTeamBySlackChannel(this.d.db, channel);
  }

  private teamById(id: string): Team | null {
    return this.d.db.select().from(teams).where(eq(teams.id, id)).get() ?? null;
  }

  // ── identity (5.4) ─────────────────────────────────────────────────────────

  /** Resolves the Slack user to a member (registering them if new) and runs `fn` as that member. */
  async withMember(team: Team, where: Where, fn: (actor: Actor) => Promise<void>): Promise<void> {
    const displayName = await this.d.slack.displayName(where.user);
    const r = resolveSlackMember(this.d.db, team, { slackUserId: where.user, displayName });
    if (r.status === "member") {
      if (r.created) this.log(`[slack] ${team.name}: 새 팀원 ${r.member.name}`);
      if (r.reactivated) this.log(`[slack] ${team.name}: ${r.member.name} 복귀`);
      return fn(actorOf(r.member));
    }
    this.keepPending(`${team.id}:${where.user}`, fn);
    await this.reply(
      { ...where, ephemeral: true },
      M.member.linkAsk,
      linkPromptBlocks(
        team.id,
        r.candidates.map((m) => ({ id: m.id, name: m.name })),
      ),
    );
  }

  /** Holds an action until the user answers the link question. Unanswered ones expire. */
  private keepPending(key: string, run: (actor: Actor) => Promise<void>): void {
    const now = Date.now();
    for (const [k, p] of this.pending) if (p.expires <= now) this.pending.delete(k);
    this.pending.set(key, { run, expires: now + LINK_TTL_MS });
  }

  async onLinkAnswer(where: Where, value: string, yes: boolean): Promise<void> {
    const [teamId = "", memberId = ""] = value.split("|");
    const team = this.teamById(teamId);
    if (!team) return;
    let member: Member;
    try {
      member = yes
        ? linkSlackMember(this.d.db, team, memberId, where.user)
        : registerSlackMember(this.d.db, team, {
            slackUserId: where.user,
            displayName: await this.d.slack.displayName(where.user),
          });
    } catch (e) {
      return this.reply({ ...where, ephemeral: true }, M.reply.error((e as Error).message));
    }
    await this.reply(
      { ...where, ephemeral: true },
      yes ? M.member.linked(member.name) : M.member.registered(member.name),
    );
    const key = `${team.id}:${where.user}`;
    const p = this.pending.get(key);
    this.pending.delete(key);
    if (p && p.expires > Date.now()) await p.run(actorOf(member));
  }

  onMemberLeft(channel: string, user: string): void {
    const team = this.teamOfChannel(channel);
    if (!team) return;
    const m = deactivateSlackMember(this.d.db, team, user, this.now());
    if (m) this.log(`[slack] ${team.name}: ${m.name} 채널 나감 → 비활성`);
  }

  // ── lunch card (5.1) ───────────────────────────────────────────────────────

  /** Opens today's session if needed and posts the card once. Later calls redraw it. */
  async postLunchCard(team: Team): Promise<void> {
    if (!team.slackChannel) return;
    const r = await this.run(this.system(team), "open_today", {});
    if (r.kind !== "ok") {
      this.log(
        `[slack] ${team.name}: 카드 생성 실패 ${r.kind === "error" ? r.message : ""}`,
        "error",
      );
      return;
    }
    const session = getSession(this.d.db, team.id, r.result.today.date)!;
    if (session.slackTs) return this.refreshCard(team);

    const lines = r.result.picks
      ? cardLines(r.result.picks)
      : cardLines(r.result.today.candidates.map((c: any) => ({ place: c.place, reasons: [] })));
    if (lines.length === 0) {
      const posted = await this.d.slack.post({
        channel: team.slackChannel,
        text: M.card.empty,
      });
      saveSlackCard(this.d.db, session.id, { ts: posted.ts, lines: [] });
      return;
    }
    const card = lunchCard({ date: session.date, lines, confirmed: null, skipped: [] });
    const posted = await this.d.slack.post({ channel: team.slackChannel, ...card });
    saveSlackCard(this.d.db, session.id, { ts: posted.ts, lines });
  }

  /** Redraws today's card from the session (after confirm, reroll, skip). */
  async refreshCard(team: Team): Promise<void> {
    if (!team.slackChannel) return;
    const r = await this.run(this.system(team), "get_today", {});
    if (r.kind !== "ok") return;
    const t = r.result;
    const session = getSession(this.d.db, team.id, t.date);
    if (!session?.slackTs) return;
    const lines = session.slackCard ?? [];
    const card = lunchCard({
      date: t.date,
      lines,
      confirmed: t.confirmed
        ? { placeId: t.confirmed.place.id, name: t.confirmed.place.name, by: t.confirmed.by }
        : null,
      skipped: t.skipped,
      feedback: feedbackSummary(this.d.db, team.id, t.date),
    });
    await this.d.slack.update({ channel: team.slackChannel, ts: session.slackTs, ...card });
  }

  private async afterCardTool(team: Team, name: string, result: any): Promise<void> {
    if (name === "reroll_today") {
      const session = getSession(this.d.db, team.id, result.today.date);
      if (session) saveSlackCard(this.d.db, session.id, { lines: cardLines(result.picks) });
    }
    await this.refreshCard(team);
  }

  async onCardButton(
    where: Where,
    kind: "pick" | "reroll" | "skip",
    placeId?: string,
  ): Promise<void> {
    const team = this.teamOfChannel(where.channel);
    if (!team) return;
    const name = { pick: "confirm_choice", reroll: "reroll_today", skip: "skip_today" }[kind];
    const input = kind === "pick" ? { place_id: placeId } : {};
    await this.withMember(team, { ...where, ephemeral: true }, async (actor) => {
      const r = await this.run(actor, name, input);
      if (r.kind === "error")
        return this.reply({ ...where, ephemeral: true }, M.reply.error(r.message));
      if (r.kind === "ok") await this.afterCardTool(team, name, r.result);
    });
  }

  // ── natural language (6) ───────────────────────────────────────────────────

  /** Thread reply under a card. Returns false when the thread is not a JMC card. */
  async onThreadReply(where: Where & { thread_ts: string }, text: string): Promise<boolean> {
    const team = this.teamOfChannel(where.channel);
    if (!team || !sessionBySlackTs(this.d.db, team.id, where.thread_ts)) return false;
    await this.withMember(team, where, (actor) =>
      this.handleText(team, actor, text, "card", where),
    );
    return true;
  }

  async onMention(where: Where, text: string): Promise<void> {
    const team = this.teamOfChannel(where.channel);
    if (!team) return this.reply({ ...where, ephemeral: true }, M.member.channelNotConnected);
    await this.withMember(team, where, (actor) =>
      this.handleText(team, actor, text, "mention", where),
    );
  }

  /** Direct message. The team is the one the user belongs to (first active membership). */
  async onDirectMessage(where: Where, text: string): Promise<void> {
    const rows = this.d.db
      .select()
      .from(members)
      .where(eq(members.slackUserId, where.user))
      .all()
      .sort((a, b) => Number(Boolean(a.deactivatedAt)) - Number(Boolean(b.deactivatedAt)));
    const member = rows[0];
    const team = member ? this.teamById(member.teamId) : null;
    if (!member || !team) return this.reply(where, M.member.notRegistered);
    const ask = this.openQuestion(team, member);
    if (ask) return this.answerQuestion(team, actorOf(member), ask, text, where);
    await this.handleText(team, actorOf(member), text, "dm", where);
  }

  /**
   * The feedback question this member can still answer by replying: the latest card's question, if
   * it went out and they have not rated or declined it. It quietly expires when the next lunch card
   * goes out; nobody is reminded (DESIGN.md 5.2).
   */
  private openQuestion(team: Team, member: Member): PendingAsk | null {
    const latest = latestCardSession(this.d.db, team.id);
    if (!latest?.feedbackSentAt) return null;
    return (
      pendingFeedback(this.d.db, team, member, this.now()).find((a) => a.date === latest.date) ??
      null
    );
  }

  /** A DM while the feedback question is open is the answer to it: saved as feedback. */
  private async answerQuestion(
    team: Team,
    actor: Actor,
    ask: PendingAsk,
    raw: string,
    where: Where,
  ): Promise<void> {
    const text = stripSlackMarkup(raw);
    if (!text || /^(help|도움말|사용법|\?)$/i.test(text)) return this.reply(where, HELP);
    if (DECLINE_FEEDBACK.test(text))
      return this.execCall(
        team,
        actor,
        { name: "decline_feedback", input: { date: ask.date } },
        raw,
        where,
        "dm",
      );

    const pool = this.placePool(team);
    // "4점" or "★★★★" about a known place: nothing to look up or interpret
    const simple = ask.placeId ? ratingOnly(text) : null;
    // a short reply naming a place: where they actually went (then the rating form follows)
    const named =
      simple === null
        ? await parseByRules(text, {
            context: "dm",
            candidates: [],
            findPlaces: (q) => this.findPlaces(pool(), q),
          })
        : null;
    if (named) {
      for (const call of named)
        await this.execCall(
          team,
          actor,
          { ...call, input: { ...call.input, date: ask.date } },
          raw,
          where,
          "dm",
        );
      return;
    }
    if (!ask.placeId) {
      const names = placesByIds(this.d.db, ask.candidateIds);
      return this.reply(
        where,
        M.feedback.whereFirst,
        feedbackWhere({
          teamId: team.id,
          date: ask.date,
          candidates: ask.candidateIds
            .map((id) => names.get(id))
            .filter((p) => p !== undefined)
            .map((p) => ({ id: p.id, name: p.name })),
        }).blocks,
      );
    }

    const note = text.slice(0, 500);
    if (this.d.llm && simple === null) {
      try {
        const place = placesByIds(this.d.db, [ask.placeId]).get(ask.placeId);
        const context = [
          `이 메시지는 ${ask.date} 점심(${place?.name ?? ""}, place_id=${ask.placeId}) 후기 질문에 대한 답장이에요.`,
          "후기라면 submit_feedback(place_id, date, rating?, aspects?)으로, 안 먹었다면 decline_feedback(date)로 바꾸세요.",
          await buildLlmContext(this.d.registry, this.ctx(actor), team, text, { places: pool() }),
        ].join("\n");
        const parsed = await parseWithLlm(this.d.llm, {
          text,
          context,
          tools: toolsFor("dm", this.toolSchemas),
        });
        if (parsed.calls.some((c) => FEEDBACK_ANSWER.has(c.name))) {
          for (const call of parsed.calls) {
            const input =
              call.name === "submit_feedback"
                ? { place_id: ask.placeId, date: ask.date, note, ...call.input }
                : call.name === "decline_feedback"
                  ? { date: ask.date, ...call.input }
                  : call.input;
            await this.execCall(team, actor, { name: call.name, input }, raw, where, "dm");
          }
          return;
        }
      } catch (e) {
        this.log(`[slack] LLM 실패, 규칙으로 저장: ${(e as Error).message}`, "warn");
      }
    }
    // without an LLM (or when it found nothing): the reply itself is the review
    const { rating = simple, tags } = feedbackFromText(text);
    const aspects = tags.map(tagToAspect).filter((a) => a !== null);
    await this.execCall(
      team,
      actor,
      {
        name: "submit_feedback",
        input: {
          place_id: ask.placeId,
          date: ask.date,
          note,
          ...(rating ? { rating } : {}),
          ...(aspects.length ? { aspects } : {}),
        },
      },
      raw,
      where,
      "dm",
    );
  }

  /** The team's places, read at most once while handling one message. */
  private placePool(team: Team): () => Place[] {
    let pool: Place[] | null = null;
    return () => {
      pool ??= activePlaces(this.d.db, team.id);
      return pool;
    };
  }

  private findPlaces(pool: Place[], query: string) {
    return rankPlaces(pool, query, 5).map((h) => ({
      id: h.place.id,
      name: h.place.name,
      match: h.score,
    }));
  }

  async handleText(
    team: Team,
    actor: Actor,
    raw: string,
    context: TextContext,
    where: Where,
  ): Promise<void> {
    const text = stripSlackMarkup(raw);
    if (!text || /^(help|도움말|사용법|\?)$/i.test(text)) return this.reply(where, HELP);

    const today = await this.run(actor, "get_today", {});
    const t = today.kind === "ok" ? today.result : null;
    const candidates = (t?.candidates ?? []).map((c: any) => ({
      placeId: c.place.id,
      name: c.place.name,
    }));

    const pool = this.placePool(team);
    // rules first: instant and need no LLM
    let calls: ToolCall[] | null = await parseByRules(text, {
      context,
      candidates,
      findPlaces: (q) => this.findPlaces(pool(), q),
    });

    if (!calls && this.d.llm) {
      try {
        const parsed = await parseWithLlm(this.d.llm, {
          text,
          context: await buildLlmContext(this.d.registry, this.ctx(actor), team, text, {
            today: t,
            places: pool(),
          }),
          tools: toolsFor(context, this.toolSchemas),
        });
        if (parsed.calls.length === 0)
          return this.reply(where, parsed.text || M.reply.notUnderstood);
        calls = parsed.calls;
      } catch (e) {
        this.log(`[slack] LLM 실패: ${(e as Error).message}`, "warn");
        return this.reply(where, M.reply.llmFailed);
      }
    }
    if (!calls) return this.reply(where, this.d.llm ? M.reply.notUnderstoodShort : M.reply.noLlm);

    for (const call of calls) await this.execCall(team, actor, call, raw, where, context);
  }

  private async execCall(
    team: Team,
    actor: Actor,
    call: ToolCall,
    raw: string,
    where: Where,
    context: TextContext,
  ): Promise<void> {
    if (call.name === "confirm") return; // never from text
    const r = await this.run(actor, call.name, call.input, raw);
    if (r.kind === "error") return this.reply(where, M.reply.error(r.message));
    if (r.kind === "confirm")
      return this.reply(where, r.summary, confirmBlocks(team.id, r.summary, r.token));

    if (CARD_TOOLS.has(call.name)) await this.afterCardTool(team, call.name, r.result);
    let text = formatResult(call.name, r.result);
    if (call.name === "reroll_today") text = M.card.rerolled;
    if (TABLE_TOOLS.has(call.name)) text = `\`\`\`${text}\`\`\``;
    const def = this.d.registry.get(call.name);
    const undo =
      r.eventId !== undefined && def.undo && !CARD_TOOLS.has(call.name)
        ? { teamId: team.id, eventId: r.eventId }
        : undefined;
    await this.reply(where, text, textBlocks(text, undo));

    // a place named in a DM is where they went: offer the rating form right away
    if (context === "dm" && call.name === "report_visit") {
      const form = feedbackForm({
        teamId: team.id,
        date: r.result.date,
        place: { id: r.result.place.id, name: r.result.place.name },
        question: M.feedback.questionShort(esc(r.result.place.name)),
      });
      await this.d.slack.post({ channel: where.channel, ...form });
    }
  }

  // ── confirmation and undo buttons ──────────────────────────────────────────

  async onConfirmButton(where: Where, value: string, accept: boolean): Promise<void> {
    const [teamId = "", token = ""] = value.split("|");
    const team = this.teamById(teamId);
    if (!team) return;
    if (!accept) return this.reply({ ...where, ephemeral: true }, M.reply.cancelled);
    await this.withMember(team, { ...where, ephemeral: true }, async (actor) => {
      const r = await this.run(actor, "confirm", { token });
      if (r.kind === "error")
        return this.reply({ ...where, ephemeral: true }, M.reply.error(r.message));
      if (r.kind !== "ok") return;
      const inner = r.result;
      if (CARD_TOOLS.has(inner.tool)) await this.afterCardTool(team, inner.tool, inner.result);
      await this.reply(where, M.reply.done(formatResult(inner.tool, inner.result)));
    });
  }

  async onUndoButton(where: Where, value: string): Promise<void> {
    const [teamId = "", eventId = ""] = value.split("|");
    const team = this.teamById(teamId);
    if (!team) return;
    await this.withMember(team, { ...where, ephemeral: true }, async (actor) => {
      const r = await this.run(actor, "undo", { event_id: Number(eventId) });
      if (r.kind === "error")
        return this.reply({ ...where, ephemeral: true }, M.reply.error(r.message));
      await this.reply({ ...where, ephemeral: true }, M.reply.undone);
      await this.refreshCard(team);
    });
  }

  // ── feedback DMs (5.2) ─────────────────────────────────────────────────────

  /** One DM per active, Slack-linked member who didn't skip and didn't turn DMs off. Never repeated. */
  async sendFeedbackDms(team: Team): Promise<number> {
    const t = await this.run(this.system(team), "get_today", {});
    if (t.kind !== "ok") return 0;
    const session = getSession(this.d.db, team.id, t.result.date);
    // the question goes out once a day; members who don't answer are not reminded
    if (!session || session.feedbackSentAt) return 0;
    markFeedbackSent(this.d.db, session.id, this.now());

    const skipped = new Set(session.skippedMemberIds);
    // members who already answered (from any channel) or declined are not asked again
    const targets = teamMembers(this.d.db, team.id).filter(
      (m) =>
        m.slackUserId &&
        !skipped.has(m.id) &&
        resolveMemberSettings(m.settings).feedbackDm &&
        !feedbackClosed(this.d.db, team.id, m.id, t.result.date),
    );
    const confirmed = t.result.confirmed?.place;
    const msg = confirmed
      ? feedbackForm({ teamId: team.id, date: t.result.date, place: confirmed })
      : feedbackWhere({
          teamId: team.id,
          date: t.result.date,
          candidates: t.result.candidates.map((c: any) => ({ id: c.place.id, name: c.place.name })),
        });
    let sent = 0;
    for (const m of targets) {
      try {
        const channel = await this.d.slack.openDm(m.slackUserId!);
        await this.d.slack.post({ channel, ...msg });
        sent++;
      } catch (e) {
        this.log(`[slack] ${m.name} DM 실패: ${(e as Error).message}`, "error");
      }
    }
    return sent;
  }

  private memberOf(teamId: string, user: string): { team: Team; actor: Actor } | null {
    const team = this.teamById(teamId);
    const m = team ? memberBySlackId(this.d.db, team.id, user) : null;
    return team && m ? { team, actor: actorOf(m) } : null;
  }

  async onFeedbackSubmit(
    msg: { channel: string; ts: string; user: string },
    value: string,
    stateValues: unknown,
  ): Promise<void> {
    const v = parseFbValue(value);
    const who = this.memberOf(v.teamId, msg.user);
    if (!who) return;
    const { rating, tags } = readFeedbackState(stateValues);
    if (rating === null && tags.length === 0)
      return this.d.slack.ephemeral({
        channel: msg.channel,
        user: msg.user,
        text: M.feedback.pickSomething,
      });
    const aspects = tags.map(tagToAspect).filter((a) => a !== null);
    const r = await this.run(who.actor, "submit_feedback", {
      place_id: v.placeId,
      date: v.date,
      ...(rating !== null ? { rating } : {}),
      ...(aspects.length ? { aspects } : {}),
    });
    const text =
      r.kind === "ok"
        ? M.feedback.saved(r.result.place.name, rating)
        : M.reply.error(r.kind === "error" ? r.message : M.reply.needsConfirm);
    await this.d.slack.update({
      channel: msg.channel,
      ts: msg.ts,
      text,
      blocks: textBlocks(
        text,
        r.kind === "ok" && r.eventId !== undefined
          ? { teamId: v.teamId, eventId: r.eventId }
          : undefined,
      ),
    });
  }

  /** "Where did you eat?" → a candidate button: record the visit, then ask for the rating. */
  async onFeedbackPlace(msg: { channel: string; ts: string; user: string }, value: string) {
    const v = parseFbValue(value);
    const who = this.memberOf(v.teamId, msg.user);
    if (!who) return;
    const r = await this.run(who.actor, "report_visit", { place_id: v.placeId, date: v.date });
    if (r.kind !== "ok")
      return this.d.slack.update({
        channel: msg.channel,
        ts: msg.ts,
        text: M.reply.error(r.kind === "error" ? r.message : M.reply.needsConfirm),
      });
    await this.d.slack.update({
      channel: msg.channel,
      ts: msg.ts,
      ...feedbackForm({
        teamId: v.teamId,
        date: v.date,
        place: { id: r.result.place.id, name: r.result.place.name },
        question: M.feedback.questionAfterVisit(esc(r.result.place.name)),
      }),
    });
  }

  async onFeedbackOther(msg: { channel: string; ts: string }) {
    await this.d.slack.update({
      channel: msg.channel,
      ts: msg.ts,
      text: M.feedback.askPlaceName,
    });
  }

  async onFeedbackNone(msg: { channel: string; ts: string; user: string }, value = "") {
    const v = value ? parseFbValue(value) : null;
    const who = v ? this.memberOf(v.teamId, msg.user) : null;
    if (v && who) await this.run(who.actor, "decline_feedback", { date: v.date });
    await this.d.slack.update({
      channel: msg.channel,
      ts: msg.ts,
      text: M.feedback.declined,
    });
  }

  // ── /jmc ───────────────────────────────────────────────────────────────────

  async onCommand(where: Where, text: string): Promise<void> {
    const w: Where = { ...where, ephemeral: true };
    const [sub = "", ...rest] = text.trim().split(/\s+/);
    const arg = rest.join(" ").trim();
    if (sub === "" || sub === "help" || sub === "도움말") return this.reply(w, HELP);
    if (sub === "connect" || sub === "연결") return this.connect(w, arg);
    const team = this.teamOfChannel(where.channel);
    if (sub === "token" || sub === "토큰") return this.issueTokenFor(team, w, "token");
    if (sub === "login" || sub === "로그인") return this.issueTokenFor(team, w, "login");
    if (!team) return this.reply(w, M.member.channelNotConnected);
    if (sub === "today" || sub === "오늘")
      return this.withMember(team, w, async () => {
        await this.postLunchCard(team);
        await this.reply(w, M.command.cardPosted);
      });
    if (sub === "feedback" || sub === "피드백")
      return this.withMember(team, w, async (actor) => {
        if (actor.role !== "admin") return this.reply(w, M.command.adminOnly);
        const session = getSession(this.d.db, team.id, todayIn(team.timezone, this.now()));
        if (session?.feedbackSentAt) return this.reply(w, M.command.feedbackAlreadySent);
        const n = await this.sendFeedbackDms(team);
        await this.reply(w, M.command.feedbackSent(n));
      });
    if (sub === "time" || sub === "시간" || sub === "시각")
      return this.withMember(team, w, (actor) => this.timeCommand(team, actor, arg, w));
    // anything else: treat as a mention
    return this.withMember(team, w, (actor) => this.handleText(team, actor, text, "mention", w));
  }

  /** `/jmc time`: show or change when the lunch card and the feedback question go out. */
  private async timeCommand(team: Team, actor: Actor, arg: string, w: Where): Promise<void> {
    const cmd = parseTimeCommand(arg);
    const current = resolveTeamSettings(team.settings);
    const schedule = (s: TeamSettings) => ({ lunchAt: s.lunchTime, feedbackAt: feedbackTimeOf(s) });
    if (cmd.kind === "error") return this.reply(w, cmd.message);
    if (cmd.kind === "show") {
      const how = current.feedbackTime
        ? M.command.timeFixed
        : M.command.timeDelay(current.feedbackDelayMinutes);
      return this.reply(w, M.command.timeShow(scheduleLine(schedule(current)), how));
    }
    if (actor.role !== "admin") return this.reply(w, M.command.timeAdminOnly);
    // check before asking for confirmation
    const next = teamSettingsSchema.safeParse(mergeSettings(team.settings, cmd.patch));
    const problem = next.success ? checkTeamTimes(next.data) : M.command.badSettings;
    if (problem) return this.reply(w, M.reply.error(problem));
    await this.execCall(
      team,
      actor,
      { name: "update_settings", input: { scope: "team", patch: cmd.patch } },
      `/jmc time ${arg}`,
      w,
      "mention",
    );
  }

  /**
   * `/jmc token`: a personal MCP token, shown only to the caller (ephemeral). In a DM or an
   * unconnected channel the user's first team is used.
   */
  private async issueTokenFor(
    channelTeam: Team | null,
    where: Where,
    kind: "token" | "login",
  ): Promise<void> {
    const team =
      channelTeam ??
      (() => {
        const m = this.d.db.select().from(members).where(eq(members.slackUserId, where.user)).get();
        return m ? this.teamById(m.teamId) : null;
      })();
    if (!team) return this.reply(where, M.member.registerFirst);
    await this.withMember(team, where, async (actor) => {
      const member = memberBySlackId(this.d.db, team.id, where.user);
      if (!member || member.id !== actor.memberId) return;
      if (kind === "login") {
        const { code } = createLoginCode(this.d.db, member, this.now());
        const url = this.d.publicUrl ? `${this.d.publicUrl.replace(/\/$/, "")}/mcp` : null;
        await this.reply(where, M.token.loginCode(esc(member.name), code, url));
        return;
      }
      const { token, row } = issueToken(this.d.db, member, {
        label: M.token.label,
        now: this.now(),
      });
      const until = row.expiresAt ? row.expiresAt.toISOString().slice(0, 10) : null;
      await this.reply(where, M.token.issued(esc(member.name), token, until, row.id));
    });
  }

  /** `/jmc connect <team>`: new team → the caller is its first admin; existing team → admins only. */
  private async connect(where: Where, teamName: string): Promise<void> {
    if (!teamName) return this.reply(where, M.command.connectNeedsName);
    const db = this.d.db;
    const current = this.teamOfChannel(where.channel);
    if (current && current.name !== teamName)
      return this.reply(where, M.command.connectAlready(current.name));

    const displayName = await this.d.slack.displayName(where.user);
    const existing = findTeam(db, teamName);
    const finish = async (team: Team, admin: Member) => {
      try {
        connectSlackChannel(db, team, where.channel, admin);
      } catch (e) {
        return this.reply(where, M.reply.error((e as Error).message));
      }
      const s = resolveTeamSettings(team.settings);
      await this.d.slack.post({
        channel: where.channel,
        text: M.command.connected(team.name, s.lunchTime, feedbackTimeOf(s), admin.name),
      });
    };

    if (!existing) {
      const team = createTeam(db, teamName);
      const admin = registerSlackMember(db, team, { slackUserId: where.user, displayName });
      return finish(team, admin);
    }

    const known = memberBySlackId(db, existing.id, where.user);
    const refuse = () => this.reply(where, M.command.connectAdminOnly(existing.name, where.user));
    if (known) return known.role === "admin" ? finish(existing, known) : refuse();

    const candidates = teamMembers(db, existing.id, { includeInactive: true }).filter(
      (m) => m.slackUserId === null && sameName(m.name, displayName),
    );
    if (candidates.length === 0) return refuse();
    this.keepPending(`${existing.id}:${where.user}`, async (actor) => {
      const m = memberBySlackId(db, existing.id, where.user);
      if (!m || actor.role !== "admin") return refuse();
      await finish(existing, m);
    });
    await this.reply(
      where,
      M.member.linkAsk,
      linkPromptBlocks(
        existing.id,
        candidates.map((m) => ({ id: m.id, name: m.name })),
      ),
    );
  }
}
