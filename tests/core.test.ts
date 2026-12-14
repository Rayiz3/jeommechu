import { describe, expect, it } from "vitest";
import {
  addDays,
  type CorePlace,
  DEFAULT_PARAMS,
  dayDiff,
  planExploration,
  type RecommendInput,
  recommend,
  scorePlaces,
} from "../src/core";

const TODAY = "2026-12-14";

function place(id: string, genre: string, extra: Partial<CorePlace> = {}): CorePlace {
  return { id, name: id, genre, distanceM: 200, price: 9000, aspectSignal: 0, ...extra };
}

function input(overrides: Partial<RecommendInput> = {}): RecommendInput {
  return {
    today: TODAY,
    places: [
      place("a", "korean"),
      place("b", "korean"),
      place("c", "chinese"),
      place("d", "japanese"),
      place("e", "western"),
    ],
    visits: [],
    ratings: [],
    members: [],
    bans: [],
    params: DEFAULT_PARAMS,
    count: 3,
    exploreSlots: 0,
    seed: 42,
    ...overrides,
  };
}

function prob(result: ReturnType<typeof scorePlaces>, id: string): number {
  return result.eligible.find((e) => e.place.id === id)?.probability ?? 0;
}

describe("dates", () => {
  it("counts days between dates", () => {
    expect(dayDiff("2026-12-01", "2026-12-14")).toBe(13);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("scorePlaces", () => {
  it("probabilities sum to 1", () => {
    const r = scorePlaces(input());
    const sum = r.eligible.reduce((s, e) => s + e.probability, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it("applies hard filters", () => {
    const r = scorePlaces(
      input({
        bans: [{ placeId: "a", until: addDays(TODAY, 3), memberId: null }],
        constraints: { excludeGenres: ["chinese"], maxDistance: 300 },
        places: [
          place("a", "korean"),
          place("c", "chinese"),
          place("far", "korean", { distanceM: 900 }),
          place("ok", "korean"),
        ],
      }),
    );
    const reasons = Object.fromEntries(r.excluded.map((e) => [e.place.id, e.reason]));
    expect(reasons).toEqual({ a: "banned", c: "genre_excluded", far: "too_far" });
    expect(r.eligible.map((e) => e.place.id)).toEqual(["ok"]);
  });

  it("ignores expired bans and bans of absent members", () => {
    const r = scorePlaces(
      input({
        bans: [
          { placeId: "a", until: TODAY, memberId: null },
          { placeId: "b", until: addDays(TODAY, 5), memberId: "absent" },
        ],
        members: [{ id: "m1", budget: null, maxDistance: null }],
      }),
    );
    expect(r.excluded).toEqual([]);
  });

  it("place cooldown lowers a place visited yesterday and recovers over time", () => {
    const yesterday = scorePlaces(
      input({ visits: [{ placeId: "d", genre: "japanese", date: addDays(TODAY, -1) }] }),
    );
    const longAgo = scorePlaces(
      input({ visits: [{ placeId: "d", genre: "japanese", date: addDays(TODAY, -30) }] }),
    );
    expect(prob(yesterday, "d")).toBeLessThan(0.05);
    expect(prob(longAgo, "d")).toBeGreaterThan(prob(yesterday, "d") * 5);
  });

  it("genre cooldown lowers other places of a recently eaten genre", () => {
    const base = scorePlaces(input());
    const after = scorePlaces(
      input({ visits: [{ placeId: "a", genre: "korean", date: addDays(TODAY, -1) }] }),
    );
    expect(prob(after, "b")).toBeLessThan(prob(base, "b"));
  });

  it("closer places score higher", () => {
    const r = scorePlaces(
      input({
        places: [
          place("near", "korean", { distanceM: 100 }),
          place("far", "chinese", { distanceM: 800 }),
        ],
      }),
    );
    expect(prob(r, "near")).toBeGreaterThan(prob(r, "far"));
  });

  it("a participant's low ratings veto the place", () => {
    const r = scorePlaces(
      input({
        members: [
          { id: "m1", budget: null, maxDistance: null },
          { id: "m2", budget: null, maxDistance: null },
        ],
        ratings: [
          { memberId: "m1", placeId: "a", rating: 5 },
          { memberId: "m2", placeId: "a", rating: 1 },
        ],
      }),
    );
    expect(r.excluded).toEqual([expect.objectContaining({ reason: "vetoed" })]);
  });

  it("higher temperature flattens the distribution", () => {
    const places = [
      place("near", "korean", { distanceM: 50 }),
      place("far", "chinese", { distanceM: 1500 }),
    ];
    const cold = scorePlaces(input({ places, params: { ...DEFAULT_PARAMS, temperature: 0.5 } }));
    const hot = scorePlaces(input({ places, params: { ...DEFAULT_PARAMS, temperature: 3 } }));
    expect(prob(hot, "far")).toBeGreaterThan(prob(cold, "far"));
  });
});

describe("recommend", () => {
  it("is reproducible from the seed", () => {
    const a = recommend(input({ seed: 7 })).picks.map((p) => p.place.id);
    const b = recommend(input({ seed: 7 })).picks.map((p) => p.place.id);
    expect(a).toEqual(b);
  });

  it("returns distinct places and prefers distinct genres", () => {
    let sameGenreLists = 0;
    for (let seed = 0; seed < 200; seed++) {
      const ids = recommend(input({ seed })).picks.map((p) => p.place.id);
      expect(new Set(ids).size).toBe(3);
      if (ids.includes("a") && ids.includes("b")) sameGenreLists++;
    }
    expect(sameGenreLists).toBeLessThan(40);
  });

  it("fills exploration slots from rarely visited places", () => {
    const visits = ["a", "b", "c", "d"].flatMap((id, i) =>
      [20, 30].map((ago) => ({ placeId: id, genre: `g${i}`, date: addDays(TODAY, -ago - i) })),
    );
    const r = recommend(input({ visits, exploreSlots: 1, count: 3 }));
    expect(r.exploreUsed).toBe(1);
    const explore = r.picks.find((p) => p.slot === "explore");
    expect(explore?.place.id).toBe("e");
    expect(explore?.reasons).toContainEqual({ code: "explore" });
  });

  it("returns fewer picks when not enough places are eligible", () => {
    const r = recommend(input({ places: [place("only", "korean")], count: 3 }));
    expect(r.picks).toHaveLength(1);
  });
});

describe("planExploration", () => {
  it("grants one slot every 1/epsilon days on average", () => {
    let credit = 0;
    let slots = 0;
    for (let day = 0; day < 20; day++) {
      const plan = planExploration(credit, 0.25);
      credit = plan.credit - plan.slots;
      slots += plan.slots;
    }
    expect(slots).toBe(5);
  });
});

describe("personal cooldowns", () => {
  const yesterday = addDays(TODAY, -1);
  const members = [
    { id: "m1", name: "민수", budget: null, maxDistance: null },
    { id: "m2", name: "지수", budget: null, maxDistance: null },
  ];
  const team = [{ placeId: "c", genre: "chinese", date: yesterday }];

  it("softens a team cooldown for someone who missed that lunch", () => {
    const together = scorePlaces(
      input({
        members,
        visits: team,
        memberVisits: [
          { memberId: "m1", placeId: "c", genre: "chinese", date: yesterday },
          { memberId: "m2", placeId: "c", genre: "chinese", date: yesterday },
        ],
      }),
    );
    const jisuAway = scorePlaces(
      input({
        members,
        visits: team,
        memberVisits: [{ memberId: "m1", placeId: "c", genre: "chinese", date: yesterday }],
      }),
    );
    expect(prob(jisuAway, "c")).toBeGreaterThan(prob(together, "c") * 2);
    // with everyone there, the per-member result equals the team cooldown
    const teamOnly = scorePlaces(input({ members, visits: team }));
    expect(prob(together, "c")).toBeCloseTo(prob(teamOnly, "c"), 6);
  });

  it("counts a separate lunch against that member only", () => {
    const r = scorePlaces(
      input({
        members,
        memberVisits: [{ memberId: "m2", placeId: "d", genre: "japanese", date: yesterday }],
      }),
    );
    const d = r.eligible.find((e) => e.place.id === "d")!;
    // geometric mean of 지수's fresh cooldown (~0.22) and 민수's 1
    expect(d.factors.cooldown).toBeCloseTo(Math.sqrt(1 - 0.95 * Math.exp(-1 / 5)), 6);
  });

  it("says who has not been there yet", () => {
    const r = recommend(
      input({
        members,
        visits: team,
        memberVisits: [
          { memberId: "m1", placeId: "c", genre: "chinese", date: addDays(TODAY, -20) },
        ],
        count: 5,
      }),
    );
    const c = r.picks.find((p) => p.place.id === "c")!;
    expect(c.reasons).toContainEqual({ code: "new_for", members: ["지수"] });
    const a = r.picks.find((p) => p.place.id === "a")!;
    expect(a.reasons).toContainEqual({ code: "new" });
  });
});
