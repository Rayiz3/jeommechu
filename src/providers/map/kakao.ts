import { genreFromKakaoCategory } from "../../domain/genres";
import { haversineM } from "../../services/geo";
import type { GeocodeResult, MapPlace, MapProvider } from "./types";

const BASE = "https://dapi.kakao.com/v2/local";
const PAGE_SIZE = 15;
/** Kakao serves at most this many results per query, whatever `total_count` says. */
const MAX_RESULTS = 45;
/** Stop splitting here: more than 45 restaurants in one building cannot be told apart by area. */
const MIN_AREA_M = 30;
const CONCURRENCY = 5;
/** A preview is usually followed by the real import of the same area. */
const REUSE_MS = 10 * 60_000;
const M_PER_DEG_LAT = 111_195;

/** Square area around (x, y), meters east and north of the search center. */
interface Area {
  x: number;
  y: number;
  half: number;
}

interface KakaoDoc {
  id: string;
  place_name: string;
  category_name: string;
  x: string;
  y: string;
  road_address_name?: string;
  address_name?: string;
  place_url?: string;
  distance?: string;
}

interface KakaoResponse<T> {
  meta: { is_end: boolean; pageable_count: number; total_count: number };
  documents: T[];
}

export class KakaoMapProvider implements MapProvider {
  readonly name = "kakao" as const;
  private last: { key: string; at: number; places: MapPlace[] } | null = null;

  constructor(private readonly apiKey: string) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env): KakaoMapProvider | null {
    const key = env.KAKAO_REST_API_KEY;
    return key ? new KakaoMapProvider(key) : null;
  }

  private async get<T>(
    path: string,
    params: Record<string, string | number>,
  ): Promise<KakaoResponse<T>> {
    const url = new URL(`${BASE}/${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    const res = await fetch(url, { headers: { Authorization: `KakaoAK ${this.apiKey}` } });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Kakao API ${res.status}: ${body.slice(0, 200)}`);
    }
    return (await res.json()) as KakaoResponse<T>;
  }

  private toPlace(d: KakaoDoc): MapPlace {
    return {
      sourceId: d.id,
      name: d.place_name,
      category: d.category_name,
      genre: genreFromKakaoCategory(d.category_name),
      lat: Number(d.y),
      lng: Number(d.x),
      address: d.road_address_name || d.address_name || null,
      url: d.place_url ?? null,
      distanceM: d.distance ? Number(d.distance) : null,
    };
  }

  /**
   * All restaurants within the radius, nearest first. Starts from one area covering the circle and
   * splits only the areas that hold more than Kakao would return.
   */
  async nearbyRestaurants(lat: number, lng: number, radiusM: number): Promise<MapPlace[]> {
    const key = `${lat},${lng},${radiusM}`;
    if (this.last?.key === key && Date.now() - this.last.at < REUSE_MS) return this.last.places;

    const byId = new Map<string, MapPlace>();
    let areas: Area[] = [{ x: 0, y: 0, half: radiusM }];
    while (areas.length) {
      const next: Area[] = [];
      for (let i = 0; i < areas.length; i += CONCURRENCY) {
        const batch = areas.slice(i, i + CONCURRENCY);
        for (const r of await Promise.all(batch.map((a) => this.searchArea(lat, lng, a)))) {
          next.push(...r.split);
          for (const p of r.places) {
            const distanceM = Math.round(haversineM(lat, lng, p.lat, p.lng));
            if (distanceM <= radiusM) byId.set(p.sourceId, { ...p, distanceM });
          }
        }
      }
      // corners of the square that the circle does not reach
      areas = next.filter(
        (a) =>
          Math.hypot(Math.max(0, Math.abs(a.x) - a.half), Math.max(0, Math.abs(a.y) - a.half)) <=
          radiusM,
      );
    }
    const places = [...byId.values()].sort((a, b) => a.distanceM! - b.distanceM!);
    this.last = { key, at: Date.now(), places };
    return places;
  }

  /** The restaurants in an area, or its four quarters when there are too many to list. */
  private async searchArea(
    lat: number,
    lng: number,
    a: Area,
  ): Promise<{ places: MapPlace[]; split: Area[] }> {
    const perLng = M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
    const rect = [
      lng + (a.x - a.half) / perLng,
      lat + (a.y - a.half) / M_PER_DEG_LAT,
      lng + (a.x + a.half) / perLng,
      lat + (a.y + a.half) / M_PER_DEG_LAT,
    ].join(",");
    const places: MapPlace[] = [];
    for (let page = 1; page <= MAX_RESULTS / PAGE_SIZE; page++) {
      const r = await this.get<KakaoDoc>("search/category.json", {
        category_group_code: "FD6",
        rect,
        page,
        size: PAGE_SIZE,
      });
      if (r.meta.total_count > MAX_RESULTS && a.half * 2 > MIN_AREA_M) {
        const h = a.half / 2;
        const split = [-h, h].flatMap((dx) =>
          [-h, h].map((dy) => ({ x: a.x + dx, y: a.y + dy, half: h })),
        );
        return { places: [], split };
      }
      places.push(...r.documents.map((d) => this.toPlace(d)));
      if (r.meta.is_end) break;
    }
    return { places, split: [] };
  }

  async searchKeyword(query: string, lat: number | null, lng: number | null): Promise<MapPlace[]> {
    const params: Record<string, string | number> = {
      query,
      size: PAGE_SIZE,
      category_group_code: "FD6",
    };
    if (lat !== null && lng !== null) Object.assign(params, { x: lng, y: lat, sort: "distance" });
    const r = await this.get<KakaoDoc>("search/keyword.json", params);
    return r.documents.map((d) => this.toPlace(d));
  }

  async geocode(address: string): Promise<GeocodeResult | null> {
    const r = await this.get<{ x: string; y: string; address_name: string }>(
      "search/address.json",
      {
        query: address,
      },
    );
    const d = r.documents[0];
    if (d) return { lat: Number(d.y), lng: Number(d.x), address: d.address_name };
    const k = await this.get<KakaoDoc>("search/keyword.json", { query: address, size: 1 });
    const p = k.documents[0];
    return p
      ? {
          lat: Number(p.y),
          lng: Number(p.x),
          address: p.road_address_name || p.address_name || address,
        }
      : null;
  }
}
