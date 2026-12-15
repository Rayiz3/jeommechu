import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it } from "vitest";
import { type Block, chunkText } from "../src/adapters/slack/blocks";
import { type SlackPort, SlackService } from "../src/adapters/slack/service";
import { resolveTeamSettings } from "../src/domain/settings";
import { aiSdkBackend, type Llm } from "../src/llm";
import { actorOf, createTeam, findTeam } from "../src/services/admin";
import { insertMember, memberBySlackId, teamMembers } from "../src/services/members";
import { signIn } from "../src/services/oauth";
import { getSession } from "../src/services/recommendation";
import { verifyToken } from "../src/services/tokens";
import { type DB, openDb } from "../src/store/db";
import { feedback, type Team } from "../src/store/schema";
import { createRegistry } from "../src/tools";

const NOON = new Date("2026-12-14T03:00:00Z"); // Monday 12:00 KST
const C = "C_LUNCH";

type Msg = { channel: string; text: string; blocks?: Block[]; thread_ts?: string; ts?: string };

class FakeSlack implements SlackPort {
  seq = 100;
  posts: Msg[] = [];
  updates: Msg[] = [];
  ephemerals: (Msg & { user: string })[] = [];
  constructor(private names: Record<string, string>) {}
  /** Rejects the next message that carries blocks, as Slack does with invalid_blocks. */
  failBlocks = false;
  async post(m: Msg) {
    if (this.failBlocks && m.blocks) {
      this.failBlocks = false;
      throw new Error("An API error occurred: invalid_blocks");
    }
    const ts = String(++this.seq);
    this.posts.push({ ...m, ts });
    return { channel: m.channel, ts };
  }
  async update(m: Msg & { ts: string }) {
    this.updates.push(m);
  }
  async ephemeral(m: Msg & { user: string }) {
    this.ephemerals.push(m);
  }
  async openDm(user: string) {
    return `D_${user}`;
  }
  async displayName(user: string) {
    return this.names[user] ?? user;
  }
  lastEphemeral() {
    return this.ephemerals.at(-1)!;
  }
  /** Button values in a message's blocks, by action_id prefix. */
  static buttons(blocks: Block[] | undefined, prefix: string): string[] {
    const out: string[] = [];
    const walk = (b: any) => {
      if (Array.isArray(b)) return b.forEach(walk);
      if (b && typeof b === "object") {
        if (typeof b.action_id === "string" && b.action_id.startsWith(prefix) && b.value)
          out.push(b.value);
        Object.values(b).forEach(walk);
      }
    };
    walk(blocks);
    return out;
  }
}

const registry = createRegistry();
let db: DB;
let team: Team;
let slack: FakeSlack;
let svc: SlackService;
const ids: Record<string, string> = {};

function service(llm: Llm | null = null) {
  return new SlackService({ db, registry, slack, llm, now: () => NOON, log: () => {} });
}

const llmCalling = (toolName: string, input: (ids: Record<string, string>) => object): Llm => ({
  provider: "anthropic",
  model: "mock",
  via: "test",
  twoStage: false,
  backend: aiSdkBackend(
    new MockLanguageModelV4({
      doGenerate: async () =>
        ({
          content: [
            {
              type: "tool-call",
              toolCallId: "c1",
              toolName,
              input: JSON.stringify(input(ids)),
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_use" },
          usage: {
            inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 5, text: 5, reasoning: 0 },
          },
          warnings: [],
        }) as any,
    }),
  ),
});

beforeEach(async () => {
  db = openDb(":memory:");
  team = createTeam(db, "lunch");
  const admin = insertMember(db, team.id, { name: "민수", role: "admin" });
  insertMember(db, team.id, { name: "철수" });
  const ctx = { db, actor: actorOf(admin), now: NOON, source: "cli" as const };
  for (const [name, genre, d] of [
    ["할매국밥", "korean", 150],
    ["라라마라탕", "chinese", 300],
    ["김밥천국", "snack", 100],
    ["파스타공방", "western", 500],
  ] as const) {
    const r = await registry.invoke("add_place", { name, genre, distance_m: d }, ctx);
    ids[name] = (r as any).result.id;
  }
  slack = new FakeSlack({ U_MINSU: "민수", U_JISU: "지수", U_CHUL: "철수", U_X: "외부인" });
  svc = service();
});

async function connect() {
  await svc.onCommand({ channel: C, user: "U_MINSU" }, "connect lunch");
  const [value] = FakeSlack.buttons(slack.lastEphemeral().blocks, "jmc_link_yes");
  await svc.onLinkAnswer({ channel: C, user: "U_MINSU" }, value!, true);
  team = findTeam(db, "lunch")!;
}

async function postCard() {
  await svc.postLunchCard(team);
  // the card is the post with pick buttons, whatever its wording
  return slack.posts.find((p) => FakeSlack.buttons(p.blocks, "jmc_pick_").length > 0)!;
}

describe("channel connection", () => {
  it("lets a name-only admin link their Slack account and connect", async () => {
    await connect();
    expect(team.slackChannel).toBe(C);
    expect(memberBySlackId(db, team.id, "U_MINSU")?.role).toBe("admin");
    expect(slack.posts.at(-1)!.text).toContain("'lunch' 팀에 연결했어요");
  });

  it("refuses strangers on an existing team, and makes the creator of a new team admin", async () => {
    await svc.onCommand({ channel: C, user: "U_X" }, "connect lunch");
    expect(slack.lastEphemeral().text).toContain("관리자만 연결할 수 있어요");
    expect(memberBySlackId(db, team.id, "U_X")).toBeNull();

    await svc.onCommand({ channel: "C_NEW", user: "U_X" }, "connect 새팀");
    const fresh = findTeam(db, "새팀")!;
    expect(fresh.slackChannel).toBe("C_NEW");
    expect(memberBySlackId(db, fresh.id, "U_X")?.role).toBe("admin");
  });
});

describe("lunch card", () => {
  beforeEach(connect);

  it("posts once and redraws afterwards", async () => {
    const card = await postCard();
    expect(FakeSlack.buttons(card.blocks, "jmc_pick_")).toHaveLength(3);
    expect(getSession(db, team.id, "2026-12-14")!.slackTs).toBe(card.ts);
    const posts = slack.posts.length;
    await svc.postLunchCard(team);
    expect(slack.posts.length).toBe(posts);
    expect(slack.updates.at(-1)!.ts).toBe(card.ts);
  });

  it("registers a new user on their first click and confirms", async () => {
    const card = await postCard();
    const [first] = FakeSlack.buttons(card.blocks, "jmc_pick_");
    await svc.onCardButton({ channel: C, user: "U_JISU" }, "pick", first);
    expect(memberBySlackId(db, team.id, "U_JISU")?.name).toBe("지수");
    expect(getSession(db, team.id, "2026-12-14")!.confirmedPlaceId).toBe(first);
    expect(JSON.stringify(slack.updates.at(-1)!.blocks)).toContain("지수님이");
  });

  it("understands short thread replies without an LLM", async () => {
    const card = await postCard();
    const second = FakeSlack.buttons(card.blocks, "jmc_pick_")[1];
    const thread = { channel: C, user: "U_JISU", thread_ts: card.ts! };
    expect(await svc.onThreadReply(thread, "2번")).toBe(true);
    expect(getSession(db, team.id, "2026-12-14")!.confirmedPlaceId).toBe(second);

    await svc.onThreadReply(thread, "김밥천국 가자");
    expect(getSession(db, team.id, "2026-12-14")!.confirmedPlaceId).toBe(ids.김밥천국);

    expect(await svc.onThreadReply({ ...thread, thread_ts: "999" }, "2번")).toBe(false);
  });

  it("rerolls the card in place", async () => {
    const card = await postCard();
    const before = getSession(db, team.id, "2026-12-14")!.slackCard!.map((l) => l.placeId);
    await svc.onCardButton({ channel: C, user: "U_JISU" }, "reroll");
    const after = getSession(db, team.id, "2026-12-14")!.slackCard!.map((l) => l.placeId);
    expect(after.some((id) => !before.includes(id))).toBe(true);
    expect(slack.updates.at(-1)!.ts).toBe(card.ts);
  });

  it("asks a same-name user to link first, then replays their click", async () => {
    await postCard();
    await svc.onCardButton({ channel: C, user: "U_CHUL" }, "skip");
    expect(getSession(db, team.id, "2026-12-14")!.skippedMemberIds).toEqual([]);
    const [value] = FakeSlack.buttons(slack.lastEphemeral().blocks, "jmc_link_yes");
    await svc.onLinkAnswer({ channel: C, user: "U_CHUL" }, value!, true);
    const chul = memberBySlackId(db, team.id, "U_CHUL")!;
    expect(chul.name).toBe("철수");
    expect(getSession(db, team.id, "2026-12-14")!.skippedMemberIds).toEqual([chul.id]);
  });

  it("deactivates members who leave the channel", async () => {
    await svc.onCardButton({ channel: C, user: "U_JISU" }, "skip");
    svc.onMemberLeft(C, "U_JISU");
    expect(teamMembers(db, team.id).map((m) => m.name)).not.toContain("지수");
  });
});

describe("feedback DMs", () => {
  beforeEach(connect);

  it("sends one DM per linked member, saves the form, and undoes", async () => {
    const card = await postCard();
    const [first] = FakeSlack.buttons(card.blocks, "jmc_pick_");
    await svc.onCardButton({ channel: C, user: "U_JISU" }, "pick", first);

    expect(await svc.sendFeedbackDms(team)).toBe(2); // 민수, 지수 (철수 has no Slack account)
    expect(getSession(db, team.id, "2026-12-14")!.feedbackSentAt).not.toBeNull();
    const dm = slack.posts.find((p) => p.channel === "D_U_JISU")!;
    const [value] = FakeSlack.buttons(dm.blocks, "jmc_fb_submit");

    await svc.onFeedbackSubmit({ channel: "D_U_JISU", ts: dm.ts!, user: "U_JISU" }, value!, {
      b1: {
        jmc_fb_rating: { selected_option: { value: "4" } },
        jmc_fb_tags: { selected_options: [{ value: "salty" }] },
      },
    });
    const rows = db.select().from(feedback).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ placeId: first, rating: 4 });
    expect(rows[0]!.aspects[0]).toMatchObject({ aspect: "taste", polarity: -1 });

    const done = slack.updates.filter((u) => u.channel === "D_U_JISU").at(-1)!;
    expect(done.text).toContain("피드백을 저장했어요");
    await new Promise((r) => setTimeout(r, 0));
    const cardText = JSON.stringify(slack.updates.filter((u) => u.channel === C).at(-1)!.blocks);
    expect(cardText).toContain("피드백 1명 · 평균 ★4.0 · 짰음 1");
    expect(/💬[^"]*/.exec(cardText)![0]).not.toContain("지수");
    const [undo] = FakeSlack.buttons(done.blocks, "jmc_undo");
    await svc.onUndoButton({ channel: "D_U_JISU", user: "U_JISU" }, undo!);
    expect(db.select().from(feedback).all()).toHaveLength(0);
  });

  it("records a place named in a DM and offers the rating form", async () => {
    await svc.onCardButton({ channel: C, user: "U_JISU" }, "skip"); // registers 지수
    await svc.onDirectMessage({ channel: "D_U_JISU", user: "U_JISU" }, "김밥천국");
    const replies = slack.posts.filter((p) => p.channel === "D_U_JISU");
    expect(replies[0]!.text).toContain("김밥천국");
    expect(FakeSlack.buttons(replies[1]!.blocks, "jmc_fb_submit")).toHaveLength(1);
  });

  it("tells unregistered users how to join", async () => {
    await svc.onDirectMessage({ channel: "D_U_X", user: "U_X" }, "안녕");
    expect(slack.posts.at(-1)!.text).toContain("아직 팀에 등록되지 않았어요");
  });
});

describe("natural language with an LLM", () => {
  beforeEach(connect);

  it("without an LLM, says which replies it understands", async () => {
    await svc.onMention({ channel: C, user: "U_JISU" }, "<@UBOT> 요즘 뭐가 맛있어?");
    expect(slack.posts.at(-1)!.text).toContain("LLM이 설정되지 않아");
  });

  it("runs a parsed tool call and offers undo", async () => {
    svc = service(llmCalling("ban_place", (i) => ({ place_id: i.김밥천국, days: 14 })));
    await svc.onMention({ channel: C, user: "U_JISU" }, "<@UBOT> 김밥천국 2주 동안 빼줘");
    const reply = slack.posts.at(-1)!;
    expect(reply.text).toContain("김밥천국");
    expect(FakeSlack.buttons(reply.blocks, "jmc_undo")).toHaveLength(1);
  });

  it("still answers in plain text when Slack rejects the blocks", async () => {
    svc = service(llmCalling("ban_place", (i) => ({ place_id: i.김밥천국, days: 14 })));
    slack.failBlocks = true;
    await svc.onMention({ channel: C, user: "U_JISU" }, "<@UBOT> 김밥천국 2주 동안 빼줘");
    const reply = slack.posts.at(-1)!;
    expect(reply.blocks).toBeUndefined();
    expect(reply.text).toContain("김밥천국");
  });

  it("splits a long table into code blocks Slack accepts", () => {
    const table = `\`\`\`${Array.from({ length: 200 }, (_, i) => `${i}  김밥천국 지점 ${i}  한식  120m`).join("\n")}\`\`\``;
    const chunks = chunkText(table);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(3000);
      expect(c.startsWith("```") && c.endsWith("```")).toBe(true);
    }
    expect(chunks.map((c) => c.slice(3, -3)).join("\n")).toBe(table.slice(3, -3));
  });

  it("asks for confirmation on destructive calls", async () => {
    svc = service(llmCalling("remove_place", (i) => ({ place_id: i.김밥천국 })));
    await svc.onMention({ channel: C, user: "U_MINSU" }, "<@UBOT> 김밥천국 폐업했어, 지워줘");
    const ask = slack.posts.at(-1)!;
    const [token] = FakeSlack.buttons(ask.blocks, "jmc_confirm");
    expect(token).toBeTruthy();
    await svc.onConfirmButton({ channel: C, user: "U_MINSU" }, token!, true);
    expect(slack.posts.at(-1)!.text).toContain("풀에서 제거했어요");
  });
});

describe("/jmc token", () => {
  beforeEach(connect);

  it("issues a personal token shown only to the caller", async () => {
    await svc.onCommand({ channel: C, user: "U_JISU" }, "token");
    const msg = slack.lastEphemeral();
    expect(msg.user).toBe("U_JISU");
    const token = /`(jmc_[\w-]+)`/.exec(msg.text)?.[1];
    expect(token).toBeTruthy();
    expect(verifyToken(db, token!, NOON)?.member.name).toBe("지수");
  });
});

describe("/jmc login", () => {
  beforeEach(connect);

  it("gives a one-time sign-in code for the connector page, only to the caller", async () => {
    await svc.onCommand({ channel: C, user: "U_JISU" }, "login");
    const msg = slack.lastEphemeral();
    expect(msg.user).toBe("U_JISU");
    const code = /`([A-Z2-9]{4}-[A-Z2-9]{4})`/.exec(msg.text)?.[1];
    expect(code).toBeTruthy();
    expect(signIn(db, code!, NOON)?.name).toBe("지수");
  });
});

describe("/jmc time", () => {
  beforeEach(connect);

  it("shows the schedule to anyone", async () => {
    await svc.onCommand({ channel: C, user: "U_JISU" }, "time");
    expect(slack.lastEphemeral().text).toContain(
      "점심 안내·추천 12:00 · 💬 후기 질문 13:30 (점심 90분 뒤)",
    );
  });

  it("lets an admin move lunch, and the feedback question follows", async () => {
    await svc.onCommand({ channel: C, user: "U_MINSU" }, "time 11시 반");
    const [value] = FakeSlack.buttons(slack.lastEphemeral().blocks, "jmc_confirm");
    await svc.onConfirmButton({ channel: C, user: "U_MINSU" }, value!, true);
    team = findTeam(db, "lunch")!;
    expect(resolveTeamSettings(team.settings).lunchTime).toBe("11:30");
    await svc.onCommand({ channel: C, user: "U_MINSU" }, "time");
    expect(slack.lastEphemeral().text).toContain("11:30 · 💬 후기 질문 13:00");
  });

  it("refuses members and impossible times", async () => {
    await svc.onCommand({ channel: C, user: "U_JISU" }, "time 11:00");
    expect(slack.lastEphemeral().text).toContain("관리자만");
    await svc.onCommand({ channel: C, user: "U_MINSU" }, "time 후기 11:00");
    expect(slack.lastEphemeral().text).toContain("뒤여야 해요");
  });
});

describe("answers to the feedback question", () => {
  const AFTER = new Date("2026-12-14T05:00:00Z"); // 14:00 KST
  let later: SlackService;
  beforeEach(async () => {
    await connect();
    const card = await postCard();
    const [first] = FakeSlack.buttons(card.blocks, "jmc_pick_");
    await svc.onCardButton({ channel: C, user: "U_JISU" }, "pick", first);
    later = new SlackService({ db, registry, slack, llm: null, now: () => AFTER, log: () => {} });
    expect(await later.sendFeedbackDms(team)).toBe(2);
  });

  it("saves a plain reply as feedback, with rating and tags read from it", async () => {
    await later.onDirectMessage({ channel: "D_U_JISU", user: "U_JISU" }, "4점이요 근데 좀 짰어요");
    const [row] = db.select().from(feedback).all();
    expect(row).toMatchObject({ rating: 4, note: "4점이요 근데 좀 짰어요", source: "slack" });
    expect(row!.aspects[0]).toMatchObject({ aspect: "taste", polarity: -1 });
    expect(slack.posts.at(-1)!.text).toContain("피드백을 저장했어요");

    // answered: the next message is an ordinary DM again, and nobody is asked twice
    await later.onDirectMessage({ channel: "D_U_JISU", user: "U_JISU" }, "고마워");
    expect(db.select().from(feedback).all()).toHaveLength(1);
    expect(await later.sendFeedbackDms(team)).toBe(0); // once a day: 민수 is not reminded
    await later.onCommand({ channel: C, user: "U_MINSU" }, "feedback");
    expect(slack.lastEphemeral().text).toContain("다시 보내지는 않아요");
  });

  it("stops treating DMs as answers once the next lunch card goes out", async () => {
    const nextNoon = new Date("2026-12-15T03:00:00Z");
    const tomorrow = new SlackService({
      db,
      registry,
      slack,
      llm: null,
      now: () => nextNoon,
      log: () => {},
    });
    await tomorrow.postLunchCard(team);
    await tomorrow.onDirectMessage({ channel: "D_U_JISU", user: "U_JISU" }, "4점이요");
    expect(db.select().from(feedback).all()).toHaveLength(0);
  });

  it("records 'didn't eat' as a decline", async () => {
    await later.onDirectMessage({ channel: "D_U_MINSU", user: "U_MINSU" }, "오늘은 따로 먹었어요");
    expect(db.select().from(feedback).all()).toHaveLength(0);
    expect(slack.posts.at(-1)!.text).toContain("건너뛸게요");
  });
});

describe("answers to the feedback question, with an LLM", () => {
  it("lets the LLM read the review and fills in the place and date", async () => {
    await connect();
    const card = await postCard();
    const [first] = FakeSlack.buttons(card.blocks, "jmc_pick_");
    await svc.onCardButton({ channel: C, user: "U_JISU" }, "pick", first);
    const later = new SlackService({
      db,
      registry,
      slack,
      llm: llmCalling("submit_feedback", () => ({
        rating: 2,
        aspects: [{ aspect: "wait", polarity: -1 }],
      })),
      now: () => new Date("2026-12-14T05:00:00Z"),
      log: () => {},
    });
    await later.sendFeedbackDms(team);
    await later.onDirectMessage({ channel: "D_U_JISU", user: "U_JISU" }, "줄 서느라 힘들었어요");
    const [row] = db.select().from(feedback).all();
    expect(row).toMatchObject({
      placeId: first,
      date: "2026-12-14",
      rating: 2,
      note: "줄 서느라 힘들었어요",
    });

    // a bare rating is saved as it is: the mock LLM would have said 2
    await later.onDirectMessage({ channel: "D_U_MINSU", user: "U_MINSU" }, "★★★★");
    expect(
      db
        .select()
        .from(feedback)
        .all()
        .map((f) => f.rating),
    ).toEqual([2, 4]);
  });
});
