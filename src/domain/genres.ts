export const GENRES = {
  korean: "한식",
  chinese: "중식",
  japanese: "일식",
  western: "양식",
  asian: "아시안",
  snack: "분식",
  fastfood: "패스트푸드",
  chicken: "치킨",
  meat: "고기",
  seafood: "해산물",
  buffet: "뷔페",
  bar: "술집",
  cafe: "카페",
  other: "기타",
} as const;

export type Genre = keyof typeof GENRES;
export const GENRE_IDS = Object.keys(GENRES) as [Genre, ...Genre[]];

export function genreLabel(genre: string): string {
  return (GENRES as Record<string, string>)[genre] ?? genre;
}

const KAKAO_GENRES: Record<string, Genre> = {
  한식: "korean",
  중식: "chinese",
  일식: "japanese",
  양식: "western",
  아시아음식: "asian",
  분식: "snack",
  패스트푸드: "fastfood",
  치킨: "chicken",
  뷔페: "buffet",
  술집: "bar",
  간식: "snack",
  도시락: "snack",
  카페: "cafe",
};

const KAKAO_SUB_GENRES: Record<string, Genre> = {
  육류: "meat",
  고기: "meat",
  해물: "seafood",
  생선: "seafood",
};

/** Maps a Kakao `category_name` such as "음식점 > 한식 > 육류,고기" to a genre. */
export function genreFromKakaoCategory(categoryName: string): Genre {
  const parts = categoryName.split(">").map((s) => s.trim());
  const sub = parts[2] ?? "";
  for (const [word, genre] of Object.entries(KAKAO_SUB_GENRES)) {
    if (sub.includes(word)) return genre;
  }
  return KAKAO_GENRES[parts[1] ?? ""] ?? "other";
}

/** Accepts a genre ID or its Korean label. */
export function parseGenre(value: string): Genre | null {
  const v = value.trim();
  if (v in GENRES) return v as Genre;
  const entry = Object.entries(GENRES).find(([, label]) => label === v);
  return entry ? (entry[0] as Genre) : null;
}
