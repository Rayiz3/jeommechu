import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  activeAdminCount,
  hasRecords,
  insertMember,
  memberBySlackId,
  sameName,
  setMemberActive,
  teamMembers,
} from "../../services/members";
import { deleteMemberTokens } from "../../services/tokens";
import { type Member, members } from "../../store/schema";
import { getTeam } from "../helpers";
import { defineTool, ok, type ToolContext, ToolError } from "../types";

export interface MemberView {
  id: string;
  name: string;
  role: Member["role"];
  slackLinked: boolean;
  active: boolean;
}

export const memberView = (m: Member): MemberView => ({
  id: m.id,
  name: m.name,
  role: m.role,
  slackLinked: m.slackUserId !== null,
  active: m.deactivatedAt === null,
});

const memberField = z.string().min(1).describe("Member name or ID, as returned by list_members");
const roleField = z.enum(["admin", "member"]);
const slackIdField = z
  .string()
  .regex(/^[UW][A-Z0-9]{2,}$/, "Slack user ID 형식이 아니에요 (예: U012ABCDEF)")
  .describe("Slack user ID from a mention like <@U012ABCDEF>. Omit outside Slack.");

function findByName(ctx: ToolContext, name: string): Member | null {
  const all = teamMembers(ctx.db, ctx.actor.teamId, { includeInactive: true });
  return all.find((m) => m.name === name) ?? all.find((m) => sameName(m.name, name)) ?? null;
}

function requireMember(ctx: ToolContext, query: string): Member {
  const all = teamMembers(ctx.db, ctx.actor.teamId, { includeInactive: true });
  const hit = all.find((m) => m.id === query) ?? findByName(ctx, query);
  if (!hit)
    throw new ToolError("not_found", `멤버가 없어요: ${query}`, {
      members: all.filter((m) => !m.deactivatedAt).map((m) => m.name),
    });
  return hit;
}

type MemberUndo =
  | { kind: "created"; id: string }
  | { kind: "restore"; id: string; slackUserId: string | null; deactivatedAt: number | null };

const restoreFields = (m: Member): MemberUndo => ({
  kind: "restore",
  id: m.id,
  slackUserId: m.slackUserId,
  deactivatedAt: m.deactivatedAt ? m.deactivatedAt.getTime() : null,
});

export const listMembersTool = defineTool({
  name: "list_members",
  description: "Team members with their roles and whether a Slack account is linked.",
  input: z.object({
    include_inactive: z.boolean().default(false).describe("Include members who left"),
  }),
  effect: "read",
  handler: (ctx, { include_inactive }) =>
    ok(
      teamMembers(ctx.db, ctx.actor.teamId, { includeInactive: include_inactive }).map(memberView),
    ),
});

export const addMemberTool = defineTool({
  name: "add_member",
  description:
    "Adds a team member (admin only). With slack_user_id, links an existing name-only member of " +
    "the same name instead of creating a new one. Re-adding a member who left reactivates them.",
  input: z.object({
    name: z.string().trim().min(1).max(40),
    role: roleField.default("member"),
    slack_user_id: slackIdField.optional(),
  }),
  effect: "write",
  role: "admin",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const slackId = input.slack_user_id ?? null;

    if (slackId) {
      const owner = memberBySlackId(ctx.db, team.id, slackId);
      if (owner) {
        if (!owner.deactivatedAt) throw new ToolError("conflict", `이미 팀원이에요: ${owner.name}`);
        setMemberActive(ctx.db, owner.id, true, ctx.now);
        return ok(
          { member: memberView({ ...owner, deactivatedAt: null }), action: "reactivated" },
          restoreFields(owner),
        );
      }
    }

    const same = findByName(ctx, input.name);
    if (same) {
      if (slackId) {
        if (same.slackUserId)
          throw new ToolError(
            "conflict",
            `같은 이름의 멤버가 이미 다른 Slack 계정과 연결돼 있어요: ${same.name}`,
          );
        const linked = ctx.db
          .update(members)
          .set({ slackUserId: slackId, deactivatedAt: null })
          .where(eq(members.id, same.id))
          .returning()
          .get();
        return ok({ member: memberView(linked), action: "linked" }, restoreFields(same));
      }
      if (!same.deactivatedAt) throw new ToolError("conflict", `이미 있는 멤버예요: ${same.name}`);
      setMemberActive(ctx.db, same.id, true, ctx.now);
      return ok(
        { member: memberView({ ...same, deactivatedAt: null }), action: "reactivated" },
        restoreFields(same),
      );
    }

    const created = insertMember(ctx.db, team.id, {
      name: input.name,
      role: input.role,
      slackUserId: slackId,
    });
    return ok({ member: memberView(created), action: "created" }, {
      kind: "created",
      id: created.id,
    } satisfies MemberUndo);
  },
  undo: (ctx, data: MemberUndo) => {
    if (data.kind === "created") {
      if (hasRecords(ctx.db, data.id)) setMemberActive(ctx.db, data.id, false, ctx.now);
      else {
        deleteMemberTokens(ctx.db, data.id);
        ctx.db.delete(members).where(eq(members.id, data.id)).run();
      }
      return;
    }
    ctx.db
      .update(members)
      .set({
        slackUserId: data.slackUserId,
        deactivatedAt: data.deactivatedAt === null ? null : new Date(data.deactivatedAt),
      })
      .where(eq(members.id, data.id))
      .run();
  },
});

export const setMemberRoleTool = defineTool({
  name: "set_member_role",
  description: "Changes a member's role to admin or member (admin only, needs confirmation).",
  input: z.object({ member: memberField, role: roleField }),
  effect: "write",
  role: "admin",
  confirm: true,
  summarize: (input, ctx) =>
    `${requireMember(ctx, input.member).name}의 역할을 ${input.role}(으)로 바꿔요`,
  handler: (ctx, input) => {
    const m = requireMember(ctx, input.member);
    if (m.role === input.role) return ok({ member: memberView(m), changed: false });
    if (m.role === "admin" && !m.deactivatedAt && activeAdminCount(ctx.db, m.teamId) <= 1)
      throw new ToolError("conflict", "마지막 관리자는 member로 바꿀 수 없어요.");
    ctx.db.update(members).set({ role: input.role }).where(eq(members.id, m.id)).run();
    return ok(
      { member: memberView({ ...m, role: input.role }), changed: true },
      { id: m.id, role: m.role },
    );
  },
  undo: (ctx, data: { id: string; role: Member["role"] }) => {
    ctx.db.update(members).set({ role: data.role }).where(eq(members.id, data.id)).run();
  },
});

export const removeMemberTool = defineTool({
  name: "remove_member",
  description:
    "Removes a member from the team (admin only, needs confirmation). A member with history " +
    "(feedback, visits, actions) is deactivated instead so records stay; add_member brings them back.",
  input: z.object({ member: memberField }),
  effect: "destructive",
  role: "admin",
  summarize: (input, ctx) =>
    `${requireMember(ctx, input.member).name}을(를) 팀에서 빼요 (기록이 있으면 비활성으로 남겨요)`,
  handler: (ctx, input) => {
    const m = requireMember(ctx, input.member);
    if (m.id === ctx.actor.memberId)
      throw new ToolError("conflict", "자기 자신은 뺄 수 없어요. 다른 관리자에게 부탁하세요.");
    if (m.role === "admin" && !m.deactivatedAt && activeAdminCount(ctx.db, m.teamId) <= 1)
      throw new ToolError("conflict", "마지막 관리자는 뺄 수 없어요.");
    if (hasRecords(ctx.db, m.id)) {
      if (m.deactivatedAt) throw new ToolError("conflict", `이미 빠진 멤버예요: ${m.name}`);
      setMemberActive(ctx.db, m.id, false, ctx.now);
      return ok({ member: memberView(m), action: "deactivated" }, restoreFields(m));
    }
    deleteMemberTokens(ctx.db, m.id);
    ctx.db.delete(members).where(eq(members.id, m.id)).run();
    return ok({ member: memberView(m), action: "deleted" }, { kind: "deleted", row: m });
  },
  undo: (ctx, data: MemberUndo | { kind: "deleted"; row: Member }) => {
    if (data.kind === "deleted") {
      const r = data.row;
      ctx.db
        .insert(members)
        .values({
          ...r,
          createdAt: new Date(r.createdAt),
          deactivatedAt: r.deactivatedAt ? new Date(r.deactivatedAt) : null,
        })
        .run();
      return;
    }
    if (data.kind === "restore")
      ctx.db
        .update(members)
        .set({
          slackUserId: data.slackUserId,
          deactivatedAt: data.deactivatedAt === null ? null : new Date(data.deactivatedAt),
        })
        .where(eq(members.id, data.id))
        .run();
  },
});
