import { eq } from "drizzle-orm";
import { tagToAspect } from "../../domain/aspects";
import { resolveMemberSettings } from "../../domain/settings";
import { buildLlmContext, type Llm, parseWithLlm, type ToolSchema, toolsFor } from "../../llm";
import { parseByRules, stripSlackMarkup, type TextContext, type ToolCall } from "../../llm/rules";
import type { MapProvider } from "../../providers/map/types";
import { actorOf, createTeam, findTeam } from "../../services/admin";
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
import {
  getSession,
  markFeedbackSent,
  saveSlackCard,
  sessionBySlackTs,
} from "../../services/recommendation";
import { issueToken } from "../../services/tokens";
import type { DB } from "../../store/db";
import { type Member, members, type Team, teams } from "../../store/schema";
import { type Actor, type ToolContext, ToolError, type ToolRegistry } from "../../tools";
import { formatResult } from "../format";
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
  log?: (msg: string) => void;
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
const CARD_TOOLS = new Set(["confirm_choice", "reroll_today", "skip_today"]);
const LINK_TTL_MS = 10 * 60_000;

export const HELP = [
  "*JMC 사용법*",
  "• 점심 카드의 버튼을 누르거나 스레드에 `2번`, `오늘은 국밥 감`, `중식 말고 다시`, `패스`처럼 답장해요.",
  "• 봇을 멘션하면 무엇이든 부탁할 수 있어요. 예: `@JMC 김밥천국 2주 동안 빼줘`",
  "• DM으로 피드백을 남길 수 있어요. 예: `어제 국밥 짰어`",
  "• `/jmc connect <팀 이름>` 이 채널을 팀에 연결 (처음 한 번)",
  "• `/jmc today` 오늘 카드 올리기 · `/jmc feedback` 피드백 DM 지금 보내기 (관리자) · `/jmc token` MCP 개인 토큰",
].join("\n");

export class SlackService {
  private pending = new Map<string, { run: (actor: Actor) => Promise<void>; expires: number }>();
  private toolSchemas: ToolSchema[];

  constructor(private d: SlackDeps) {
    this.toolSchemas = d.registry.schemas();
  }

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  private log(msg: string): void {
    (this.d.log ?? console.log)(msg);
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
      this.log(`[slack] ${name} 실패: ${(e as Error).stack ?? e}`);
      return { kind: "error", message: "처리하다 문제가 생겼어요. 잠시 후 다시 시도해 주세요." };
    }
  }

  private async reply(where: Where, text: string, blocks?: Block[]): Promise<void> {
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
    this.pending.set(`${team.id}:${where.user}`, { run: fn, expires: Date.now() + LINK_TTL_MS });
    await this.reply(
      { ...where, ephemeral: true },
      "JMC에 같은 이름의 팀원이 있어요. 본인인가요?",
      linkPromptBlocks(
        team.id,
        r.candidates.map((m) => ({ id: m.id, name: m.name })),
      ),
    );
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
      return this.reply({ ...where, ephemeral: true }, `⚠️ ${(e as Error).message}`);
    }
    await this.reply(
      { ...where, ephemeral: true },
      yes ? `🔗 ${member.name}(으)로 연결했어요.` : `👤 ${member.name}(으)로 등록했어요.`,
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
      this.log(`[slack] ${team.name}: 카드 생성 실패 ${r.kind === "error" ? r.message : ""}`);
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
        text: "🍚 오늘은 추천할 수 있는 지점이 없어요. 지점을 추가하거나 밴·거리 조건을 확인해 주세요.",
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
      if (r.kind === "error") return this.reply({ ...where, ephemeral: true }, `⚠️ ${r.message}`);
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
    if (!team)
      return this.reply(
        { ...where, ephemeral: true },
        "이 채널은 아직 팀에 연결되지 않았어요. `/jmc connect <팀 이름>`으로 연결해 주세요.",
      );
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
    if (!member || !team)
      return this.reply(
        where,
        "아직 팀에 등록되지 않았어요. 점심 채널에서 JMC 카드에 반응하거나 봇을 멘션하면 자동으로 등록돼요.",
      );
    await this.handleText(team, actorOf(member), text, "dm", where);
  }

  private findPlaces(actor: Actor, query: string) {
    return this.d.registry
      .invoke("search_places", { query, limit: 5 }, this.ctx(actor))
      .then((r) => (r.status === "ok" ? (r.result as any[]) : []))
      .catch(() => []);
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

    // rules first: instant and need no LLM
    let calls: ToolCall[] | null = await parseByRules(text, {
      context,
      candidates,
      findPlaces: (q) => this.findPlaces(actor, q),
    });

    if (!calls && this.d.llm) {
      try {
        const parsed = await parseWithLlm(this.d.llm, {
          text,
          context: await buildLlmContext(this.d.registry, this.ctx(actor), team, text),
          tools: toolsFor(context, this.toolSchemas),
        });
        if (parsed.calls.length === 0)
          return this.reply(
            where,
            parsed.text || "무엇을 도와드릴지 잘 모르겠어요. `도움말`이라고 보내 보세요.",
          );
        calls = parsed.calls;
      } catch (e) {
        this.log(`[slack] LLM 실패: ${(e as Error).message}`);
        return this.reply(
          where,
          "⚠️ 자연어 해석에 실패했어요. 버튼이나 짧은 답장(`2번`, 지점 이름)을 써 주세요.",
        );
      }
    }
    if (!calls)
      return this.reply(
        where,
        this.d.llm
          ? "무엇을 도와드릴지 잘 모르겠어요."
          : "알아듣지 못했어요. 이 서버에는 LLM이 설정되지 않아 `2번`, 지점 이름, `다시`, `패스` 같은 짧은 답장과 버튼만 이해해요.",
      );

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
    if (r.kind === "error") return this.reply(where, `⚠️ ${r.message}`);
    if (r.kind === "confirm")
      return this.reply(where, r.summary, confirmBlocks(team.id, r.summary, r.token));

    if (CARD_TOOLS.has(call.name)) await this.afterCardTool(team, call.name, r.result);
    let text = formatResult(call.name, r.result);
    if (call.name === "reroll_today") text = "🔄 다시 뽑았어요. 카드를 고쳤어요.";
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
        question: `*${esc(r.result.place.name)}* 어땠어요?`,
      });
      await this.d.slack.post({ channel: where.channel, ...form });
    }
  }

  // ── confirmation and undo buttons ──────────────────────────────────────────

  async onConfirmButton(where: Where, value: string, accept: boolean): Promise<void> {
    const [teamId = "", token = ""] = value.split("|");
    const team = this.teamById(teamId);
    if (!team) return;
    if (!accept) return this.reply({ ...where, ephemeral: true }, "취소했어요.");
    await this.withMember(team, { ...where, ephemeral: true }, async (actor) => {
      const r = await this.run(actor, "confirm", { token });
      if (r.kind === "error") return this.reply({ ...where, ephemeral: true }, `⚠️ ${r.message}`);
      if (r.kind !== "ok") return;
      const inner = r.result;
      if (CARD_TOOLS.has(inner.tool)) await this.afterCardTool(team, inner.tool, inner.result);
      await this.reply(where, `✅ ${formatResult(inner.tool, inner.result)}`);
    });
  }

  async onUndoButton(where: Where, value: string): Promise<void> {
    const [teamId = "", eventId = ""] = value.split("|");
    const team = this.teamById(teamId);
    if (!team) return;
    await this.withMember(team, { ...where, ephemeral: true }, async (actor) => {
      const r = await this.run(actor, "undo", { event_id: Number(eventId) });
      if (r.kind === "error") return this.reply({ ...where, ephemeral: true }, `⚠️ ${r.message}`);
      await this.reply({ ...where, ephemeral: true }, "↩️ 되돌렸어요.");
      await this.refreshCard(team);
    });
  }

  // ── feedback DMs (5.2) ─────────────────────────────────────────────────────

  /** One DM per active, Slack-linked member who didn't skip and didn't turn DMs off. Never repeated. */
  async sendFeedbackDms(team: Team): Promise<number> {
    const t = await this.run(this.system(team), "get_today", {});
    if (t.kind !== "ok") return 0;
    const session = getSession(this.d.db, team.id, t.result.date);
    if (!session) return 0;
    markFeedbackSent(this.d.db, session.id, this.now());

    const skipped = new Set(session.skippedMemberIds);
    const targets = teamMembers(this.d.db, team.id).filter(
      (m) => m.slackUserId && !skipped.has(m.id) && resolveMemberSettings(m.settings).feedbackDm,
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
        this.log(`[slack] ${m.name} DM 실패: ${(e as Error).message}`);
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
        text: "별점이나 태그를 하나 이상 골라 주세요.",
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
        ? `💬 고마워요! ${r.result.place.name} 피드백을 저장했어요.${rating ? ` ${"★".repeat(rating)}` : ""}`
        : `⚠️ ${r.kind === "error" ? r.message : "확인이 필요해요."}`;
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
        text: `⚠️ ${r.kind === "error" ? r.message : "확인이 필요해요."}`,
      });
    await this.d.slack.update({
      channel: msg.channel,
      ts: msg.ts,
      ...feedbackForm({
        teamId: v.teamId,
        date: v.date,
        place: { id: r.result.place.id, name: r.result.place.name },
        question: `📍 *${esc(r.result.place.name)}* 방문으로 기록했어요. 어땠어요?`,
      }),
    });
  }

  async onFeedbackOther(msg: { channel: string; ts: string }) {
    await this.d.slack.update({
      channel: msg.channel,
      ts: msg.ts,
      text: "어디 가셨는지 지점 이름으로 답장해 주세요. 예: `김밥천국`",
    });
  }

  async onFeedbackNone(msg: { channel: string; ts: string }) {
    await this.d.slack.update({
      channel: msg.channel,
      ts: msg.ts,
      text: "알겠어요. 다음에 또 물어볼게요. 🙂",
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
    if (sub === "token" || sub === "토큰") return this.issueTokenFor(team, w);
    if (!team)
      return this.reply(
        w,
        "이 채널은 아직 팀에 연결되지 않았어요. `/jmc connect <팀 이름>`으로 연결해 주세요.",
      );
    if (sub === "today" || sub === "오늘")
      return this.withMember(team, w, async () => {
        await this.postLunchCard(team);
        await this.reply(w, "🍚 오늘 카드를 올렸어요.");
      });
    if (sub === "feedback" || sub === "피드백")
      return this.withMember(team, w, async (actor) => {
        if (actor.role !== "admin") return this.reply(w, "관리자만 할 수 있어요.");
        const n = await this.sendFeedbackDms(team);
        await this.reply(w, `💬 피드백 DM을 ${n}명에게 보냈어요.`);
      });
    // anything else: treat as a mention
    return this.withMember(team, w, (actor) => this.handleText(team, actor, text, "mention", w));
  }

  /**
   * `/jmc token`: a personal MCP token, shown only to the caller (ephemeral). In a DM or an
   * unconnected channel the user's first team is used.
   */
  private async issueTokenFor(channelTeam: Team | null, where: Where): Promise<void> {
    const team =
      channelTeam ??
      (() => {
        const m = this.d.db.select().from(members).where(eq(members.slackUserId, where.user)).get();
        return m ? this.teamById(m.teamId) : null;
      })();
    if (!team) return this.reply(where, "먼저 점심 채널에서 JMC를 써서 팀원으로 등록해 주세요.");
    await this.withMember(team, where, async (actor) => {
      const member = memberBySlackId(this.d.db, team.id, where.user);
      if (!member || member.id !== actor.memberId) return;
      const { token, row } = issueToken(this.d.db, member, {
        label: "Slack에서 발급",
        now: this.now(),
      });
      const until = row.expiresAt ? row.expiresAt.toISOString().slice(0, 10) : "없음";
      await this.reply(
        where,
        [
          `🔑 *${esc(member.name)}*님의 MCP 토큰이에요. 이 메시지는 본인에게만 보이고 다시 보여드릴 수 없어요.`,
          `\`${token}\``,
          `만료: ${until} · 폐기: CLI \`jmc token revoke ${row.id}\``,
          "Claude/Codex 설정: 원격 MCP 주소에 `Authorization: Bearer <토큰>` 헤더, 또는 `jmc mcp --server <주소> --token <토큰>`",
        ].join("\n"),
      );
    });
  }

  /** `/jmc connect <team>`: new team → the caller is its first admin; existing team → admins only. */
  private async connect(where: Where, teamName: string): Promise<void> {
    if (!teamName) return this.reply(where, "팀 이름을 적어 주세요. 예: `/jmc connect 우리팀`");
    const db = this.d.db;
    const current = this.teamOfChannel(where.channel);
    if (current && current.name !== teamName)
      return this.reply(where, `이 채널은 이미 '${current.name}' 팀에 연결돼 있어요.`);

    const displayName = await this.d.slack.displayName(where.user);
    const existing = findTeam(db, teamName);
    const finish = async (team: Team, admin: Member) => {
      try {
        connectSlackChannel(db, team, where.channel, admin);
      } catch (e) {
        return this.reply(where, `⚠️ ${(e as Error).message}`);
      }
      const lunch = (team.settings as any)?.lunchTime ?? "12:00";
      await this.d.slack.post({
        channel: where.channel,
        text: `✅ 이 채널을 '${team.name}' 팀에 연결했어요. 근무일 ${lunch}에 점심 카드가 올라와요. 관리자: ${admin.name}`,
      });
    };

    if (!existing) {
      const team = createTeam(db, teamName);
      const admin = registerSlackMember(db, team, { slackUserId: where.user, displayName });
      return finish(team, admin);
    }

    const known = memberBySlackId(db, existing.id, where.user);
    const refuse = () =>
      this.reply(
        where,
        `'${existing.name}' 팀의 관리자만 연결할 수 있어요. 관리자라면 CLI에서 \`jmc member add <내 이름> --slack ${where.user}\`로 Slack 계정을 연결한 뒤 다시 실행하세요.`,
      );
    if (known) return known.role === "admin" ? finish(existing, known) : refuse();

    const candidates = teamMembers(db, existing.id, { includeInactive: true }).filter(
      (m) => m.slackUserId === null && sameName(m.name, displayName),
    );
    if (candidates.length === 0) return refuse();
    this.pending.set(`${existing.id}:${where.user}`, {
      expires: Date.now() + LINK_TTL_MS,
      run: async (actor) => {
        const m = memberBySlackId(db, existing.id, where.user);
        if (!m || actor.role !== "admin") return refuse();
        await finish(existing, m);
      },
    });
    await this.reply(
      where,
      "JMC에 같은 이름의 팀원이 있어요. 본인인가요?",
      linkPromptBlocks(
        existing.id,
        candidates.map((m) => ({ id: m.id, name: m.name })),
      ),
    );
  }
}
