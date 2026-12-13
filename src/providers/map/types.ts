export interface MapPlace {
  sourceId: string;
  name: string;
  /** Provider category text, e.g. "음식점 > 한식 > 국밥". */
  category: string;
  genre: string;
  lat: number;
  lng: number;
  address: string | null;
  url: string | null;
  distanceM: number | null;
}

export interface GeocodeResult {
  lat: number;
  lng: number;
  address: string;
}

/** Map provider interface (DESIGN.md 2: replaceable plugin). */
export interface MapProvider {
  readonly name: "kakao";
  /** All restaurants within the radius of a point. */
  nearbyRestaurants(lat: number, lng: number, radiusM: number): Promise<MapPlace[]>;
  /** Keyword search near a point. */
  searchKeyword(query: string, lat: number | null, lng: number | null): Promise<MapPlace[]>;
  geocode(address: string): Promise<GeocodeResult | null>;
}
