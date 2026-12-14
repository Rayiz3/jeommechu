/**
 * Step-by-step manual check of the Kakao Local API integration, through the real `jmc` CLI.
 *
 *   npx tsx scripts/kakao-check.ts [--home <폴더>] [--keep]
 *
 * 1. Kakao REST API key only (no Slack, LLM or other settings), stored with `jmc config set`
 * 2. Team location from an address (`jmc location set`, Kakao geocoding)
 * 3. Nearby restaurants (`jmc place import`, dry run first, then save)
 * 4. Table of name, genre, rating, address and estimated distance (`jmc place list`)
 *
 * Runs in a throwaway JMC_HOME (default: <temp>/jmc-kakao-check), so ~/.jmc is never touched.
 * The key goes to that folder's secrets.json (JMC_SECRET_STORE=file), not the OS keychain.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as p from "@clack/prompts";

const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "src/adapters/cli/main.ts");

const args = process.argv.slice(2);
const homeArg = args.indexOf("--home");
const HOME = resolve(
  homeArg >= 0 && args[homeArg + 1] ? args[homeArg + 1]! : join(tmpdir(), "jmc-kakao-check"),
);
const KEEP = args.includes("--keep");

// The child CLI sees only this test's settings: a key exported in the shell would win over the
// stored one (DESIGN.md 12.3) and hide whether `jmc config set` worked.
const childEnv: NodeJS.ProcessEnv = { ...process.env, JMC_HOME: HOME, JMC_SECRET_STORE: "file" };
for (const k of [
  "KAKAO_REST_API_KEY",
  "JMC_SERVER",
  "JMC_TOKEN",
  "SLACK_BOT_TOKEN",
  "SLACK_APP_TOKEN",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "JMC_LLM_PROVIDER",
]) {
  delete childEnv[k];
}

interface RunResult {
  ok: boolean;
  out: string;
  err: string;
}

/** Runs `jmc <args>` from the source tree. */
function jmc(cliArgs: string[], input?: string): RunResult {
  const r = spawnSync(process.execPath, ["--import", "tsx", CLI, ...cliArgs], {
    cwd: ROOT,
    env: childEnv,
    input,
    encoding: "utf8",
  });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
}

/** Async `jmc --json <args>`, for running many read-only calls in parallel. */
function jmcJsonAsync<T>(cliArgs: string[]): Promise<T> {
  return new Promise((res, rej) => {
    const c = spawn(process.execPath, ["--import", "tsx", CLI, "--json", ...cliArgs], {
      cwd: ROOT,
      env: childEnv,
    });
    let out = "";
    let err = "";
    c.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
    c.stderr.setEncoding("utf8").on("data", (d: string) => (err += d));
    c.on("error", rej);
    c.on("close", (code) =>
      code === 0 ? res(JSON.parse(out) as T) : rej(new Error(err.trim() || out.trim())),
    );
  });
}

async function mapLimit<T, R>(xs: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let i = 0;
  const worker = async () => {
    while (i < xs.length) {
      const k = i++;
      out[k] = await fn(xs[k]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, xs.length) }, worker));
  return out;
}

function jmcJson<T>(cliArgs: string[]): T {
  const r = jmc(["--json", ...cliArgs]);
  if (!r.ok) fail(`jmc ${cliArgs.join(" ")}`, r);
  return JSON.parse(r.out) as T;
}

function fail(what: string, r: RunResult): never {
  p.log.error(`${what} 실패\n${r.err || r.out}`);
  p.outro("테스트를 멈췄어요. 위 오류를 확인해 주세요.");
  process.exit(1);
}

function answer<T>(v: T): Exclude<T, symbol> {
  if (p.isCancel(v)) {
    p.cancel("취소했어요.");
    process.exit(0);
  }
  return v as Exclude<T, symbol>;
}

async function next(label: string): Promise<void> {
  const go = answer(await p.confirm({ message: `${label} 진행할까요?`, initialValue: true }));
  if (!go) {
    p.outro(`여기서 멈췄어요. 테스트 폴더: ${HOME}`);
    process.exit(0);
  }
}

// ── table output (Hangul and other wide characters take two columns) ─────────────────────────
const wide = (ch: string) => /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch);
const width = (s: string) => [...s].reduce((n, ch) => n + (wide(ch) ? 2 : 1), 0);
function padCell(s: string, w: number): string {
  let out = "";
  for (const ch of s) {
    if (width(out + ch) > w - (width(s) > w ? 1 : 0))
      return `${out}…${" ".repeat(Math.max(0, w - width(out) - 1))}`;
    out += ch;
  }
  return out + " ".repeat(w - width(out));
}
function table(head: string[], rows: string[][], max: number[]): string {
  const ws = head.map((h, i) =>
    Math.min(max[i]!, Math.max(width(h), ...rows.map((r) => width(r[i]!)))),
  );
  const line = (cells: string[]) => cells.map((c, i) => padCell(c, ws[i]!)).join("  ");
  return [line(head), ws.map((w) => "─".repeat(w)).join("  "), ...rows.map(line)].join("\n");
}

const meters = (m: number | null) =>
  m === null ? "-" : m < 1000 ? `${m}m` : `${(m / 1000).toFixed(1)}km`;

// ── steps ─────────────────────────────────────────────────────────────────────────────────
interface PlaceView {
  id: string;
  name: string;
  genreLabel: string;
  address: string | null;
  distanceM: number | null;
}
/** Part of `get_place` (src/services/detail.ts). */
interface PlaceDetail {
  teamRating: number | null;
  ratingCount: number;
}

async function main(): Promise<void> {
  p.intro("JMC 카카오 API 단계별 테스트");
  p.note(
    [
      `테스트 폴더: ${HOME}`,
      "이 폴더 안에서만 설정·DB를 만들어요. ~/.jmc는 건드리지 않아요.",
      "Slack, LLM 등 다른 설정은 쓰지 않아요.",
    ].join("\n"),
    "준비",
  );

  // 0. a minimal team, needed to store a location and places
  if (!existsSync(join(HOME, "config.json"))) {
    const r = jmc(["init", "--team", "카카오테스트", "--user", "테스터"]);
    if (!r.ok) fail("jmc init", r);
    p.log.success("테스트용 팀을 만들었어요 (팀 '카카오테스트', 관리자 '테스터').");
  } else p.log.info("기존 테스트 폴더를 그대로 써요.");

  // 1. Kakao key
  await next("1단계: 카카오 REST API 키 연결을");
  const key = answer(
    await p.password({
      message: "카카오 REST API 키 (Kakao Developers > 앱 설정 > 앱 키 > REST API 키)",
      mask: "•",
      validate: (v) => (v?.trim() ? undefined : "키를 입력해 주세요."),
    }),
  ).trim();
  const set = jmc(["config", "set", "kakao.api_key", "--stdin"], key);
  if (!set.ok) fail("jmc config set kakao.api_key", set);
  const shown = jmc(["config", "get", "kakao.api_key"]);
  p.log.success(`키를 저장했어요: ${shown.out}`);

  const s = p.spinner();
  s.start('키가 동작하는지 카카오에 검색 한 번 보내는 중 ("김밥")');
  const probe = jmc(["--json", "tool", "search_map", JSON.stringify({ query: "김밥" })]);
  if (!probe.ok) {
    s.error("카카오 API 호출 실패");
    p.log.warn(
      "401이면 키가 틀린 것, 403이면 앱의 [제품 설정 > 카카오맵] 사용 설정이 꺼져 있을 수 있어요.",
    );
    fail("카카오 API 연결 확인", probe);
  }
  const hits = (JSON.parse(probe.out) as unknown[]).length;
  s.stop(`카카오 API 연결 확인 (검색 결과 ${hits}건)`);

  // 2. location
  await next("2단계: 현재 주소 지정을");
  const address = answer(
    await p.text({
      message: "현재 주소 (도로명·지번·건물 이름 모두 가능)",
      placeholder: "서울 강남구 테헤란로 123",
      validate: (v) => (v?.trim() ? undefined : "주소를 입력해 주세요."),
    }),
  ).trim();
  const loc = jmc(["location", "set", address]);
  if (!loc.ok) fail("jmc location set", loc);
  p.log.success(loc.out);

  // 3. nearby restaurants
  await next("3단계: 주변 음식점 조회를");
  const radius = Number(
    answer(
      await p.text({
        message: "반경 (m, 100~2000)",
        placeholder: "500",
        defaultValue: "500",
        validate: (v) => {
          const n = Number(v || "500");
          return Number.isInteger(n) && n >= 100 && n <= 2000
            ? undefined
            : "100~2000 사이 정수로 입력해 주세요.";
        },
      }),
    ) || "500",
  );
  s.start(`반경 ${radius}m 음식점 조회 중 (넓으면 격자로 나눠 여러 번 호출해요)`);
  const dry = jmcJson<{ fetched: number; toAdd: number; skippedExisting: number }>([
    "place",
    "import",
    "--radius",
    String(radius),
    "--dry-run",
  ]);
  s.stop(
    `카카오에서 ${dry.fetched}곳을 찾았어요 (새로 추가 ${dry.toAdd}곳, 이미 있음 ${dry.skippedExisting}곳)`,
  );
  if (dry.toAdd > 0) {
    await next(`${dry.toAdd}곳을 테스트 DB에 저장하는 것을`);
    s.start("저장 중");
    // a confirmed tool prints the confirm result: { tool, summary, status, result: <import result> }
    const saved = jmcJson<{ result: { added: number } }>([
      "--yes",
      "place",
      "import",
      "--radius",
      String(radius),
    ]);
    s.stop(`${saved.result.added}곳을 저장했어요`);
  }

  // 4. table
  await next("4단계: 음식점별 정보 출력을");
  const list = jmcJson<{ total: number; places: PlaceView[] }>([
    "place",
    "list",
    "--sort",
    "distance",
    "--limit",
    "500",
  ]);
  // ratings come from team feedback (get_place); list_places does not carry them
  s.start(`${list.places.length}곳의 별점 확인 중`);
  const details = await mapLimit(list.places, 8, (v) =>
    jmcJsonAsync<PlaceDetail>(["place", "show", v.id]),
  );
  s.stop("별점 확인 완료");
  const rows = list.places.map((v, i) => {
    const d = details[i]!;
    const rating =
      d.ratingCount > 0 && d.teamRating !== null
        ? `★${d.teamRating.toFixed(1)} (${d.ratingCount})`
        : "-";
    return [String(i + 1), v.name, v.genreLabel, rating, v.address ?? "-", meters(v.distanceM)];
  });
  console.log(
    `\n${table(["#", "지점 이름", "장르", "별점", "주소", "거리(추정)"], rows, [4, 24, 8, 12, 40, 9])}\n`,
  );
  p.note(
    [
      `총 ${list.total}곳.`,
      "별점: 카카오 API는 별점을 주지 않아요. JMC 별점은 팀 피드백이 쌓여야 생기므로 처음엔 모두 '-'예요.",
      "거리(추정): 팀 위치에서 지점 좌표까지의 직선거리예요. 실제 걷는 거리는 더 길어요.",
    ].join("\n"),
    "참고",
  );

  if (KEEP) p.outro(`테스트 폴더를 남겨 뒀어요: ${HOME}`);
  else {
    const del = answer(
      await p.confirm({ message: "테스트 폴더(저장한 키 포함)를 지울까요?", initialValue: true }),
    );
    if (del) rmSync(HOME, { recursive: true, force: true });
    p.outro(del ? "테스트 폴더를 지웠어요." : `테스트 폴더를 남겨 뒀어요: ${HOME}`);
  }
}

await main();
