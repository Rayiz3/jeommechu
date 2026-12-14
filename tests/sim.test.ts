import { describe, expect, it } from "vitest";
import { DEFAULT_PARAMS } from "../src/core";
import { htmlReport, parseParams, simulate } from "../src/sim";

describe("simulator", () => {
  const run = (params = DEFAULT_PARAMS, seed = 7) =>
    simulate({ days: 40, users: 4, seed, params, placeCount: 20 });

  it("is deterministic for a seed and skips weekends", () => {
    const a = run();
    expect(run().timeline).toEqual(a.timeline);
    expect(a.timeline).toHaveLength(40);
    for (const d of a.timeline)
      expect([0, 6]).not.toContain(new Date(`${d.date}T00:00Z`).getUTCDay());
    expect(a.metrics.coverage).toBeGreaterThan(0.5);
    expect(a.metrics.exploreRate).toBeCloseTo(0.25, 1);
  });

  it("repeats places sooner with a weak cooldown", () => {
    const avg = (tau: number) => {
      let sum = 0;
      for (let s = 1; s <= 6; s++)
        sum += run(
          { ...DEFAULT_PARAMS, cooldownFloor: tau === 0 ? 1 : 0.02, cooldownTauDays: tau || 1 },
          s,
        ).metrics.revisitMedian!;
      return sum / 6;
    };
    expect(avg(10)).toBeGreaterThan(avg(0));
  });

  it("reads parameter files and refuses unknown keys", () => {
    expect(parseParams("temperature: 0.7\n# note\ncooldownTauDays = 8")).toEqual({
      temperature: 0.7,
      cooldownTauDays: 8,
    });
    expect(parseParams('{"genreAlpha": 1.2}')).toEqual({ genreAlpha: 1.2 });
    expect(() => parseParams("tau: 3")).toThrow(/알 수 없는 파라미터/);
  });

  it("writes an HTML report", () => {
    const r = run();
    const html = htmlReport({
      title: "t",
      variants: [{ label: "기본", metrics: r.metrics }],
      sample: r,
    });
    expect(html).toContain("상위 5곳 점유율");
    expect(html.match(/<tr>/g)!.length).toBeGreaterThan(40);
  });
});
