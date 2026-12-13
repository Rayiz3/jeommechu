import { beforeEach, describe, expect, it } from "vitest";
import { actorOf, createTeam } from "../src/services/admin";
import {
  connectSlackChannel,
  deactivateSlackMember,
  findTeamBySlackChannel,
  insertMember,
  linkSlackMember,
  registerSlackMember,
  resolveSlackMember,
  teamMembers,
} from "../src/services/members";
import { participants } from "../src/services/recommendation";
import { type DB, openDb } from "../src/store/db";
import type { Team } from "../src/store/schema";
import { createRegistry, type ToolContext } from "../src/tools";

const registry = createRegistry();
const NOON = new Date("2026-12-14T03:00:00Z");

let db: DB;
let team: Team;
let admin: ToolContext;
let member: ToolContext;

async function call(ctx: ToolContext, name: string, input: unknown = {}): Promise<any> {
  const r = await registry.invoke(name, input, ctx);
  if (r.status === "ok") return r.result;
  const done = await registry.invoke("confirm", { token: r.token }, ctx);
  if (done.status !== "ok") throw new Error("confirmation loop");
  return (done.result as any).result;
}

beforeEach(() => {
  db = openDb(":memory:");
  team = createTeam(db, "lunch");
  const a = insertMember(db, team.id, { name: "민수", role: "admin" });
  const b = insertMember(db, team.id, { name: "지수" });
  admin = { db, actor: actorOf(a), now: NOON, source: "mcp" };
  member = { db, actor: actorOf(b), now: NOON, source: "slack" };
});

describe("member tools", () => {
  it("adds, refuses duplicates and requires admin", async () => {
    const r = await call(admin, "add_member", { name: "철수" });
    expect(r.action).toBe("created");
    expect(r.member).toMatchObject({ name: "철수", role: "member", slackLinked: false });
    await expect(call(admin, "add_member", { name: "철수" })).rejects.toThrow(/이미 있는/);
    await expect(call(member, "add_member", { name: "영희" })).rejects.toThrow();
    const list = await call(member, "list_members");
    expect(list.map((m: any) => m.name).sort()).toEqual(["민수", "지수", "철수"]);
  });

  it("links a name-only member when a Slack mention is given", async () => {
    const r = await call(admin, "add_member", { name: "지수", slack_user_id: "U0JISU" });
    expect(r.action).toBe("linked");
    expect(teamMembers(db, team.id)).toHaveLength(2);
    await expect(
      call(admin, "add_member", { name: "다른지수", slack_user_id: "U0JISU" }),
    ).rejects.toThrow(/이미 팀원/);
    await call(admin, "undo");
    expect(teamMembers(db, team.id).find((m) => m.name === "지수")!.slackUserId).toBeNull();
  });

  it("deletes a member without history, deactivates one with history", async () => {
    const fresh = await call(admin, "add_member", { name: "철수" });
    const del = await call(admin, "remove_member", { member: "철수" });
    expect(del.action).toBe("deleted");
    expect(teamMembers(db, team.id, { includeInactive: true })).toHaveLength(2);
    await call(admin, "undo");
    expect(teamMembers(db, team.id).map((m) => m.id)).toContain(fresh.member.id);

    // 지수 leaves a trace, so removal keeps the row
    await call(member, "skip_today");
    const r = await call(admin, "remove_member", { member: "지수" });
    expect(r.action).toBe("deactivated");
    expect(teamMembers(db, team.id).map((m) => m.name)).toEqual(["민수", "철수"]);
    expect(participants(db, team, null).map((m) => m.name)).not.toContain("지수");

    const back = await call(admin, "add_member", { name: "지수" });
    expect(back.action).toBe("reactivated");
    expect(teamMembers(db, team.id)).toHaveLength(3);
  });

  it("protects the last admin and the caller", async () => {
    await expect(call(admin, "remove_member", { member: "민수" })).rejects.toThrow(/자기 자신/);
    await expect(
      call(admin, "set_member_role", { member: "민수", role: "member" }),
    ).rejects.toThrow(/마지막 관리자/);
    const r = await registry.invoke("set_member_role", { member: "지수", role: "admin" }, admin);
    expect(r.status).toBe("needs_confirmation");
    const done = await registry.invoke("confirm", { token: (r as any).token }, admin);
    expect((done as any).result.result.member.role).toBe("admin");
    await call(admin, "set_member_role", { member: "민수", role: "member" });
  });
});

describe("slack identity", () => {
  it("registers an unknown user on first interaction", () => {
    const r = resolveSlackMember(db, team, { slackUserId: "U0NEW", displayName: "영희" });
    expect(r.status).toBe("member");
    if (r.status !== "member") return;
    expect(r.created).toBe(true);
    expect(r.member).toMatchObject({ name: "영희", role: "member", slackUserId: "U0NEW" });
    const again = resolveSlackMember(db, team, { slackUserId: "U0NEW", displayName: "영희2" });
    expect(again.status === "member" && again.member.id).toBe(r.member.id);
  });

  it("asks before creating when a name-only member matches", () => {
    const r = resolveSlackMember(db, team, { slackUserId: "U0JISU", displayName: " 지수 " });
    expect(r.status).toBe("needs_link");
    if (r.status !== "needs_link") return;
    expect(r.candidates.map((m) => m.name)).toEqual(["지수"]);

    const linked = linkSlackMember(db, team, r.candidates[0]!.id, "U0JISU");
    expect(linked.slackUserId).toBe("U0JISU");
    const after = resolveSlackMember(db, team, { slackUserId: "U0JISU", displayName: "지수" });
    expect(after.status === "member" && after.member.id).toBe(linked.id);
    expect(() => linkSlackMember(db, team, linked.id, "U0OTHER")).toThrow();
  });

  it("registers a separate member with a distinct name when the user says no", () => {
    const m = registerSlackMember(db, team, { slackUserId: "U0JISU2", displayName: "지수" });
    expect(m.name).toBe("지수 (2)");
    expect(teamMembers(db, team.id)).toHaveLength(3);
  });

  it("deactivates on leaving the channel and reactivates on return", () => {
    const r = resolveSlackMember(db, team, { slackUserId: "U0NEW", displayName: "영희" });
    deactivateSlackMember(db, team, "U0NEW");
    expect(teamMembers(db, team.id).map((m) => m.name)).not.toContain("영희");
    const back = resolveSlackMember(db, team, { slackUserId: "U0NEW", displayName: "영희" });
    expect(back.status === "member" && back.reactivated).toBe(true);
    expect(back.status === "member" && r.status === "member" && back.member.id).toBe(
      r.status === "member" ? r.member.id : "",
    );
  });

  it("connects a channel and makes the installer admin", () => {
    const r = resolveSlackMember(db, team, { slackUserId: "U0BOSS", displayName: "팀장" });
    if (r.status !== "member") throw new Error();
    connectSlackChannel(db, team, "C0LUNCH", r.member);
    expect(findTeamBySlackChannel(db, "C0LUNCH")?.id).toBe(team.id);
    expect(teamMembers(db, team.id).find((m) => m.name === "팀장")!.role).toBe("admin");
    const other = createTeam(db, "other");
    const o = insertMember(db, other.id, { name: "x" });
    expect(() => connectSlackChannel(db, other, "C0LUNCH", o)).toThrow(/이미 다른 팀/);
  });
});
