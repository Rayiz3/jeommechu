import { z } from "zod";

/** Fixed aspect taxonomy (DESIGN.md 6.2). Free text belongs in `note`. */
export const ASPECTS = [
  "taste",
  "price",
  "portion",
  "wait",
  "distance",
  "ambience",
  "hygiene",
] as const;
export type Aspect = (typeof ASPECTS)[number];

export const aspectSchema = z.object({
  aspect: z
    .enum(ASPECTS)
    .describe(
      "taste: flavor. price: whether the place was expensive (a fact about the place, not a preference). " +
        "portion: amount of food. wait: waiting time. distance: felt distance. ambience, hygiene.",
    ),
  polarity: z.union([z.literal(1), z.literal(-1)]).describe("1 = good, -1 = bad"),
  note: z.string().max(200).optional().describe("Short original wording, e.g. '짰음'"),
});
export type AspectFeedback = z.infer<typeof aspectSchema>;

/** Aspects that update shared place estimates rather than personal preference. */
export const SHARED_SIGNAL_ASPECTS: readonly Aspect[] = ["price", "wait"];

/** Short tags for buttons and CLI `--tag`. */
export const TAGS: Record<string, AspectFeedback & { label: string }> = {
  tasty: { aspect: "taste", polarity: 1, label: "맛있음" },
  bland: { aspect: "taste", polarity: -1, label: "별로", note: "맛 별로" },
  salty: { aspect: "taste", polarity: -1, label: "짰음", note: "짰음" },
  cheap: { aspect: "price", polarity: 1, label: "저렴함" },
  pricey: { aspect: "price", polarity: -1, label: "비쌈" },
  "big-portion": { aspect: "portion", polarity: 1, label: "양 많음" },
  "small-portion": { aspect: "portion", polarity: -1, label: "양 적음" },
  "no-wait": { aspect: "wait", polarity: 1, label: "바로 입장" },
  waiting: { aspect: "wait", polarity: -1, label: "웨이팅" },
  far: { aspect: "distance", polarity: -1, label: "멂" },
  cozy: { aspect: "ambience", polarity: 1, label: "분위기 좋음" },
  noisy: { aspect: "ambience", polarity: -1, label: "시끄러움" },
  dirty: { aspect: "hygiene", polarity: -1, label: "위생 별로" },
};

export function tagToAspect(tag: string): AspectFeedback | null {
  const t = TAGS[tag.trim()];
  if (!t) return null;
  const { label: _label, ...aspect } = t;
  return aspect;
}

export function aspectLabel(a: AspectFeedback): string {
  const tag = Object.values(TAGS).find(
    (t) => t.aspect === a.aspect && t.polarity === a.polarity && (!t.note || t.note === a.note),
  );
  return a.note ?? tag?.label ?? `${a.aspect}${a.polarity > 0 ? "+" : "-"}`;
}
