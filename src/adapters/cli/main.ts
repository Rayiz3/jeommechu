#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { Command, Option } from "commander";
import { desc, eq } from "drizzle-orm";
import { type Config, configPath, jmcHome, loadConfig, saveConfig } from "../../config";
import { TAGS, tagToAspect } from "../../domain/aspects";
import { keyValueToPatch, parseSettingValue } from "../../domain/settings";
import { KakaoMapProvider } from "../../providers/map/kakao";
import {
  actorOf,
  createTeam,
  findMember,
  findTeam,
  listTeams,
  setTeamLocation,
} from "../../services/admin";
import { insertMember, teamMembers } from "../../services/members";
import { type DB, openDb } from "../../store/db";
import { events, places, type Team } from "../../store/schema";
import { createRegistry, type ToolContext, ToolError } from "../../tools";
import { formatResult, table } from "./format";
import { addSchemaOptions, collectSchemaOptions } from "./options";

const registry = createRegistry();

class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
  }
}

interface Runtime {
  db: DB;
  config: Config;
  team: Team;
  ctx: ToolContext;
  json: boolean;
  yes: boolean;
}

function globals(cmd: Command): {
  team?: string;
  as?: string;
  json?: boolean;
  yes?: boolean;
  config?: string;
} {
  return cmd.optsWithGlobals();
}

function runtime(cmd: Command): Runtime {
  const g = globals(cmd);
  const config = loadConfig(configPath(g.config));
  if (!config)
    throw new CliError("설정이 없어요. 먼저 `jmc init --team <팀> --user <이름>`을 실행하세요.");
  const db = openDb(config.dbPath);
  const team = findTeam(db, g.team ?? config.team);
  if (!team) throw new CliError(`팀을 찾을 수 없어요: ${g.team ?? config.team}`);
  const member = findMember(db, team.id, g.as ?? config.user);
  if (!member) throw new CliError(`'${team.name}' 팀에 멤버가 없어요: ${g.as ?? config.user}`);
  return {
    db,
    config,
    team,
    json: Boolean(g.json),
    yes: Boolean(g.yes),
    ctx: {
      db,
      actor: actorOf(member),
      now: new Date(),
      source: "cli",
      map: KakaoMapProvider.fromEnv(),
    },
  };
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

const interactive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);

function print(rt: Pick<Runtime, "json">, tool: string, result: unknown): void {
  console.log(rt.json ? JSON.stringify(result, null, 2) : formatResult(tool, result));
}

/** Invokes a tool, handling two-step confirmation with a prompt or --yes. */
async function execute(rt: Runtime, tool: string, input: Record<string, unknown>): Promise<void> {
  const res = await registry.invoke(tool, input, rt.ctx);
  if (res.status === "ok") return print(rt, tool, res.result);
  console.log(`⚠️  ${res.summary}`);
  if (!rt.yes) {
    if (!interactive())
      throw new CliError("확인이 필요해요. 계속하려면 --yes 옵션을 붙여 다시 실행하세요.", 2);
    if (!/^y(es)?$/i.test(await ask("계속할까요? [y/N] "))) {
      console.log("취소했어요.");
      return;
    }
  }
  const done = await registry.invoke("confirm", { token: res.token }, rt.ctx);
  if (done.status === "ok") print(rt, "confirm", done.result);
}

async function choose<T>(items: T[], label: (t: T) => string, ambiguous: string): Promise<T> {
  if (items.length === 1) return items[0]!;
  const list = items.map((t, i) => `  ${i + 1}) ${label(t)}`).join("\n");
  if (!interactive()) throw new CliError(`${ambiguous} 더 정확히 입력해 주세요:\n${list}`);
  console.log(list);
  const n = Number(await ask("번호를 고르세요: "));
  const picked = items[n - 1];
  if (!picked) throw new CliError("취소했어요.");
  return picked;
}

/** Turns a place name or ID typed by the user into a place ID. */
async function resolvePlace(rt: Runtime, query: string, includeRemoved = false): Promise<string> {
  const res = await registry.invoke(
    "search_places",
    { query, include_removed: includeRemoved, limit: 8 },
    rt.ctx,
  );
  const hits = (res.status === "ok" ? res.result : []) as {
    id: string;
    name: string;
    genreLabel: string;
    match: number;
  }[];
  if (hits.length === 0) throw new CliError(`'${query}'에 해당하는 지점이 없어요.`);
  if (hits[0]!.match >= 100) return hits[0]!.id;
  const hit = await choose(
    hits,
    (h) => `${h.name} (${h.genreLabel}) ${h.id}`,
    `'${query}'와(과) 맞는 지점이 여러 곳이에요.`,
  );
  return hit.id;
}

interface ToolCommandConfig {
  description: string;
  omit?: string[];
  isDefault?: boolean;
  extend?: (cmd: Command) => void;
  build?: (
    rt: Runtime,
    args: string[],
    opts: Record<string, any>,
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
}

/** A command backed by a tool; its options are generated from the tool's input schema. */
function toolCommand(
  parent: Command,
  nameAndArgs: string,
  tool: string,
  cfg: ToolCommandConfig,
): Command {
  const cmd = parent
    .command(nameAndArgs, cfg.isDefault ? { isDefault: true } : {})
    .description(cfg.description);
  const fields = addSchemaOptions(cmd, registry.get(tool).input, cfg.omit);
  cfg.extend?.(cmd);
  cmd.action(async (...actionArgs: unknown[]) => {
    const command = actionArgs.at(-1) as Command;
    const args = actionArgs.slice(0, -2) as string[];
    const opts = command.opts();
    const rt = runtime(command);
    const input = { ...collectSchemaOptions(fields, opts), ...(await cfg.build?.(rt, args, opts)) };
    await execute(rt, tool, input);
  });
  return cmd;
}

const placeArg = async (rt: Runtime, args: string[]) => ({
  place_id: await resolvePlace(rt, args[0]!),
});

const program = new Command("jmc")
  .description("JMC: 점심(저녁) 메뉴 추천")
  .version("0.1.0")
  .option("--team <name>", "대상 팀 (기본: 설정의 팀)")
  .option("--as <member>", "다른 멤버로 실행 (로컬 테스트용)")
  .option("--json", "JSON으로 출력")
  .option("-y, --yes", "확인 단계를 건너뛰기")
  .option("--config <path>", "설정 파일 경로")
  .showHelpAfterError();

// ── setup (CLI only) ──────────────────────────────────────────────────────────
program
  .command("init")
  .description("DB, 팀, 첫 멤버(관리자)를 만들고 설정을 저장")
  .requiredOption("--user <name>", "내 이름 (팀 이름은 --team으로)")
  .option("--db <path>", "DB 파일 경로")
  .option("--timezone <tz>", "팀 시간대", "Asia/Seoul")
  .action((opts: { user: string; db?: string; timezone: string }, command: Command) => {
    const g = globals(command);
    if (!g.team)
      throw new CliError("--team <팀 이름>이 필요해요. 예: jmc init --team 우리팀 --user 홍길동");
    const existing = loadConfig(configPath(g.config));
    const dbPath = opts.db ?? existing?.dbPath ?? `${jmcHome()}/jmc.db`;
    const db = openDb(dbPath);
    let team = findTeam(db, g.team);
    const createdTeam = !team;
    team ??= createTeam(db, g.team, { timezone: opts.timezone });
    let member = findMember(db, team.id, opts.user);
    if (!member)
      member = insertMember(db, team.id, {
        name: opts.user,
        role: createdTeam ? "admin" : "member",
      });
    saveConfig({ dbPath, team: team.name, user: member.name }, configPath(g.config));
    console.log(`✅ 준비됐어요: 팀 '${team.name}', 멤버 '${member.name}' (${member.role})`);
    console.log(`   DB: ${dbPath}`);
    console.log(`   설정: ${configPath(g.config)}`);
    if (team.lat === null)
      console.log(
        '다음: `jmc location set "주소"` 또는 `jmc location set --lat <위도> --lng <경도>`',
      );
  });

program
  .command("doctor")
  .description("설정, DB, 외부 연동 상태 점검")
  .action((_opts: unknown, command: Command) => {
    const g = globals(command);
    const ok = (b: boolean) => (b ? "✅" : "⚠️ ");
    console.log(`Node ${process.version}`);
    const config = loadConfig(configPath(g.config));
    console.log(`${ok(Boolean(config))} 설정: ${configPath(g.config)}`);
    if (config) {
      const rt = runtime(command);
      const count = rt.db
        .select({ id: places.id })
        .from(places)
        .where(eq(places.teamId, rt.team.id))
        .all().length;
      console.log(`✅ DB: ${config.dbPath}`);
      console.log(
        `✅ 팀 '${rt.team.name}' · 멤버 '${rt.ctx.actor.name}' (${rt.ctx.actor.role}) · 멤버 ${teamMembers(rt.db, rt.team.id).length}명`,
      );
      console.log(
        `${ok(rt.team.lat !== null)} 위치: ${rt.team.lat !== null ? `${rt.team.address ?? ""} (${rt.team.lat}, ${rt.team.lng})` : "미설정"}`,
      );
      console.log(`${ok(count > 0)} 지점: ${count}곳`);
    }
    console.log(
      `${ok(Boolean(process.env.KAKAO_REST_API_KEY))} 카카오 지도 API 키 (KAKAO_REST_API_KEY)`,
    );
    const llm = process.env.ANTHROPIC_API_KEY
      ? "Anthropic"
      : process.env.OPENAI_API_KEY
        ? "OpenAI"
        : null;
    console.log(`${ok(Boolean(llm))} LLM: ${llm ?? "감지 안 됨 (Slack 자연어 파싱에만 필요)"}`);
  });

const location = program.command("location").description("팀 위치");
location
  .command("set [address]")
  .description("주소(카카오 API 필요) 또는 좌표로 팀 위치 설정")
  .option("--lat <n>", "위도", Number)
  .option("--lng <n>", "경도", Number)
  .action(
    async (address: string | undefined, opts: { lat?: number; lng?: number }, command: Command) => {
      const rt = runtime(command);
      if (rt.ctx.actor.role !== "admin") throw new CliError("팀 위치는 관리자만 바꿀 수 있어요.");
      let loc: { lat: number; lng: number; address: string | null };
      if (opts.lat !== undefined && opts.lng !== undefined)
        loc = { lat: opts.lat, lng: opts.lng, address: address ?? null };
      else if (address) {
        if (!rt.ctx.map)
          throw new CliError(
            "주소 검색에는 KAKAO_REST_API_KEY가 필요해요. --lat/--lng로 직접 입력할 수도 있어요.",
          );
        const found = await rt.ctx.map.geocode(address);
        if (!found) throw new CliError(`주소를 찾지 못했어요: ${address}`);
        loc = found;
      } else throw new CliError("주소 또는 --lat/--lng를 입력하세요.");
      setTeamLocation(rt.db, rt.team.id, loc);
      console.log(`📍 팀 위치: ${loc.address ?? ""} (${loc.lat}, ${loc.lng})`);
    },
  );
location
  .command("show")
  .description("팀 위치 보기")
  .action((_o: unknown, command: Command) => {
    const { team } = runtime(command);
    console.log(
      team.lat === null
        ? "위치가 설정되지 않았어요."
        : `📍 ${team.address ?? ""} (${team.lat}, ${team.lng})`,
    );
  });

const team = program.command("team").description("팀 (이 PC의 DB 기준)");
team
  .command("list")
  .description("팀 목록")
  .action((_o: unknown, command: Command) => {
    const g = globals(command);
    const cfg = loadConfig(configPath(g.config));
    if (!cfg)
      throw new CliError(
        "아직 설정이 없어요. 먼저 `jmc init --team <팀> --user <이름>`을 실행하세요.",
      );
    const db = openDb(cfg.dbPath);
    console.log(
      table(
        listTeams(db).map((t) => [
          t.name === cfg.team ? `${t.name} *` : t.name,
          String(teamMembers(db, t.id).length),
          t.slackChannel ?? "-",
          t.address ?? (t.lat === null ? "-" : `${t.lat}, ${t.lng}`),
        ]),
        ["팀", "멤버", "Slack 채널", "위치"],
      ),
    );
  });
team
  .command("create <name>")
  .description("팀을 만들고 첫 관리자를 등록 (기본 팀은 바꾸지 않음)")
  .requiredOption("--admin <name>", "첫 관리자 이름")
  .option("--timezone <tz>", "팀 시간대", "Asia/Seoul")
  .action((name: string, opts: { admin: string; timezone: string }, command: Command) => {
    const g = globals(command);
    const cfg = loadConfig(configPath(g.config));
    if (!cfg)
      throw new CliError(
        "아직 설정이 없어요. 먼저 `jmc init --team <팀> --user <이름>`을 실행하세요.",
      );
    const db = openDb(cfg.dbPath);
    if (findTeam(db, name)) throw new CliError(`이미 있는 팀이에요: ${name}`);
    const created = db.transaction(() => {
      const t = createTeam(db, name, { timezone: opts.timezone });
      insertMember(db, t.id, { name: opts.admin, role: "admin" });
      return t;
    });
    console.log(`✅ 팀 '${created.name}'을(를) 만들었어요. 관리자: ${opts.admin}`);
    console.log(`   이 팀으로 실행: jmc --team ${created.name} --as ${opts.admin} <명령>`);
  });

const member = program.command("member").description("팀 멤버");
member
  .command("list")
  .description("멤버 목록")
  .option("--all", "팀에서 빠진 멤버도 표시")
  .action(async (opts: { all?: boolean }, command: Command) => {
    await execute(runtime(command), "list_members", { include_inactive: opts.all ?? false });
  });
member
  .command("add <name>")
  .description("멤버 추가 (관리자). 같은 이름의 빠진 멤버는 다시 활성화")
  .addOption(new Option("--role <role>", "역할").choices(["admin", "member"]).default("member"))
  .option("--slack <userId>", "Slack user ID (예: U012ABCDEF). 같은 이름의 멤버가 있으면 연결")
  .action(async (name: string, opts: { role: string; slack?: string }, command: Command) => {
    await execute(runtime(command), "add_member", {
      name,
      role: opts.role,
      ...(opts.slack ? { slack_user_id: opts.slack } : {}),
    });
  });
member
  .command("role <name> <role>")
  .description("역할 변경 (관리자, admin|member)")
  .action(async (name: string, role: string, _o: unknown, command: Command) => {
    await execute(runtime(command), "set_member_role", { member: name, role });
  });
member
  .command("remove <name>")
  .description("멤버 빼기 (관리자). 기록이 있으면 비활성으로 남김")
  .action(async (name: string, _o: unknown, command: Command) => {
    await execute(runtime(command), "remove_member", { member: name });
  });

// ── places ────────────────────────────────────────────────────────────────────
const place = program.command("place").description("지점 관리");
toolCommand(place, "search <query>", "search_places", {
  description: "풀에서 지점 검색 (오타, 초성 가능)",
  omit: ["query"],
  build: (_rt, args) => ({ query: args[0] }),
});
toolCommand(place, "list", "list_places", { description: "지점 목록" });
toolCommand(place, "show <place>", "get_place", {
  description: "지점 상세",
  omit: ["place_id"],
  build: async (rt, args) => ({ place_id: await resolvePlace(rt, args[0]!, true) }),
});
toolCommand(place, "add", "add_place", {
  description: "지점 추가 (직접 입력 또는 --from-map)",
  extend: (c) => c.option("--from-map <query>", "카카오 지도에서 검색해 추가"),
  build: async (rt, _args, opts) => {
    if (!opts.fromMap) return {};
    const res = await registry.invoke("search_map", { query: opts.fromMap }, rt.ctx);
    const results = (res.status === "ok" ? res.result : []) as any[];
    if (results.length === 0) throw new CliError(`지도에서 찾지 못했어요: ${opts.fromMap}`);
    const picked = await choose(
      results,
      (r) => `${r.name} · ${r.category} · ${r.address ?? ""}`,
      "지도 검색 결과가 여러 곳이에요.",
    );
    const { distanceM: _d, ...map } = picked;
    return { map };
  },
});
toolCommand(place, "import", "import_places", {
  description: "팀 위치 주변 음식점을 지도에서 일괄 가져오기",
});
toolCommand(place, "edit <place>", "update_place", {
  description: "지점 속성 수정",
  omit: ["place_id"],
  extend: (c) => c.option("--clear <fields>", "비울 항목 (예: price-min,hours)"),
  build: async (rt, args, opts) => {
    const cleared = Object.fromEntries(
      String(opts.clear ?? "")
        .split(",")
        .map((s) => s.trim().replace(/-/g, "_"))
        .filter(Boolean)
        .map((f) => [f, null]),
    );
    return { ...cleared, ...(await placeArg(rt, args)) };
  },
});
toolCommand(place, "remove <place>", "remove_place", {
  description: "풀에서 제거 (기록 유지, 확인 필요)",
  omit: ["place_id"],
  build: placeArg,
});
toolCommand(place, "restore <place>", "restore_place", {
  description: "제거한 지점 복원",
  omit: ["place_id"],
  build: async (rt, args) => ({ place_id: await resolvePlace(rt, args[0]!, true) }),
});

// ── bans ──────────────────────────────────────────────────────────────────────
const ban = program.command("ban").description("기간 한정 숨김");
toolCommand(ban, "add <place>", "ban_place", {
  description: "지점 밴",
  omit: ["place_id"],
  build: placeArg,
});
toolCommand(ban, "list", "list_bans", { description: "밴 목록" });
toolCommand(ban, "remove <place>", "unban_place", {
  description: "밴 해제",
  omit: ["place_id"],
  build: placeArg,
});

// ── recommendation and today ──────────────────────────────────────────────────
toolCommand(program, "rec", "recommend", { description: "즉석 추천 (오늘 카드는 바꾸지 않음)" });
const today = program.command("today").description("오늘의 점심");
toolCommand(today, "show", "get_today", { description: "오늘 상태 보기", isDefault: true });
toolCommand(today, "open", "open_today", { description: "오늘의 추천 카드 만들기" });
toolCommand(today, "reroll", "reroll_today", { description: "오늘 후보 다시 뽑기" });
toolCommand(program, "pick <place>", "confirm_choice", {
  description: "오늘 갈 곳 확정 (다시 실행하면 변경)",
  omit: ["place_id"],
  build: placeArg,
});
toolCommand(program, "skip", "skip_today", { description: "오늘 팀 점심 패스" });
toolCommand(program, "explain <place>", "explain_recommendation", {
  description: "추천 확률과 점수 요소",
  omit: ["place_id"],
  build: placeArg,
});

// ── visits and feedback ───────────────────────────────────────────────────────
toolCommand(program, "visit <place>", "report_visit", {
  description: "어디 갔는지 기록·정정",
  omit: ["place_id"],
  build: placeArg,
});
const fb = program.command("feedback").description("피드백");
toolCommand(fb, "add <place>", "submit_feedback", {
  description: "피드백 남기기 (jmc feedback <지점> 으로도 가능)",
  isDefault: true,
  omit: ["place_id", "aspects"],
  extend: (c) => c.option("--tag <tags>", `태그: ${Object.keys(TAGS).join(", ")}`),
  build: async (rt, args, opts) => {
    const aspects = String(opts.tag ?? "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean)
      .map((t) => {
        const a = tagToAspect(t);
        if (!a)
          throw new CliError(`알 수 없는 태그: ${t}\n사용 가능: ${Object.keys(TAGS).join(", ")}`);
        return a;
      });
    return { ...(aspects.length ? { aspects } : {}), ...(await placeArg(rt, args)) };
  },
});
toolCommand(fb, "list", "get_team_feedback", { description: "팀 피드백 요약" });
toolCommand(program, "history", "get_history", { description: "방문·피드백 기록" });
toolCommand(program, "stats", "get_stats", {
  description: "통계",
  omit: ["place_id"],
  extend: (c) => c.option("--place <place>", "scope=place 대상 지점"),
  build: async (rt, _args, opts) =>
    opts.place ? { scope: "place", place_id: await resolvePlace(rt, opts.place, true) } : {},
});

// ── settings ──────────────────────────────────────────────────────────────────
const settings = program.command("settings").description("설정");
toolCommand(settings, "show", "get_settings", { description: "설정 보기" });
toolCommand(settings, "set <key> <value>", "update_settings", {
  description: "설정 바꾸기 (예: settings set lunch_time 12:00 --scope team)",
  omit: ["patch"],
  build: (_rt, args) => ({
    patch: keyValueToPatch(args[0]!, parseSettingValue(args[0]!, args[1]!)),
  }),
});

// ── history of changes ────────────────────────────────────────────────────────
toolCommand(program, "undo [eventId]", "undo", {
  description: "내 직전 변경(또는 지정한 이벤트) 되돌리기",
  omit: ["event_id"],
  build: (_rt, args) => (args[0] ? { event_id: Number(args[0]) } : {}),
});
program
  .command("log")
  .description("변경 이벤트 로그")
  .option("--limit <n>", "개수", Number, 20)
  .action((opts: { limit: number }, command: Command) => {
    const rt = runtime(command);
    const names = new Map(
      teamMembers(rt.db, rt.team.id, { includeInactive: true }).map((m) => [m.id, m.name]),
    );
    const rows = rt.db
      .select()
      .from(events)
      .where(eq(events.teamId, rt.team.id))
      .orderBy(desc(events.id))
      .limit(opts.limit)
      .all();
    if (rt.json) return console.log(JSON.stringify(rows, null, 2));
    console.log(
      table(
        rows.map((e) => [
          `#${e.id}`,
          e.createdAt.toLocaleString("ko-KR"),
          names.get(e.actorId) ?? e.actorId,
          e.tool,
          e.source,
          e.undoneAt ? "되돌림" : e.undo ? "" : "-",
        ]),
        ["ID", "시각", "멤버", "도구", "출처", "상태"],
      ),
    );
  });

// ── tools (debugging, MCP parity) ─────────────────────────────────────────────
program
  .command("tools")
  .description("등록된 도구 목록 (--json이면 입력 스키마 포함)")
  .action((_o: unknown, command: Command) => {
    if (globals(command).json) return console.log(JSON.stringify(registry.schemas(), null, 2));
    console.log(
      table(
        registry.list().map((t) => [t.name, t.effect, t.description.split(". ")[0]!]),
        ["도구", "효과", "설명"],
      ),
    );
  });
program
  .command("tool <name> [input]")
  .description("도구를 JSON 입력으로 직접 호출")
  .action(async (name: string, input: string | undefined, _o: unknown, command: Command) => {
    const rt = runtime(command);
    let parsed: Record<string, unknown> = {};
    if (input) {
      try {
        parsed = JSON.parse(input);
      } catch {
        throw new CliError("입력은 JSON이어야 해요.");
      }
    }
    await execute(rt, name, parsed);
  });

async function main() {
  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    if (err instanceof ToolError) {
      console.error(`오류: ${err.message}`);
      process.exitCode = 1;
    } else if (err instanceof CliError) {
      console.error(err.message);
      process.exitCode = err.exitCode;
    } else {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    }
  }
}

await main();
