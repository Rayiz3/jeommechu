import type { DateStr } from "../core";
import type { WEEKDAYS } from "./settings";

export type Weekday = (typeof WEEKDAYS)[number];

/** A team's local date and time, used by the scheduler and the feedback asks. */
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
