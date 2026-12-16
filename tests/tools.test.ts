import { beforeEach, describe, expect, it } from "vitest";
import { actorOf, createTeam } from "../src/services/admin";
import { insertMember } from "../src/services/members";
import { matchScore } from "../src/services/search";
import { type DB, openDb } from "../src/store/db";
import { createRegistry, type ToolContext, ToolError } from "../src/tools";

const registry = createRegistry();
// 2026-12-14 12:00 KST
const NOON = new Date("2026-12-14T03:00:00Z");

let db: DB;
let alice: ToolContext;
let bob: ToolContext;

async function call(ctx: ToolContext, name: string, input: unknown = {}): Promise<any> {
  const r = await registry.invoke(name, input, ctx);
  if (r.status !== "ok") throw new Error(`unexpected confirmation for ${name}`);
  return r.result;
}

async function addPlace(name: string, genre: string, distance = 200) {
  return (
    await call(alice, "add_place", {
      name,
      genre,
      distance_m: distance,
      price_min: 8000,
      price_max: 10000,
    })
  ).id as string;
}

beforeEach(() => {
  db = openDb(":memory:");
  const team = createTeam(db, "lunch");
  const a = insertMember(db, team.id, { name: "alice", role: "admin" });
  const b = insertMember(db, team.id, { name: "bob" });
  alice = { db, actor: actorOf(a), now: NOON, source: "cli" };
  bob = { db, actor: actorOf(b), now: NOON, source: "slack" };
});

describe("registry", () => {
  it("exposes JSON schemas for every tool", () => {
    const schemas = registry.schemas();
    expect(schemas.length).toBeGreaterThan(20);
    const fb = schemas.find((s) => s.name === "submit_feedback")!;
    expect(JSON.stringify(fb.inputSchema)).toContain("place_id");
    // the actor is injected, never a parameter
    expect(JSON.stringify(schemas)).not.toMatch(/"(user_id|member_id)"/);
  });

  it("rejects invalid input with a readable error", async () => {
    await expect(
      registry.invoke("submit_feedback", { place_id: "x" }, alice),
    ).rejects.toBeInstanceOf(ToolError);
  });
});

describe("places", () => {
  it("adds, refuses duplicates, searches with typos and initials", async () => {
    const id = await addPlace("할매국밥", "korean");
    await expect(
      registry.invoke("add_place", { name: "할매국밥", genre: "korean" }, alice),
    ).rejects.toThrow(/이미/);
    const hits = await call(alice, "search_places", { query: "ㅎㅁㄱㅂ" });
    expect(hits[0].id).toBe(id);
    expect(matchScore("국빱", "할매국밥")).toBeGreaterThan(0);
  });

  it("add_places skips known names and repeats, and is undone as a whole", async () => {
    await addPlace("할매국밥", "korean");
    const rows = [
      { name: "할매 국밥", genre: "korean" },
      { name: "새집", genre: "snack" },
      { name: "새집", genre: "snack" },
    ];
    const preview = await call(alice, "add_places", { places: rows, dry_run: true });
    expect(preview).toMatchObject({ added: 1, skipped: ["할매 국밥", "새집"] });
    const names = async () =>
      (await call(alice, "list_places")).places.map((p: any) => p.name).sort();
    expect(await names()).toEqual(["할매국밥"]);

    const ask = await registry.invoke("add_places", { places: rows }, alice);
    if (ask.status !== "needs_confirmation") throw new Error("expected confirmation");
    const done = await call(alice, "confirm", { token: ask.token });
    expect(await names()).toEqual(["새집", "할매국밥"]);
    await call(alice, "undo", { event_id: done.eventId });
    expect(await names()).toEqual(["할매국밥"]);
  });

  it("aliases find the place, belong to one place, and can be undone", async () => {
    const id = await addPlace("양궈푸마라탕 가락점", "chinese");
    const other = await addPlace("라라마라탕", "chinese");
    await call(alice, "add_place_alias", { place_id: id, aliases: ["마라집", "양궈"] });
    const top = async (query: string) => (await call(bob, "search_places", { query }))[0];
    expect(await top("마라집")).toMatchObject({ id, match: 99, aliases: ["마라집", "양궈"] });
    await expect(
      registry.invoke("add_place_alias", { place_id: other, aliases: ["마라 집"] }, alice),
    ).rejects.toThrow(/이미 다른 지점/);
    await expect(
      registry.invoke("add_place", { name: "마라집", genre: "chinese" }, alice),
    ).rejects.toThrow(/이미 풀에/);
    await call(alice, "remove_place_alias", { place_id: id, aliases: ["마라집"] });
    expect((await call(alice, "get_place", { place_id: id })).aliases).toEqual(["양궈"]);
    await call(alice, "undo");
    expect((await top("마라집")).id).toBe(id);
  });

  it("remove_place needs confirmation and can be undone", async () => {
    const id = await addPlace("마라탕", "chinese");
    const r = await registry.invoke("remove_place", { place_id: id }, alice);
    expect(r.status).toBe("needs_confirmation");
    if (r.status !== "needs_confirmation") return;
    // another member cannot use the token
    await expect(registry.invoke("confirm", { token: r.token }, bob)).rejects.toThrow();
    const done = await call(alice, "confirm", { token: r.token });
    expect(done.status).toBe("ok");
    expect((await call(alice, "list_places")).total).toBe(0);
    await call(alice, "undo");
    expect((await call(alice, "list_places")).total).toBe(1);
  });
});

describe("lunch flow", () => {
  it("opens a card, confirms by any member, and records the visit", async () => {
    for (const [n, g] of [
      ["국밥", "korean"],
      ["짜장", "chinese"],
      ["초밥", "japanese"],
      ["파스타", "western"],
    ] as const) {
      await addPlace(n, g);
    }
    const opened = await call(alice, "open_today", { seed: 1 });
    expect(opened.created).toBe(true);
    expect(opened.picks).toHaveLength(3);

    const choice = opened.picks[0].place.id;
    const confirmed = await call(bob, "confirm_choice", { place_id: choice });
    expect(confirmed.by).toBe("bob");

    const today = await call(alice, "get_today");
    expect(today.confirmed.place.id).toBe(choice);
    expect(today.confirmed.by).toBe("bob");

    const history = await call(alice, "get_history", { scope: "team" });
    expect(history.visits).toHaveLength(1);
    expect(history.visits[0].basis).toBe("confirm");

    // the next day the confirmed place is in cooldown
    const tomorrow = { ...alice, now: new Date(NOON.getTime() + 86_400_000) };
    const explain = await call(tomorrow, "explain_recommendation", { place_id: choice });
    expect(explain.factors.cooldown).toBeLessThan(0.3);
  });

  it("reroll never repeats places shown today and respects constraints", async () => {
    for (let i = 0; i < 4; i++) await addPlace(`한식${i}`, "korean");
    for (let i = 0; i < 4; i++) await addPlace(`중식${i}`, "chinese");
    const opened = await call(alice, "open_today", { seed: 3 });
    const shown = new Set(opened.picks.map((p: any) => p.place.id));
    const rerolled = await call(alice, "reroll_today", { exclude_genres: ["chinese"], seed: 4 });
    for (const p of rerolled.picks) {
      expect(shown.has(p.place.id)).toBe(false);
      expect(p.place.genre).toBe("korean");
    }
  });

  it("a day without confirmation or feedback leaves no visit", async () => {
    await addPlace("국밥", "korean");
    await call(alice, "open_today", { seed: 1 });
    expect((await call(alice, "get_history")).visits).toHaveLength(0);
  });
});

describe("feedback", () => {
  it("records a visit from feedback when none is known, overwrites, and stays anonymous in the summary", async () => {
    const id = await addPlace("국밥", "korean");
    const first = await call(bob, "submit_feedback", {
      place_id: id,
      rating: 2,
      aspects: [{ aspect: "taste", polarity: -1, note: "짰음" }],
    });
    expect(first.visitRecorded).toBe(true);
    const again = await call(bob, "submit_feedback", { place_id: id, rating: 3 });
    expect(again.overwritten).toBe(true);
    await call(alice, "submit_feedback", { place_id: id, rating: 5 });

    const summary = await call(alice, "get_team_feedback");
    expect(summary.responses).toBe(2);
    expect(summary.places[0].averageRating).toBe(4);
    expect(JSON.stringify(summary)).not.toMatch(/alice|bob/);
  });

  it("undo restores the previous feedback", async () => {
    const id = await addPlace("국밥", "korean");
    await call(bob, "submit_feedback", { place_id: id, rating: 2 });
    await call(bob, "submit_feedback", { place_id: id, rating: 5 });
    await call(bob, "undo");
    const mine = await call(bob, "get_history", { scope: "me" });
    expect(mine.feedback[0].rating).toBe(2);
  });
});

describe("bans and settings", () => {
  it("a team ban hides the place from recommendations", async () => {
    const id = await addPlace("국밥", "korean");
    await addPlace("짜장", "chinese");
    await call(bob, "ban_place", { place_id: id, days: 7 });
    const explain = await call(alice, "explain_recommendation", { place_id: id });
    expect(explain.excludedReason).toBe("banned");
    expect(await call(alice, "list_bans")).toHaveLength(1);
  });

  it("team settings are admin-only and need confirmation", async () => {
    await expect(
      call(bob, "confirm", {
        token: (
          (await registry.invoke(
            "update_settings",
            { scope: "team", patch: { lunchTime: "11:30" } },
            bob,
          )) as any
        ).token,
      }),
    ).rejects.toThrow(/관리자/);
    const r = await registry.invoke(
      "update_settings",
      { scope: "team", patch: { lunchTime: "11:30" } },
      alice,
    );
    expect(r.status).toBe("needs_confirmation");
    const done = await call(alice, "confirm", { token: (r as any).token });
    expect(done.result.settings.lunchTime).toBe("11:30");
    await expect(
      registry.invoke("update_settings", { scope: "me", patch: { budget: -1 } }, bob),
    ).rejects.toBeInstanceOf(ToolError);
  });
});

describe("teammates not joining, and separate lunches", () => {
  it("lets a teammate mark someone else as not joining today, with undo", async () => {
    const r = await registry.invoke("skip_today", { member: "bob님" }, alice);
    expect(r).toMatchObject({ status: "ok", result: { member: "bob" } });
    expect((await call(alice, "get_today")).skipped).toEqual(["bob"]);
    await call(alice, "undo", { event_id: (r as any).eventId });
    expect((await call(alice, "get_today")).skipped).toEqual([]);
    await expect(registry.invoke("skip_today", { member: "carol" }, alice)).rejects.toThrow(
      /팀원을 찾을 수 없어요/,
    );
  });

  it("takes someone eating elsewhere today out of today's lunch, with undo", async () => {
    const mara = await addPlace("라라마라탕", "chinese");
    const r = await registry.invoke("report_visit", { place_id: mara, member: "bob" }, alice);
    expect((await call(alice, "get_today")).skipped).toEqual(["bob"]);
    await call(alice, "undo", { event_id: (r as any).eventId });
    expect((await call(alice, "get_today")).skipped).toEqual([]);
  });

  it("keeps a separate lunch out of the team visit and points out who hasn't been", async () => {
    const gukbap = await addPlace("할매국밥", "korean");
    const mara = await addPlace("라라마라탕", "chinese");
    await call(alice, "report_visit", { place_id: gukbap, date: "2026-12-10" });
    const sep = await call(alice, "report_visit", {
      place_id: mara,
      date: "2026-12-10",
      member: "bob",
    });
    expect(sep).toMatchObject({ personal: true, member: "bob" });
    const history = await call(alice, "get_history", { period: "30d" });
    expect(JSON.stringify(history)).not.toContain("라라마라탕"); // the team went to 할매국밥
    const rec = await call(alice, "recommend", { count: 2, seed: 1 });
    const g = rec.picks.find((p: any) => p.place.id === gukbap);
    expect(g.reasons).toContainEqual({ code: "new_for", members: ["bob"] });
  });
});
