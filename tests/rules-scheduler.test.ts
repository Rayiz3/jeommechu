import { describe, expect, it } from "vitest";
import { resolveTeamSettings } from "../src/domain/settings";
import { parseByRules, stripSlackMarkup } from "../src/llm/rules";
import { dueJobs, isKoreanHoliday, localClock } from "../src/scheduler";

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
    expect(dueJobs({ ...base, holiday: true, clock: at("2026-12-14T03:00:00Z") })).toEqual([]);
    expect(isKoreanHoliday("2026-12-25")).toBe(true);
    expect(isKoreanHoliday("2026-12-14")).toBe(false);
  });
});
