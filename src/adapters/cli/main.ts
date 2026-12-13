#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { Command, Option } from "commander";
import { desc, eq } from "drizzle-orm";
import { type Config, configPath, jmcHome, loadConfig, saveConfig } from "../../config";
import { TAGS, tagToAspect } from "../../domain/aspects";
import { keyValueToPatch, parseSettingValue } from "../../domain/settings";
import { KEYS, keyDef, mask, Settings } from "../../keys";
import { buildLlmContext, createLlm, detectLlm, parseWithLlm, toolsFor } from "../../llm";
import { KakaoMapProvider } from "../../providers/map/kakao";
import { startScheduler } from "../../scheduler";
import {
  actorOf,
  createTeam,
  findMember,
  findTeam,
  listTeams,
  setTeamLocation,
} from "../../services/admin";
import { insertMember, teamMembers } from "../../services/members";
import { issueToken, listTokens, revokeToken } from "../../services/tokens";
import { type DB, openDb } from "../../store/db";
import { events, places, type Team } from "../../store/schema";
import { createRegistry, type ToolContext, ToolError } from "../../tools";
import { formatResult, table } from "../format";
import { serveStdio, serveStdioProxy, startMcpHttp } from "../mcp/server";
import { startSlack } from "../slack/app";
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

function settingsOf(g: { config?: string }): Settings {
  return new Settings(configPath(g.config));
}

/** Stored keys < environment < CLI overrides, all under env-variable names. */
function envOf(
  g: { config?: string },
  overrides: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  return settingsOf(g).effectiveEnv(overrides);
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
      map: KakaoMapProvider.fromEnv(envOf(g)),
    },
  };
}

/** Reads a line without echoing it (for secrets). */
async function askSecret(question: string): Promise<string> {
  process.stdout.write(question);
  const stdin = process.stdin;
  stdin.setRawMode?.(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode?.(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          return resolve(value);
        }
        if (ch === "\u0003") {
          stdin.setRawMode?.(false);
          stdin.off("data", onData);
          return reject(new CliError("취소했어요."));
        }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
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
    saveConfig({ ...existing, dbPath, team: team.name, user: member.name }, configPath(g.config));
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
  .action(async (_opts: unknown, command: Command) => {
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
    const st = settingsOf(g);
    const env = st.effectiveEnv();
    const src = (key: string) => {
      const v = st.get(key);
      return v
        ? ` (${v.source === "env" ? "환경변수" : v.source === "keychain" ? "키체인" : v.source === "file" ? "secrets.json" : "설정"})`
        : "";
    };
    console.log(`${ok(Boolean(env.KAKAO_REST_API_KEY))} 카카오 지도 API 키${src("kakao.api_key")}`);
    const slack = Boolean(env.SLACK_BOT_TOKEN && env.SLACK_APP_TOKEN);
    console.log(
      `${ok(slack)} Slack 봇 토큰${slack ? src("slack.bot_token") : " · `jmc serve`에 필요 (`jmc config set slack.bot_token`)"}`,
    );
    const llm = await detectLlm(env);
    console.log(
      `${ok(Boolean(llm))} LLM: ${llm ? `${llm.provider} · ${llm.model}${llm.twoStage ? " · 2단계 파싱" : ""} (${llm.via})` : "감지 안 됨. Slack은 버튼과 짧은 답장만 이해해요"}`,
    );
    console.log(
      `   비밀 값 저장소: ${st.secretStoreKind === "keychain" ? "OS 키체인" : "secrets.json"}`,
    );
  });

program
  .command("serve")
  .description("Slack 봇(Socket Mode), 원격 MCP(HTTP), 점심·피드백 스케줄러 실행")
  .option("--no-slack", "Slack 봇을 띄우지 않음")
  .option("--no-scheduler", "스케줄러 없이 실행")
  .option("--mcp-http", "원격 MCP(Streamable HTTP) 엔드포인트 /mcp 열기")
  .option("--port <n>", "MCP HTTP 포트", Number, 8787)
  .option("--host <addr>", "MCP HTTP 주소 (외부에 열려면 0.0.0.0)", "127.0.0.1")
  .option("--llm-provider <name>", "LLM 공급자 (anthropic|openai|ollama|none)")
  .option("--llm-model <name>", "LLM 모델")
  .option("--two-stage <mode>", "2단계 파싱 (auto|on|off)")
  .action(
    async (
      opts: {
        slack: boolean;
        scheduler: boolean;
        mcpHttp?: boolean;
        port: number;
        host: string;
        llmProvider?: string;
        llmModel?: string;
        twoStage?: string;
      },
      command: Command,
    ) => {
      const g = globals(command);
      const config = loadConfig(configPath(g.config));
      if (!config)
        throw new CliError(
          "설정이 없어요. 먼저 `jmc init --team <팀> --user <이름>`을 실행하세요.",
        );
      const env = envOf(g, {
        JMC_LLM_PROVIDER: opts.llmProvider,
        JMC_LLM_MODEL: opts.llmModel,
        JMC_LLM_TWO_STAGE: opts.twoStage,
      });
      const botToken = env.SLACK_BOT_TOKEN;
      const appToken = env.SLACK_APP_TOKEN;
      const wantSlack = opts.slack && Boolean(botToken && appToken);
      if (!wantSlack && !opts.mcpHttp)
        throw new CliError(
          opts.slack
            ? "Slack 토큰이 없어요. `jmc config set slack.bot_token`, `jmc config set slack.app_token`으로 저장하거나 SLACK_BOT_TOKEN, SLACK_APP_TOKEN 환경변수를 두세요. MCP만 열려면 --mcp-http를 붙이세요."
            : "실행할 것이 없어요. --mcp-http를 붙이거나 Slack을 켜 주세요.",
        );
      const db = openDb(config.dbPath);
      const map = KakaoMapProvider.fromEnv(env);
      const log = (msg: string) => console.log(`${new Date().toLocaleTimeString("ko-KR")} ${msg}`);
      const stops: (() => unknown)[] = [];

      if (wantSlack) {
        const llmConfig = await detectLlm(env);
        const llm = llmConfig ? createLlm(llmConfig, env) : null;
        let started: Awaited<ReturnType<typeof startSlack>>;
        try {
          started = await startSlack({
            db,
            registry,
            llm,
            map,
            botToken: botToken!,
            appToken: appToken!,
            log,
          });
        } catch (e) {
          const code = (e as any)?.data?.error ?? (e as Error).message;
          throw new CliError(
            `Slack에 연결하지 못했어요 (${code}). 봇 토큰, 앱 토큰과 앱의 Socket Mode 설정을 확인하세요.`,
          );
        }
        stops.push(() => started.app.stop());
        log(`✅ Slack 연결됨 (Socket Mode) · DB ${config.dbPath}`);
        log(
          llm
            ? `🧠 LLM: ${llm.provider} · ${llm.model}${llm.twoStage ? " · 2단계 파싱" : ""}`
            : "🧠 LLM 없음: 버튼과 짧은 답장만 처리해요",
        );
        if (opts.scheduler) {
          const cron = startScheduler(db, started.svc, log);
          stops.push(() => cron.stop());
          log("⏰ 스케줄러 시작 (1분 간격으로 팀별 점심·피드백 시각 확인)");
        }
      }
      if (opts.mcpHttp) {
        const http = await startMcpHttp({
          db,
          registry,
          map,
          port: opts.port,
          host: opts.host,
          log,
        });
        stops.push(() => new Promise((r) => http.close(r)));
        log(`🔌 원격 MCP: http://${opts.host}:${opts.port}/mcp (Authorization: Bearer <토큰>)`);
        if (opts.host !== "127.0.0.1" && opts.host !== "localhost")
          log("⚠️  외부에 열 때는 HTTPS 프록시(Cloudflare Tunnel 등) 뒤에 두세요.");
      }
      const stop = async () => {
        log("종료하는 중…");
        for (const s of stops) await s();
        process.exit(0);
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
    },
  );

// ── MCP, tokens, LLM, settings ───────────────────────────────────────────────

program
  .command("mcp")
  .description("MCP 서버 (stdio). Claude Desktop, Claude Code, Codex 설정에 넣어 씀")
  .option("--server <url>", "원격 JMC의 MCP 주소 (예: https://jmc.example.com/mcp)")
  .option("--token <token>", "원격 모드 개인 토큰 (JMC_TOKEN 환경변수로도 가능)")
  .action(async (opts: { server?: string; token?: string }, command: Command) => {
    if (opts.server) {
      const token = opts.token ?? process.env.JMC_TOKEN;
      if (!token)
        throw new CliError(
          "원격 모드에는 --token 또는 JMC_TOKEN이 필요해요. `jmc token issue`로 발급하세요.",
        );
      await serveStdioProxy(opts.server, token);
      return;
    }
    const rt = runtime(command);
    await serveStdio(registry, () => ({ ...rt.ctx, source: "mcp", now: new Date() }));
  });

const token = program.command("token").description("MCP용 개인 토큰");
token
  .command("issue")
  .description("토큰 발급 (한 번만 표시)")
  .option("--user <name>", "다른 멤버에게 발급 (관리자)")
  .option("--days <n>", "유효 기간(일). 0이면 무기한", Number, 90)
  .option("--label <text>", "메모 (예: 노트북 Claude)")
  .action((opts: { user?: string; days: number; label?: string }, command: Command) => {
    const rt = runtime(command);
    let member = findMember(rt.db, rt.team.id, rt.ctx.actor.name)!;
    if (opts.user && opts.user !== member.name) {
      if (rt.ctx.actor.role !== "admin")
        throw new CliError("다른 멤버의 토큰은 관리자만 발급할 수 있어요.");
      const target = findMember(rt.db, rt.team.id, opts.user);
      if (!target) throw new CliError(`멤버가 없어요: ${opts.user}`);
      member = target;
    }
    const { token: t, row } = issueToken(rt.db, member, {
      label: opts.label,
      days: opts.days || null,
    });
    if (rt.json)
      return console.log(JSON.stringify({ token: t, id: row.id, expiresAt: row.expiresAt }));
    console.log(`🔑 ${member.name}의 토큰을 발급했어요. 지금 한 번만 보여요:\n\n  ${t}\n`);
    console.log(
      `   만료: ${row.expiresAt ? row.expiresAt.toISOString().slice(0, 10) : "없음"} · ID ${row.id}`,
    );
    console.log(
      "   원격 MCP: Authorization: Bearer <토큰> · 로컬 프록시: jmc mcp --server <주소> --token <토큰>",
    );
  });
token
  .command("list")
  .description("토큰 목록 (관리자는 --all로 팀 전체)")
  .option("--all", "팀 전체")
  .action((opts: { all?: boolean }, command: Command) => {
    const rt = runtime(command);
    if (opts.all && rt.ctx.actor.role !== "admin")
      throw new CliError("팀 전체 목록은 관리자만 볼 수 있어요.");
    const names = new Map(
      teamMembers(rt.db, rt.team.id, { includeInactive: true }).map((m) => [m.id, m.name]),
    );
    const rows = listTokens(rt.db, rt.team.id, opts.all ? undefined : rt.ctx.actor.memberId);
    const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "-");
    const state = (t: (typeof rows)[number]) =>
      t.revokedAt ? "폐기" : t.expiresAt && t.expiresAt < new Date() ? "만료" : "사용 중";
    if (rt.json)
      return console.log(
        JSON.stringify(
          rows.map(({ hash: _h, ...r }) => r),
          null,
          2,
        ),
      );
    console.log(
      table(
        rows.map((t) => [
          t.id,
          t.prefix,
          names.get(t.memberId) ?? "?",
          t.label ?? "",
          day(t.expiresAt),
          day(t.lastUsedAt),
          state(t),
        ]),
        ["ID", "앞부분", "멤버", "메모", "만료", "마지막 사용", "상태"],
      ),
    );
  });
token
  .command("revoke <id>")
  .description("토큰 폐기 (ID 또는 앞부분)")
  .action((id: string, _o: unknown, command: Command) => {
    const rt = runtime(command);
    const me = findMember(rt.db, rt.team.id, rt.ctx.actor.name)!;
    try {
      const row = revokeToken(rt.db, me, id);
      console.log(`🗑️ 폐기했어요: ${row.id} (${row.prefix}…)`);
    } catch (e) {
      throw new CliError((e as Error).message);
    }
  });

const llmCmd = program.command("llm").description("LLM 연결 확인");
llmCmd
  .command("test [text...]")
  .description("메시지를 도구 호출로 바꿔 보기 (실행하지 않음)")
  .option("--context <ctx>", "맥락 (card|dm|mention)", "mention")
  .option("--llm-provider <name>", "LLM 공급자")
  .option("--llm-model <name>", "LLM 모델")
  .option("--two-stage <mode>", "2단계 파싱 (auto|on|off)")
  .action(
    async (
      words: string[],
      opts: { context: string; llmProvider?: string; llmModel?: string; twoStage?: string },
      command: Command,
    ) => {
      const rt = runtime(command);
      const g = globals(command);
      const env = envOf(g, {
        JMC_LLM_PROVIDER: opts.llmProvider,
        JMC_LLM_MODEL: opts.llmModel,
        JMC_LLM_TWO_STAGE: opts.twoStage,
      });
      const cfg = await detectLlm(env);
      if (!cfg)
        throw new CliError(
          "LLM이 설정되지 않았어요. `jmc config set anthropic.api_key` 등으로 키를 저장하거나 Ollama를 켜 주세요.",
        );
      const llm = createLlm(cfg, env);
      const text = words.join(" ") || "오늘은 국밥 감";
      const context = (
        ["card", "dm", "mention"].includes(opts.context) ? opts.context : "mention"
      ) as "card" | "dm" | "mention";
      const llmContext = await buildLlmContext(registry, rt.ctx, rt.team, text);
      const started = Date.now();
      const r = await parseWithLlm(llm, {
        text,
        context: llmContext,
        tools: toolsFor(context, registry.schemas()),
      });
      const result = {
        provider: llm.provider,
        model: llm.model,
        stages: r.stages,
        ms: Date.now() - started,
        calls: r.calls,
        text: r.text,
      };
      if (rt.json) return console.log(JSON.stringify(result, null, 2));
      console.log(`🧠 ${llm.provider} · ${llm.model} · ${r.stages}단계 · ${result.ms}ms`);
      console.log(`💬 ${text}`);
      if (r.calls.length === 0) console.log(`(도구 호출 없음) ${r.text}`);
      for (const c of r.calls) console.log(`→ ${c.name} ${JSON.stringify(c.input)}`);
    },
  );

const configCmd = program
  .command("config")
  .description("프로그램 설정과 키 (비밀 값은 OS 키체인에 저장)");
configCmd
  .command("list")
  .description("설정 키와 현재 값의 출처")
  .action((_o: unknown, command: Command) => {
    const g = globals(command);
    const st = settingsOf(g);
    console.log(
      table(
        KEYS.map((k) => {
          const v = st.get(k.key);
          return [
            k.key,
            v ? (k.secret ? mask(v.value) : v.value) : "-",
            v?.source ?? "",
            k.env,
            k.description,
          ];
        }),
        ["키", "값", "출처", "환경변수", "설명"],
      ),
    );
    console.log(
      `비밀 값 저장소: ${st.secretStoreKind === "keychain" ? "OS 키체인" : "파일 (secrets.json, 권한 600)"}`,
    );
  });
configCmd
  .command("get <key>")
  .description("값 보기 (비밀 값은 가려서)")
  .option("--show", "비밀 값도 그대로 보기")
  .action((key: string, opts: { show?: boolean }, command: Command) => {
    const st = settingsOf(globals(command));
    let v: ReturnType<Settings["get"]>;
    try {
      v = st.get(key);
    } catch (e) {
      throw new CliError((e as Error).message);
    }
    if (!v) return console.log("(없음)");
    console.log(`${keyDef(key).secret && !opts.show ? mask(v.value) : v.value}  (${v.source})`);
  });
configCmd
  .command("set <key> [value]")
  .description("값 저장. 비밀 값은 value를 비우면 입력을 숨겨서 물어봄")
  .option("--stdin", "값을 표준 입력에서 읽기")
  .action(
    async (key: string, value: string | undefined, opts: { stdin?: boolean }, command: Command) => {
      const st = settingsOf(globals(command));
      let def: ReturnType<typeof keyDef>;
      try {
        def = keyDef(key);
      } catch (e) {
        throw new CliError((e as Error).message);
      }
      let v = value;
      if (opts.stdin) v = (await readStdin()).trim();
      if (v === undefined) {
        if (!interactive()) throw new CliError("값을 주거나 --stdin을 쓰세요.");
        v = def.secret ? await askSecret(`${key}: `) : await ask(`${key}: `);
      }
      if (!v) throw new CliError("빈 값은 저장하지 않아요. 지우려면 `jmc config unset`.");
      if (def.secret && value !== undefined)
        console.error("⚠️  비밀 값을 명령줄에 쓰면 셸 기록에 남아요. 다음부터는 값을 비워 두세요.");
      let where: string;
      try {
        where = st.set(key, v);
      } catch (e) {
        throw new CliError((e as Error).message);
      }
      console.log(
        `✅ ${key} 저장 (${where === "keychain" ? "OS 키체인" : where === "file" ? "secrets.json" : "config.json"})`,
      );
      if (process.env[def.env])
        console.log(`   참고: 환경변수 ${def.env}가 있어서 그 값이 우선해요.`);
    },
  );
configCmd
  .command("unset <key>")
  .description("저장한 값 지우기 (환경변수는 건드리지 않음)")
  .action((key: string, _o: unknown, command: Command) => {
    const st = settingsOf(globals(command));
    try {
      st.unset(key);
    } catch (e) {
      throw new CliError((e as Error).message);
    }
    console.log(`🗑️ ${key} 지웠어요`);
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
