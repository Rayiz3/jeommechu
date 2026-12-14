import { App, LogLevel } from "@slack/bolt";
import type { Llm } from "../../llm";
import type { Log } from "../../logger";
import type { MapProvider } from "../../providers/map/types";
import type { DB } from "../../store/db";
import type { ToolRegistry } from "../../tools";
import { type SlackPort, SlackService } from "./service";

type WebClient = App["client"];

/** Bolt wiring only (Socket Mode, DESIGN.md 11.1). Behaviour lives in `SlackService`. */

export function webClientPort(client: WebClient): SlackPort {
  const names = new Map<string, { name: string; at: number }>();
  return {
    async post(msg) {
      const r = await client.chat.postMessage({ ...msg, blocks: msg.blocks as any });
      return { channel: String(r.channel), ts: String(r.ts) };
    },
    async update(msg) {
      await client.chat.update({ ...msg, blocks: (msg.blocks ?? []) as any });
    },
    async ephemeral(msg) {
      await client.chat.postEphemeral({ ...msg, blocks: msg.blocks as any });
    },
    async openDm(user) {
      const r = await client.conversations.open({ users: user });
      return String(r.channel?.id);
    },
    async displayName(user) {
      const hit = names.get(user);
      if (hit && Date.now() - hit.at < 3_600_000) return hit.name;
      const r = await client.users.info({ user });
      const p = r.user?.profile;
      const name = p?.display_name || p?.real_name || r.user?.name || user;
      names.set(user, { name, at: Date.now() });
      return name;
    },
  };
}

export interface SlackOptions {
  db: DB;
  registry: ToolRegistry;
  llm: Llm | null;
  map?: MapProvider | null;
  botToken: string;
  appToken: string;
  publicUrl?: string | null;
  log?: Log;
}

export async function startSlack(opts: SlackOptions) {
  const log: Log = opts.log ?? ((msg) => console.log(msg));
  const app = new App({
    token: opts.botToken,
    appToken: opts.appToken,
    socketMode: true,
    logLevel: LogLevel.WARN,
    // verify tokens in `init()` below, so a bad token is a caught error, not an unhandled rejection
    deferInitialization: true,
  });
  await app.init();
  const svc = new SlackService({
    db: opts.db,
    registry: opts.registry,
    slack: webClientPort(app.client),
    llm: opts.llm,
    map: opts.map,
    publicUrl: opts.publicUrl,
    log,
  });
  const auth = await app.client.auth.test();
  const botUserId = String(auth.user_id);

  const guard =
    (fn: (args: any) => Promise<void>) =>
    async (args: any): Promise<void> => {
      try {
        await fn(args);
      } catch (e) {
        log(`[slack] 처리 실패: ${(e as Error).stack ?? e}`, "error");
      }
    };

  // ── buttons ────────────────────────────────────────────────────────────────
  const where = (body: any) => ({
    channel: String(body.channel?.id ?? body.container?.channel_id),
    user: String(body.user.id),
    thread_ts: body.message?.thread_ts,
  });
  const msgOf = (body: any) => ({
    channel: String(body.channel?.id ?? body.container?.channel_id),
    ts: String(body.message?.ts ?? body.container?.message_ts),
    user: String(body.user.id),
  });
  const value = (action: any) => String(action.value ?? "");

  app.action(
    /^jmc_pick_\d+$/,
    guard(async ({ ack, body, action }) => {
      await ack();
      await svc.onCardButton(where(body), "pick", value(action));
    }),
  );
  app.action(
    "jmc_reroll",
    guard(async ({ ack, body }) => {
      await ack();
      await svc.onCardButton(where(body), "reroll");
    }),
  );
  app.action(
    "jmc_skip",
    guard(async ({ ack, body }) => {
      await ack();
      await svc.onCardButton(where(body), "skip");
    }),
  );
  app.action(
    /^jmc_link_yes_\d+$/,
    guard(async ({ ack, body, action }) => {
      await ack();
      await svc.onLinkAnswer(where(body), value(action), true);
    }),
  );
  app.action(
    "jmc_link_no",
    guard(async ({ ack, body, action }) => {
      await ack();
      await svc.onLinkAnswer(where(body), value(action), false);
    }),
  );
  app.action(
    "jmc_confirm",
    guard(async ({ ack, body, action }) => {
      await ack();
      await svc.onConfirmButton(where(body), value(action), true);
    }),
  );
  app.action(
    "jmc_cancel",
    guard(async ({ ack, body, action }) => {
      await ack();
      await svc.onConfirmButton(where(body), value(action), false);
    }),
  );
  app.action(
    "jmc_undo",
    guard(async ({ ack, body, action }) => {
      await ack();
      await svc.onUndoButton(where(body), value(action));
    }),
  );
  app.action(
    "jmc_fb_submit",
    guard(async ({ ack, body, action }) => {
      await ack();
      await svc.onFeedbackSubmit(msgOf(body), value(action), body.state?.values);
    }),
  );
  app.action(
    /^jmc_fb_place_\d+$/,
    guard(async ({ ack, body, action }) => {
      await ack();
      await svc.onFeedbackPlace(msgOf(body), value(action));
    }),
  );
  app.action(
    "jmc_fb_other",
    guard(async ({ ack, body }) => {
      await ack();
      await svc.onFeedbackOther(msgOf(body));
    }),
  );
  app.action(
    "jmc_fb_none",
    guard(async ({ ack, body, action }) => {
      await ack();
      await svc.onFeedbackNone(msgOf(body), value(action));
    }),
  );
  // selecting stars or tags only changes the form state; it is read on "보내기"
  app.action(/^jmc_fb_(rating|tags)$/, async ({ ack }: any) => {
    await ack();
  });

  // ── messages ───────────────────────────────────────────────────────────────
  app.event(
    "app_mention",
    guard(async ({ event }) => {
      await svc.onMention(
        { channel: event.channel, user: event.user, thread_ts: event.thread_ts ?? event.ts },
        event.text ?? "",
      );
    }),
  );
  app.message(
    guard(async ({ message }) => {
      const m = message as any;
      if (m.subtype && m.subtype !== "thread_broadcast") return;
      if (m.bot_id || !m.user || typeof m.text !== "string") return;
      if (m.channel_type === "im") {
        await svc.onDirectMessage({ channel: m.channel, user: m.user }, m.text);
        return;
      }
      // a mention is handled by app_mention; here only plain replies in a card thread
      if (m.text.includes(`<@${botUserId}>`)) return;
      if (m.thread_ts && m.thread_ts !== m.ts)
        await svc.onThreadReply(
          { channel: m.channel, user: m.user, thread_ts: m.thread_ts },
          m.text,
        );
    }),
  );
  app.event(
    "member_left_channel",
    guard(async ({ event }) => {
      svc.onMemberLeft(event.channel, event.user);
    }),
  );

  // ── /jmc ───────────────────────────────────────────────────────────────────
  app.command(
    "/jmc",
    guard(async ({ ack, command }) => {
      await ack();
      await svc.onCommand(
        { channel: command.channel_id, user: command.user_id },
        command.text ?? "",
      );
    }),
  );

  app.error(async (e: Error) => {
    log(`[slack] 오류: ${e.message}`, "error");
  });

  await app.start();
  return { app, svc, botUserId };
}
