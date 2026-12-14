import { beforeEach, describe, expect, it } from "vitest";
import { actorOf, createTeam } from "../src/services/admin";
import { insertMember } from "../src/services/members";
import { type DB, openDb } from "../src/store/db";
import type { Member } from "../src/store/schema";
import { createRegistry, type ToolContext } from "../src/tools";

type Source = ToolContext["source"];

const registry = createRegistry();
let db: DB;
let minsu: Member;
let jisu: Member;
let chulsu: Member;
let placeId: string;

// Asia/Seoul: 12:00 KST = 03:00Z, feedback time 13:30 KST = 04:30Z
const at = (iso: string) => new Date(iso);
const ctx = (m: Member, now: Date, source: Source = "mcp"): ToolContext => ({
  db,
  actor: actorOf(m),
  now,
  source,
});
const run = async (
  m: Member,
  now: Date,
  tool: string,
  input: object = {},
  source: Source = "mcp",
) => {
  const r = await registry.invoke(tool, input, ctx(m, now, source));
  if (r.status !== "ok") throw new Error(`${tool} needs confirmation`);
  return { result: r.result as any, eventId: r.eventId };
};
const pending = async (m: Member, now: Date) =>
  (await run(m, now, "get_pending_feedback")).result.pending as any[];

beforeEach(async () => {
  db = openDb(":memory:");
  const team = createTeam(db, "lunch");
  minsu = insertMember(db, team.id, { name: "민수", role: "admin" });
  jisu = insertMember(db, team.id, { name: "지수" });
  chulsu = insertMember(db, team.id, { name: "철수" });
  const noon = at("2026-12-14T03:00:00Z");
  placeId = (
    await run(minsu, noon, "add_place", { name: "할매국밥", genre: "korean", distance_m: 150 })
  ).result.id;
  await run(minsu, noon, "add_place", { name: "김밥천국", genre: "snack", distance_m: 100 });
  await run(minsu, noon, "open_today");
});

describe("per-member feedback asks", () => {
  it("asks each member after feedback time, and an answer from any channel closes only theirs", async () => {
    await run(minsu, at("2026-12-14T03:10:00Z"), "confirm_choice", { place_id: placeId });
    expect(await pending(jisu, at("2026-12-14T04:00:00Z"))).toEqual([]); // before 13:30

    const after = at("2026-12-14T05:00:00Z");
    const [ask] = await pending(jisu, after);
    expect(ask).toMatchObject({ date: "2026-12-14", place: { id: placeId, name: "할매국밥" } });

    await run(jisu, after, "submit_feedback", { place_id: placeId, rating: 4 }, "slack");
    expect(await pending(jisu, after)).toEqual([]);
    expect(await pending(minsu, after)).toHaveLength(1);

    const today = (await run(minsu, after, "get_today")).result;
    expect(today.myPendingFeedback).toHaveLength(1);
    expect(today.feedbackCount).toBe(1);
  });

  it("declines with undo, ignores members who skipped, and forgets old days", async () => {
    await run(minsu, at("2026-12-14T03:10:00Z"), "confirm_choice", { place_id: placeId });
    await run(chulsu, at("2026-12-14T03:20:00Z"), "skip_today");
    const after = at("2026-12-14T05:00:00Z");
    expect(await pending(chulsu, after)).toEqual([]);

    const declined = await run(minsu, after, "decline_feedback", {});
    expect(declined.result).toEqual({ date: "2026-12-14", wasPending: true });
    expect(await pending(minsu, after)).toEqual([]);
    await run(minsu, after, "undo", {});
    expect(await pending(minsu, after)).toHaveLength(1);

    expect(await pending(minsu, at("2026-12-17T05:00:00Z"))).toHaveLength(1); // 3 days back
    expect(await pending(minsu, at("2026-12-18T05:00:00Z"))).toEqual([]);
  });

  it("asks where the member went when nobody confirmed", async () => {
    const [ask] = await pending(jisu, at("2026-12-14T05:00:00Z"));
    expect(ask.place).toBeNull();
    expect(ask.candidates.map((c: any) => c.name).sort()).toEqual(["김밥천국", "할매국밥"]);

    // answering with a place records the visit, so the others now see that place
    await run(jisu, at("2026-12-14T05:00:00Z"), "submit_feedback", {
      place_id: placeId,
      rating: 3,
    });
    const [forMinsu] = await pending(minsu, at("2026-12-14T05:00:00Z"));
    expect(forMinsu.place.id).toBe(placeId);
  });
});
