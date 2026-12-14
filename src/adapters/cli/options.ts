import { type Command, InvalidArgumentError, Option } from "commander";
import type { z } from "zod";

/**
 * Generates CLI options from a tool's zod input schema (DESIGN.md 9.1), so a
 * tool and its command share one definition. Flat fields only: strings,
 * numbers, booleans, enums and arrays of those. Nested objects are skipped.
 */

type Def = {
  type: string;
  innerType?: z.ZodType;
  element?: z.ZodType;
  entries?: Record<string, string>;
};

function def(s: z.ZodType): Def {
  return (s as any)._zod.def as Def;
}

function unwrap(s: z.ZodType): z.ZodType {
  let cur = s;
  for (
    let d = def(cur);
    ["optional", "default", "nullable", "prefault", "readonly"].includes(d.type);
    d = def(cur)
  ) {
    cur = d.innerType!;
  }
  return cur;
}

export function kebab(field: string): string {
  return field
    .replace(/_/g, "-")
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .toLowerCase();
}

function parseNumber(v: string): number {
  const n = Number(v);
  if (Number.isNaN(n)) throw new InvalidArgumentError("숫자가 아니에요.");
  return n;
}

/**
 * Korean help text for generated options. Schema descriptions are written in English for LLMs and
 * MCP clients; the CLI shows these instead. `tool.field` entries override `field` entries.
 */
const LABELS: Record<string, string> = {
  query: "검색어",
  include_removed: "제거한 지점도 포함",
  limit: "최대 개수",
  genre: "장르",
  max_distance: "최대 거리 (m)",
  price_min: "최저 가격 (원)",
  price_max: "최고 가격 (원)",
  sort: "정렬 기준",
  place_id: "지점 ID",
  scope: "범위",
  period: "기간",
  metrics: "볼 지표 (기본: 전부)",
  date: "날짜: today, yesterday, YYYY-MM-DD (기본: 오늘)",
  count: "후보 수",
  exclude_genres: "뺄 장르",
  include_genres: "이 장르만",
  seed: "난수 시드 (같은 값이면 같은 결과)",
  rating: "평점 1~5",
  aspects: "측면 평가",
  note: "메모",
  name: "이름",
  distance_m: "걸어서 거리 (m)",
  address: "주소",
  lat: "위도",
  lng: "경도",
  hours: "영업시간 (참고용 메모)",
  map: "지도 검색 결과",
  allow_duplicate: "비슷한 이름이 있어도 추가",
  radius: "반경 (m)",
  dry_run: "저장하지 않고 미리 보기",
  reason: "사유",
  days: "기간 (일)",
  patch: "바꿀 값",
  include_inactive: "팀에서 빠진 멤버도 포함",
  role: "역할",
  slack_user_id: "Slack 사용자 ID (예: U012ABCDEF)",
  member: "멤버 이름 또는 ID",
  token: "확인 토큰",
  event_id: "되돌릴 이벤트 ID",
  "get_stats.place_id": "지점 ID (--scope place일 때 필요)",
  "ban_place.scope": "범위 (team: 팀 전체, me: 나만)",
  "update_place.distance_m": "걸어서 거리 (m)",
  "skip_today.member": "오늘 같이 안 먹는 팀원 (없으면 나)",
  "report_visit.member": "따로 먹은 사람 (팀원 이름, 나는 me). 없으면 팀 방문",
  "add_place.distance_m": "걸어서 거리 (m, 좌표를 모를 때)",
};

export function labelOf(tool: string | undefined, field: string, fallback: string): string {
  return (tool && LABELS[`${tool}.${field}`]) ?? LABELS[field] ?? fallback;
}

export interface FieldOption {
  field: string;
  attr: string;
}

export function shapeOf(schema: z.ZodType): Record<string, z.ZodType> {
  const d = (schema as any)._zod.def;
  return d.type === "object" ? d.shape : {};
}

export function addSchemaOptions(
  cmd: Command,
  schema: z.ZodType,
  omit: readonly string[] = [],
  tool?: string,
): FieldOption[] {
  const out: FieldOption[] = [];
  for (const [field, raw] of Object.entries(shapeOf(schema))) {
    if (omit.includes(field)) continue;
    const base = unwrap(raw);
    const d = def(base);
    const flag = `--${kebab(field)}`;
    const desc = labelOf(tool, field, (raw as any).description ?? (base as any).description ?? "");
    let opt: Option;
    if (d.type === "string") opt = new Option(`${flag} <value>`, desc);
    else if (d.type === "number") opt = new Option(`${flag} <n>`, desc).argParser(parseNumber);
    else if (d.type === "boolean") opt = new Option(flag, desc);
    else if (d.type === "enum")
      opt = new Option(`${flag} <value>`, desc).choices(Object.values(d.entries!));
    else if (d.type === "array") {
      const el = def(unwrap(d.element!));
      if (el.type !== "string" && el.type !== "enum") continue;
      opt = new Option(`${flag} <list>`, `${desc} (쉼표로 구분)`).argParser((v: string) =>
        v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      );
    } else continue;
    cmd.addOption(opt);
    out.push({ field, attr: opt.attributeName() });
  }
  return out;
}

export function collectSchemaOptions(
  fields: FieldOption[],
  opts: Record<string, unknown>,
): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  for (const { field, attr } of fields) if (opts[attr] !== undefined) input[field] = opts[attr];
  return input;
}
