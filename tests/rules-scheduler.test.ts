import { describe, expect, it } from "vitest";
import { localClock } from "../src/domain/clock";
import { checkTeamTimes, feedbackTimeOf, resolveTeamSettings } from "../src/domain/settings";
import {
  DECLINE_FEEDBACK,
  feedbackFromText,
  parseByRules,
  parseClock,
  parseDelay,
  parseTimeCommand,
  ratingOnly,
  stripSlackMarkup,
} from "../src/llm/rules";
import { dueJobs, isKoreanHoliday } from "../src/scheduler";

const places = [
  { id: "p_gukbap", name: "할매국밥" },
  { id: "p_mara", name: "라라마라탕" },
  { id: "p_gimbap", name: "김밥천국" },
];
const findPlaces = (q: string) =>
  places
    .map((p) => ({
      ...p,
      match: p.name === q ? 100 : p.name.startsWith(q) ? 85 : p.name.includes(q) ? 70 : 0,
    }))
    .filter((p) => p.match > 0)
    .sort((a, b) => b.match - a.match);
const env = (context: "card" | "mention" | "dm" = "card") => ({
  context,
  candidates: places.slice(0, 2).map((p) => ({ placeId: p.id, name: p.name })),
  findPlaces,
});

describe("rule parser", () => {
  it("strips Slack markup", () => {
    expect(stripSlackMarkup("<@U123> 2번 <https://x.y|링크>")).toBe("2번");
  });

  it.each([
    ["2번", { name: "confirm_choice", input: { place_id: "p_mara" } }],
    ["1번으로 가자", { name: "confirm_choice", input: { place_id: "p_gukbap" } }],
    ["오늘은 국밥 감", { name: "confirm_choice", input: { place_id: "p_gukbap" } }],
    ["김밥천국", { name: "confirm_choice", input: { place_id: "p_gimbap" } }],
    ["마라탕으로!", { name: "confirm_choice", input: { place_id: "p_mara" } }],
    ["다시", { name: "reroll_today", input: {} }],
    ["다른 거 추천해줘", { name: "reroll_today", input: {} }],
    ["중식 말고 다시", { name: "reroll_today", input: { exclude_genres: ["chinese"] } }],
    [
      "한식이랑 분식 말고",
      { name: "reroll_today", input: { exclude_genres: ["korean", "snack"] } },
    ],
    ["오늘 도시락", { name: "skip_today", input: {} }],
    ["패스", { name: "skip_today", input: {} }],
  ])("%s", async (text, call) => {
    expect(await parseByRules(text, env())).toEqual([call]);
  });

  it("leaves sentences, unknown places and out-of-range numbers to the LLM", async () => {
    expect(await parseByRules("어제 국밥 너무 짰고 사장님이 불친절했어", env())).toBeNull();
    expect(await parseByRules("스시", env())).toBeNull();
    expect(await parseByRules("5번", env())).toBeNull();
  });

  it("treats a place name in a DM as where they went", async () => {
    expect(await parseByRules("김밥천국", env("dm"))).toEqual([
      { name: "report_visit", input: { place_id: "p_gimbap" } },
    ]);
    expect(await parseByRules("패스", env("dm"))).toBeNull();
  });
});

describe("scheduler", () => {
  const settings = resolveTeamSettings({});
  const at = (iso: string) => localClock("Asia/Seoul", new Date(iso));

  it("reads the local clock in the team time zone", () => {
    expect(at("2026-12-14T03:05:00Z")).toEqual({
      date: "2026-12-14",
      time: "12:05",
      weekday: "mon",
    });
    expect(at("2026-12-13T15:30:00Z")).toEqual({
      date: "2026-12-14",
      time: "00:30",
      weekday: "mon",
    });
  });

  it("posts the card from lunch time until feedback time, once", () => {
    const base = { settings, holiday: false, cardPosted: false, feedbackSent: false };
    expect(dueJobs({ ...base, clock: at("2026-12-14T02:59:00Z") })).toEqual([]);
    expect(dueJobs({ ...base, clock: at("2026-12-14T03:00:00Z") })).toEqual(["lunch"]);
    expect(dueJobs({ ...base, clock: at("2026-12-14T04:10:00Z") })).toEqual(["lunch"]); // late start
    expect(dueJobs({ ...base, clock: at("2026-12-14T04:40:00Z") })).toEqual([]); // past 13:30, no card
    expect(dueJobs({ ...base, cardPosted: true, clock: at("2026-12-14T03:30:00Z") })).toEqual([]);
  });

  it("sends feedback after feedback time only when a card went out", () => {
    const base = { settings, holiday: false, cardPosted: true, feedbackSent: false };
    expect(dueJobs({ ...base, clock: at("2026-12-14T04:30:00Z") })).toEqual(["feedback"]);
    expect(dueJobs({ ...base, feedbackSent: true, clock: at("2026-12-14T04:30:00Z") })).toEqual([]);
  });

  it("skips weekends and public holidays", () => {
    const base = { settings, cardPosted: false, feedbackSent: false };
    expect(dueJobs({ ...base, holiday: false, clock: at("2026-12-12T03:00:00Z") })).toEqual([]); // Sat
    expect(dueJobs({ ...base, holiday: false, clock: at("2026-12-13T03:00:00Z") })).toEqual([]); // Sun
    expect(dueJobs({ ...base, holiday: true, clock: at("2026-12-14T03:00:00Z") })).toEqual([]);
    expect(isKoreanHoliday("2026-12-25")).toBe(true);
    expect(isKoreanHoliday("2026-12-14")).toBe(false);
  });
});

describe("notification times", () => {
  it("asks for feedback 90 minutes after lunch by default, following the lunch time", () => {
    expect(feedbackTimeOf(resolveTeamSettings({}))).toBe("13:30");
    expect(feedbackTimeOf(resolveTeamSettings({ lunchTime: "11:30" }))).toBe("13:00");
    expect(
      feedbackTimeOf(resolveTeamSettings({ lunchTime: "11:30", feedbackDelayMinutes: 120 })),
    ).toBe("13:30");
    expect(feedbackTimeOf(resolveTeamSettings({ lunchTime: "11:30", feedbackTime: "14:00" }))).toBe(
      "14:00",
    );
  });

  it("refuses a feedback time before lunch or past midnight", () => {
    expect(checkTeamTimes(resolveTeamSettings({ feedbackTime: "11:00" }))).toMatch(/뒤여야/);
    expect(
      checkTeamTimes(resolveTeamSettings({ lunchTime: "23:00", feedbackDelayMinutes: 90 })),
    ).toMatch(/자정/);
    expect(checkTeamTimes(resolveTeamSettings({}))).toBeNull();
  });

  it("moves the scheduler's feedback job with the lunch time", () => {
    const settings = resolveTeamSettings({ lunchTime: "11:30" });
    const clock = (time: string) => ({
      date: "2026-12-14" as const,
      time,
      weekday: "mon" as const,
    });
    const base = { settings, holiday: false, cardPosted: true, feedbackSent: false };
    expect(dueJobs({ ...base, clock: clock("12:59") })).toEqual([]);
    expect(dueJobs({ ...base, clock: clock("13:00") })).toEqual(["feedback"]);
  });

  it("parses Korean times and delays", () => {
    expect(parseClock("11:30")).toBe("11:30");
    expect(parseClock("11시 반")).toBe("11:30");
    expect(parseClock("오후 1시 10분")).toBe("13:10");
    expect(parseClock("1:30")).toBe("13:30");
    expect(parseClock("오전 1시")).toBe("01:00");
    expect(parseClock("25:00")).toBeNull();
    expect(parseDelay("2시간 뒤")).toBe(120);
    expect(parseDelay("1시간 반")).toBe(90);
    expect(parseDelay("+45")).toBe(45);
    expect(parseDelay("90분 후")).toBe(90);
  });

  it("reads /jmc time arguments", () => {
    expect(parseTimeCommand("")).toEqual({ kind: "show" });
    expect(parseTimeCommand("11:30")).toEqual({ kind: "set", patch: { lunchTime: "11:30" } });
    expect(parseTimeCommand("점심 11시 반")).toEqual({
      kind: "set",
      patch: { lunchTime: "11:30" },
    });
    expect(parseTimeCommand("후기 13:30")).toEqual({
      kind: "set",
      patch: { feedbackTime: "13:30" },
    });
    expect(parseTimeCommand("후기 2시간 뒤")).toEqual({
      kind: "set",
      patch: { feedbackTime: null, feedbackDelayMinutes: 120 },
    });
    expect(parseTimeCommand("후기 1시 반")).toEqual({
      kind: "set",
      patch: { feedbackTime: "13:30" },
    });
    expect(parseTimeCommand("feedback 기본")).toEqual({
      kind: "set",
      patch: { feedbackTime: null, feedbackDelayMinutes: 90 },
    });
    expect(parseTimeCommand("후기 5분 뒤").kind).toBe("error");
    expect(parseTimeCommand("아무때나").kind).toBe("error");
  });
});

describe("replies to the feedback question", () => {
  it("takes a bare rating, but not a review with a rating in it", () => {
    for (const t of ["4점", "4점이요", "별 4개", "4/5", "4", "★★★★", "★★★★☆", "⭐⭐⭐⭐"])
      expect(ratingOnly(t), t).toBe(4);
    for (const t of ["4점인데 짰어요", "★★★★ 근데 멀어요", "6점", "45", "맛있었어요"])
      expect(ratingOnly(t), t).toBeNull();
  });

  it("reads a rating and tags from free text", () => {
    expect(feedbackFromText("4점! 근데 좀 짰어요")).toEqual({ rating: 4, tags: ["salty"] });
    expect(feedbackFromText("맛있었고 양 많았어요. 웨이팅 좀 있었음")).toEqual({
      tags: ["tasty", "big-portion", "waiting"],
    });
    expect(feedbackFromText("비싸서 별로")).toEqual({ tags: ["bland", "pricey"] });
    expect(feedbackFromText("★★★★★")).toEqual({ rating: 5, tags: [] });
    expect(feedbackFromText("그럭저럭")).toEqual({ tags: [] });
  });

  it("recognizes 'I didn't eat there'", () => {
    for (const t of ["안 먹었어요", "오늘은 따로 먹음", "패스", "저 오늘 못 갔어요"])
      expect(DECLINE_FEEDBACK.test(t)).toBe(true);
    for (const t of ["맛있었어요", "안 짰어요 좋았음"])
      expect(DECLINE_FEEDBACK.test(t)).toBe(false);
  });
});

describe("someone else not joining", () => {
  const env = (context: "card" | "mention") => ({ context, candidates: [], findPlaces });
  it("reads a teammate's name or mention, and leaves the bot's mention alone", async () => {
    expect(await parseByRules("지수님은 오늘 같이 안 먹어요", env("card"))).toEqual([
      { name: "skip_today", input: { member: "지수" } },
    ]);
    expect(await parseByRules("<@UBOT> <@U_JISU> 오늘 휴가예요", env("mention"))).toEqual([
      { name: "skip_today", input: { member: "<@U_JISU>" } },
    ]);
    expect(await parseByRules("<@UBOT> 오늘 같이 안 먹어요", env("mention"))).toEqual([
      { name: "skip_today", input: {} },
    ]);
    expect(await parseByRules("지수님 맛있대요", env("card"))).toBeNull();
  });
});

describe("someone eating elsewhere", () => {
  const env = (context: "card" | "dm" | "mention") => ({ context, candidates: [], findPlaces });
  it("records it for that person instead of confirming the team's lunch", async () => {
    expect(await parseByRules("지수님은 따로 마라탕 먹었대", env("card"))).toEqual([
      { name: "report_visit", input: { place_id: "p_mara", member: "지수" } },
    ]);
    expect(
      await parseByRules("<@UBOT> <@U_JISU> 어제 따로 김밥천국 갔어요", env("mention")),
    ).toEqual([
      {
        name: "report_visit",
        input: { place_id: "p_gimbap", member: "<@U_JISU>", date: "yesterday" },
      },
    ]);
    expect(await parseByRules("저 오늘 따로 국밥 먹었어요", env("dm"))).toEqual([
      { name: "report_visit", input: { place_id: "p_gukbap", member: "me" } },
    ]);
  });

  it("treats a place-less note as not joining, and never guesses an unknown place", async () => {
    expect(await parseByRules("지수님은 오늘 따로 먹어요", env("card"))).toEqual([
      { name: "skip_today", input: { member: "지수" } },
    ]);
    expect(await parseByRules("지수님은 따로 초밥집 갔대", env("card"))).toBeNull();
    expect(await parseByRules("철수님 마라탕", env("card"))).toBeNull();
  });
});
