import { Cron } from "croner";
import Holidays from "date-holidays";
import { isNotNull } from "drizzle-orm";
import type { DateStr } from "../core";
import {
  feedbackTimeOf,
  resolveTeamSettings,
  type TeamSettings,
  type WEEKDAYS,
} from "../domain/settings";
import type { Log } from "../logger";
import { getSession } from "../services/recommendation";
import type { DB } from "../store/db";
import { type Team, teams } from "../store/schema";

/** Per-team lunch and feedback jobs (DESIGN.md 10, 11.3). A one-minute tick, so missed runs recover. */

export type Weekday = (typeof WEEKDAYS)[number];

export interface Clock {
  date: DateStr;
  /** HH:MM, 24h. */
  time: string;
  weekday: Weekday;
}

export function localClock(timezone: string, now: Date): Clock {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}` as DateStr,
    time: `${parts.hour}:${parts.minute}`,
    weekday: String(parts.weekday).toLowerCase().slice(0, 3) as Weekday,
  };
}

export type Job = "lunch" | "feedback";

/**
 * Lunch card: from lunchTime until feedbackTime, once (a late start still posts it).
 * Feedback DMs: from the feedback time (default lunch + 90 min) until the end of the day, once,
 * only if a card went out. Members who don't answer are never asked again (no reminders).
 */
export function dueJobs(input: {
  settings: TeamSettings;
  clock: Clock;
  holiday: boolean;
  cardPosted: boolean;
  feedbackSent: boolean;
}): Job[] {
  const { settings: s, clock } = input;
  if (!s.workdays.includes(clock.weekday)) return [];
  if (s.skipHolidays && input.holiday) return [];
  const jobs: Job[] = [];
  const feedbackTime = feedbackTimeOf(s);
  if (!input.cardPosted && clock.time >= s.lunchTime && clock.time < feedbackTime)
    jobs.push("lunch");
  if (input.cardPosted && !input.feedbackSent && clock.time >= feedbackTime) jobs.push("feedback");
  return jobs;
}

const holidays = new Holidays("KR");

/** Korean public holidays (observances such as Parents' Day are not days off). */
export function isKoreanHoliday(date: DateStr): boolean {
  const hits = holidays.isHoliday(new Date(`${date}T12:00:00+09:00`));
  return Array.isArray(hits) && hits.some((h) => h.type === "public");
}

export interface JobRunner {
  postLunchCard(team: Team): Promise<unknown>;
  sendFeedbackDms(team: Team): Promise<unknown>;
}

export async function tick(
  db: DB,
  runner: JobRunner,
  now = new Date(),
  log: Log = (msg) => console.log(msg),
): Promise<void> {
  const connected = db.select().from(teams).where(isNotNull(teams.slackChannel)).all();
  for (const team of connected) {
    try {
      const settings = resolveTeamSettings(team.settings);
      const clock = localClock(team.timezone, now);
      const session = getSession(db, team.id, clock.date);
      const jobs = dueJobs({
        settings,
        clock,
        holiday: isKoreanHoliday(clock.date),
        cardPosted: Boolean(session?.slackTs),
        feedbackSent: Boolean(session?.feedbackSentAt),
      });
      for (const job of jobs) {
        log(`[scheduler] ${team.name}: ${job === "lunch" ? "점심 카드" : "피드백 DM"}`);
        if (job === "lunch") await runner.postLunchCard(team);
        else await runner.sendFeedbackDms(team);
      }
    } catch (e) {
      log(`[scheduler] ${team.name}: 실패 ${(e as Error).message}`, "error");
    }
  }
}

export function startScheduler(db: DB, runner: JobRunner, log?: Log): Cron {
  return new Cron("* * * * *", { protect: true }, () => tick(db, runner, new Date(), log));
}
