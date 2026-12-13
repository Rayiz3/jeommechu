import { genreFromKakaoCategory } from "../../domain/genres";
import type { GeocodeResult, MapPlace, MapProvider } from "./types";

const BASE = "https://dapi.kakao.com/v2/local";
const PAGE_SIZE = 15;
const MAX_PAGES = 45;
/** Kakao returns a limited number of results per query, so large areas are split into tiles. */
const TILE_RADIUS_M = 350;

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

  private async categoryAt(lat: number, lng: number, radius: number): Promise<MapPlace[]> {
    const out: MapPlace[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const r = await this.get<KakaoDoc>("search/category.json", {
        category_group_code: "FD6",
        x: lng,
        y: lat,
        radius: Math.round(radius),
        page,
        size: PAGE_SIZE,
        sort: "distance",
      });
      out.push(...r.documents.map((d) => this.toPlace(d)));
      if (r.meta.is_end) break;
    }
    return out;
  }

  async nearbyRestaurants(lat: number, lng: number, radiusM: number): Promise<MapPlace[]> {
    const centers: [number, number][] = [];
    if (radiusM <= TILE_RADIUS_M) centers.push([lat, lng]);
    else {
      const step = TILE_RADIUS_M * 1.4;
      const dLat = step / 111_320;
      const dLng = step / (111_320 * Math.cos((lat * Math.PI) / 180));
      const n = Math.ceil(radiusM / step);
      for (let i = -n; i <= n; i++) {
        for (let j = -n; j <= n; j++) {
          if (Math.hypot(i * step, j * step) <= radiusM + TILE_RADIUS_M) {
            centers.push([lat + i * dLat, lng + j * dLng]);
          }
        }
      }
    }
    const byId = new Map<string, MapPlace>();
    for (const [cLat, cLng] of centers) {
      for (const p of await this.categoryAt(cLat, cLng, Math.min(radiusM, TILE_RADIUS_M))) {
        byId.set(p.sourceId, p);
      }
    }
    return [...byId.values()];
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
