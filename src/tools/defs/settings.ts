import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  checkTeamTimes,
  feedbackTimeOf,
  memberSettingsSchema,
  mergeSettings,
  resolveMemberSettings,
  resolveTeamSettings,
  teamSettingsSchema,
} from "../../domain/settings";
import { errors as E } from "../../messages/errors";
import { summaries } from "../../messages/tools";
import { members, teams } from "../../store/schema";
import { getTeam } from "../helpers";
import { defineTool, ok, ToolError } from "../types";

function currentMember(ctx: Parameters<typeof getTeam>[0]) {
  const m = ctx.db.select().from(members).where(eq(members.id, ctx.actor.memberId)).get();
  if (!m) throw new ToolError("not_found", E.memberMissing);
  return m;
}

export const getSettingsTool = defineTool({
  name: "get_settings",
  description:
    "Team settings (lunch/feedback time, workdays, algorithm parameters) or the caller's personal settings.",
  input: z.object({ scope: z.enum(["team", "me"]).default("me") }),
  effect: "read",
  handler: (ctx, { scope }) => {
    if (scope === "team") {
      const team = getTeam(ctx);
      const settings = resolveTeamSettings(team.settings);
      return ok({
        scope,
        timezone: team.timezone,
        location: { lat: team.lat, lng: team.lng, address: team.address },
        settings,
        schedule: { lunchAt: settings.lunchTime, feedbackAt: feedbackTimeOf(settings) },
      });
    }
    return ok({ scope, settings: resolveMemberSettings(currentMember(ctx).settings) });
  },
});

export const updateSettingsTool = defineTool({
  name: "update_settings",
  description:
    "Updates settings with a partial patch in camelCase. Personal (scope=me): temperature (adventure level), " +
    "maxDistance (m), budget (KRW), feedbackDm. Team (scope=team, admin only, needs confirmation): " +
    "lunchTime ('HH:MM', lunch card), feedbackDelayMinutes (feedback question this many minutes after lunchTime, " +
    "default 90) or feedbackTime ('HH:MM' fixed; null = use the delay), workdays, skipHolidays, recommendCount, " +
    "maxDistance, algo.{parameter}. Use null to reset.",
  input: z.object({
    scope: z.enum(["team", "me"]).default("me"),
    patch: z.record(z.string(), z.unknown()),
  }),
  effect: "write",
  confirm: (input) => input.scope === "team",
  summarize: (input) => summaries.teamSettings(JSON.stringify(input.patch)),
  handler: (ctx, input) => {
    if (input.scope === "team") {
      if (ctx.actor.role !== "admin") throw new ToolError("forbidden", E.teamSettingsAdminOnly);
      const team = getTeam(ctx);
      const next = mergeSettings(team.settings, input.patch);
      const parsed = teamSettingsSchema.safeParse(next);
      if (!parsed.success) throw new ToolError("invalid_input", z.prettifyError(parsed.error));
      const timeError = checkTeamTimes(parsed.data);
      if (timeError) throw new ToolError("invalid_input", timeError);
      ctx.db.update(teams).set({ settings: next }).where(eq(teams.id, team.id)).run();
      return ok(
        {
          scope: input.scope,
          settings: parsed.data,
          schedule: { lunchAt: parsed.data.lunchTime, feedbackAt: feedbackTimeOf(parsed.data) },
        },
        { scope: "team", id: team.id, previous: team.settings },
      );
    }
    const member = currentMember(ctx);
    const next = mergeSettings(member.settings, input.patch);
    const parsed = memberSettingsSchema.safeParse(next);
    if (!parsed.success) throw new ToolError("invalid_input", z.prettifyError(parsed.error));
    ctx.db.update(members).set({ settings: next }).where(eq(members.id, member.id)).run();
    return ok(
      { scope: input.scope, settings: parsed.data },
      { scope: "me", id: member.id, previous: member.settings },
    );
  },
  undo: (ctx, data: { scope: "team" | "me"; id: string; previous: Record<string, unknown> }) => {
    if (data.scope === "team")
      ctx.db.update(teams).set({ settings: data.previous }).where(eq(teams.id, data.id)).run();
    else
      ctx.db.update(members).set({ settings: data.previous }).where(eq(members.id, data.id)).run();
  },
});
