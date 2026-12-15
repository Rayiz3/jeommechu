import { afterEach, expect, it, vi } from "vitest";
import { KakaoMapProvider } from "../src/providers/map/kakao";

afterEach(() => vi.unstubAllGlobals());

const LAT = 37.5;
const LNG = 127;

/** A Kakao stand-in: 45 results per query at most, 15 per page, as the real API does. */
function fakeKakao(spots: { id: string; lat: number; lng: number }[]) {
  const fetch = vi.fn(async (input: URL | string) => {
    const q = new URL(String(input)).searchParams;
    const [x1, y1, x2, y2] = q.get("rect")!.split(",").map(Number) as [
      number,
      number,
      number,
      number,
    ];
    const hits = spots.filter((s) => s.lng >= x1 && s.lng <= x2 && s.lat >= y1 && s.lat <= y2);
    const page = Number(q.get("page"));
    const served = hits.slice(0, 45);
    return Response.json({
      meta: {
        total_count: hits.length,
        pageable_count: served.length,
        is_end: page * 15 >= served.length,
      },
      documents: served.slice((page - 1) * 15, page * 15).map((s) => ({
        id: s.id,
        place_name: s.id,
        category_name: "음식점 > 한식",
        x: String(s.lng),
        y: String(s.lat),
        address_name: "",
        road_address_name: "",
        place_url: "",
        distance: "",
      })),
    });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

it("asks once for a sparse area, and drops places outside the circle", async () => {
  const fetch = fakeKakao([
    { id: "near", lat: LAT + 0.001, lng: LNG },
    // inside the square, about 900 m away
    { id: "corner", lat: LAT + 0.006, lng: LNG + 0.007 },
  ]);
  const kakao = new KakaoMapProvider("k");
  const got = await kakao.nearbyRestaurants(LAT, LNG, 700);
  expect(got.map((p) => [p.sourceId, p.distanceM])).toEqual([["near", 111]]);
  expect(fetch).toHaveBeenCalledTimes(1);
  // the real import right after the preview
  await kakao.nearbyRestaurants(LAT, LNG, 700);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("splits crowded areas until every place is listed", async () => {
  const spots = Array.from({ length: 200 }, (_, i) => ({
    id: `p${i}`,
    lat: LAT + ((i % 20) - 10) * 0.00012,
    lng: LNG + (Math.floor(i / 20) - 5) * 0.0002,
  }));
  fakeKakao(spots);
  const got = await new KakaoMapProvider("k").nearbyRestaurants(LAT, LNG, 300);
  expect(got).toHaveLength(200);
});
