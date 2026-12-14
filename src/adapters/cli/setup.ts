import { configPath, loadConfig, saveConfig } from "../../config";
import { parsePublicUrl, type Settings } from "../../keys";
import { DEFAULT_MODELS, OLLAMA_DEFAULTS } from "../../llm";
import { KakaoMapProvider } from "../../providers/map/kakao";
import { createTeam, findMember, findTeam, setTeamLocation } from "../../services/admin";
import { insertMember } from "../../services/members";
import { closeDb, openDb } from "../../store/db";
import type { Member, Team } from "../../store/schema";
import { slackAppCreateUrl } from "../slack/manifest";
import { mcpEndpoint } from "./remote";

/**
 * First-run setup (DESIGN.md 9.1): `jmc init` without options, or `jmc` with no config, asks how this
 * PC will use JMC (connect to a team server, or be the server) and stores the answers.
 */

export interface Prompter {
  text(question: string, opts?: { default?: string; optional?: boolean }): Promise<string>;
  /** Input is not echoed. Empty when skipped. */
  secret(question: string): Promise<string>;
  select<T extends string>(question: string, choices: { value: T; label: string }[]): Promise<T>;
  confirm(question: string, def?: boolean): Promise<boolean>;
}

export interface SetupDeps {
  prompt: Prompter;
  settings: Settings;
  /** config.json path (`--config`). */
  cfgPath?: string;
  home: string;
  log: (line: string) => void;
  /** Tries the server with the token; returns an error message, or null when it works. */
  checkRemote: (server: string, token: string) => Promise<string | null>;
  /** Opens a URL in the browser. Absent in tests and when there is no desktop to open it on. */
  openUrl?: (url: string) => boolean;
}

export interface InitResult {
  team: Team;
  member: Member;
  dbPath: string;
  createdTeam: boolean;
}

/** Creates (or joins) a team in this PC's database and saves config.json. */
export function initLocal(o: {
  cfgPath?: string;
  home: string;
  team: string;
  user: string;
  dbPath?: string;
  timezone: string;
}): InitResult {
  const path = configPath(o.cfgPath);
  const existing = loadConfig(path);
  const dbPath = o.dbPath ?? existing?.dbPath ?? `${o.home}/jmc.db`;
  const db = openDb(dbPath);
  try {
    let team = findTeam(db, o.team);
    const createdTeam = !team;
    team ??= createTeam(db, o.team, { timezone: o.timezone });
    const member =
      findMember(db, team.id, o.user) ??
      insertMember(db, team.id, { name: o.user, role: createdTeam ? "admin" : "member" });
    saveConfig({ ...existing, dbPath, team: team.name, user: member.name }, path);
    return { team, member, dbPath, createdTeam };
  } finally {
    closeDb(db);
  }
}

type Mode = "remote" | "server" | "solo";

export async function runSetup(d: SetupDeps): Promise<Mode> {
  const { prompt, log } = d;
  log("🍚 JMC 처음 설정이에요. 언제든 Ctrl+C로 멈출 수 있어요.\n");
  const mode = await prompt.select<Mode>("JMC를 어떻게 쓸까요?", [
    { value: "remote", label: "팀 서버에 연결: 서버는 이미 있고, 내 PC에서 써요 (토큰 필요)" },
    { value: "server", label: "이 PC를 팀 서버로: 팀 DB를 여기에 두고 Slack·원격 MCP를 열어요" },
    { value: "solo", label: "혼자 써 보기: 이 PC에 DB를 만들고 CLI·MCP로만 써요" },
  ]);
  if (mode === "remote") await setupRemote(d);
  else await setupLocal(d, mode);
  return mode;
}

async function setupRemote(d: SetupDeps): Promise<void> {
  const { prompt, log, settings } = d;
  log("\n서버 주소와 개인 토큰이 필요해요. 토큰은 Slack에서 `/jmc token`으로 받아요.");
  for (;;) {
    let server = "";
    for (;;) {
      server = await prompt.text("서버 주소 (예: https://jmc.example.com)");
      try {
        mcpEndpoint(server);
        break;
      } catch (e) {
        log(`⚠️  ${(e as Error).message}`);
      }
    }
    let token = "";
    while (!token.startsWith("jmc_")) {
      token = (await prompt.secret("개인 토큰 (jmc_…, 입력은 보이지 않아요): ")).trim();
      if (!token.startsWith("jmc_")) log("⚠️  jmc_로 시작하는 개인 토큰을 넣어 주세요.");
    }
    log("연결을 확인하는 중…");
    const problem = await d.checkRemote(server, token);
    if (problem) {
      log(`⚠️  ${problem}`);
      if (await prompt.confirm("다시 입력할까요?", true)) continue;
      if (!(await prompt.confirm("확인 없이 그대로 저장할까요?", false))) return;
    } else log("✅ 서버에 연결됐어요.");
    settings.set("remote.server", server);
    settings.set("remote.token", token);
    break;
  }
  log("\n준비됐어요. 이제 이 PC의 jmc 명령은 팀 서버로 가요.");
  log("  jmc today            오늘의 점심");
  log("  jmc pick <지점>      오늘 갈 곳 확정");
  log("  jmc feedback add …   후기 남기기");
  log('Claude·Codex에 붙이려면 MCP 설정에 { "command": "jmc", "args": ["mcp"] }를 넣으세요.');
}

async function setupLocal(d: SetupDeps, mode: "server" | "solo"): Promise<void> {
  const { prompt, log, settings } = d;
  const existing = loadConfig(configPath(d.cfgPath));
  const team = await prompt.text("팀 이름", { default: existing?.team ?? "우리팀" });
  const user = await prompt.text("내 이름 (팀의 첫 관리자가 돼요)", { default: existing?.user });
  const timezone = await prompt.text("팀 시간대", { default: "Asia/Seoul" });
  const r = initLocal({ cfgPath: d.cfgPath, home: d.home, team, user, timezone });
  log(
    `✅ 팀 '${r.team.name}', 멤버 '${r.member.name}' (${r.member.role})${r.createdTeam ? "" : " · 이미 있던 팀이에요"}`,
  );

  // LLM: optional; rules cover buttons and short replies
  const provider = await prompt.select<"none" | "anthropic" | "openai" | "ollama">(
    '자연어 답장("중식 말고 다시" 같은)에 쓸 LLM',
    [
      { value: "none", label: "쓰지 않음: 버튼과 짧은 답장만 (나중에 바꿀 수 있어요)" },
      { value: "anthropic", label: "Anthropic (Claude, API 키 필요)" },
      { value: "openai", label: "OpenAI (API 키 필요)" },
      { value: "ollama", label: "Ollama (이 PC나 내부망의 로컬 모델)" },
    ],
  );
  settings.set("llm.provider", provider);
  if (provider === "anthropic" || provider === "openai") {
    const key = (
      await prompt.secret(
        `${provider === "anthropic" ? "Anthropic" : "OpenAI"} API 키 (비우면 나중에): `,
      )
    ).trim();
    if (key) settings.set(`${provider}.api_key`, key);
  }
  if (provider === "ollama") {
    const host = await prompt.text("Ollama 주소", { default: OLLAMA_DEFAULTS.host });
    if (host !== OLLAMA_DEFAULTS.host) settings.set("ollama.host", host);
  }
  if (provider !== "none") {
    const model = await prompt.text("모델", { default: DEFAULT_MODELS[provider] });
    if (model !== DEFAULT_MODELS[provider]) settings.set("llm.model", model);
  }

  // Kakao: address → team location, and map search for adding places
  const kakao = (
    await prompt.secret("카카오 REST API 키 (주소로 위치 찾기·지도 검색, 비우면 건너뜀): ")
  ).trim();
  if (kakao) settings.set("kakao.api_key", kakao);
  if (r.team.lat === null) {
    const address = await prompt.text("팀 위치 주소 (거리 계산용, 비우면 나중에)", {
      optional: true,
    });
    if (address) {
      const map = kakao ? KakaoMapProvider.fromEnv({ KAKAO_REST_API_KEY: kakao }) : null;
      const found = map ? await map.geocode(address).catch(() => null) : null;
      if (found) {
        const db = openDb(r.dbPath);
        setTeamLocation(db, r.team.id, found);
        closeDb(db);
        log(`📍 팀 위치: ${found.address ?? address} (${found.lat}, ${found.lng})`);
      } else
        log(
          `⚠️  ${kakao ? "주소를 찾지 못했어요." : "주소 검색에는 카카오 키가 필요해요."} 나중에 \`jmc location set\`으로 정하세요.`,
        );
    }
  }

  if (mode === "server") {
    if (await prompt.confirm("Slack 봇을 연결할까요?", true)) {
      const link = slackAppCreateUrl();
      log(
        [
          "",
          "Slack 앱이 아직 없으면 아래 링크로 만들어요. 설정이 미리 채워져 있어요.",
          link,
          "  1) 워크스페이스를 고르고 Create",
          "  2) Basic Information → App-Level Tokens → connections:write 범위로 앱 토큰(xapp-…) 만들기",
          "  3) Install App → 설치 후 Bot User OAuth Token(xoxb-…) 복사",
          "",
        ].join("\n"),
      );
      if (d.openUrl && (await prompt.confirm("브라우저에서 앱 만들기 페이지를 열까요?", true)))
        if (!d.openUrl(link)) log("브라우저를 열지 못했어요. 위 링크를 복사해 여세요.");
      const bot = (await prompt.secret("봇 토큰 (xoxb-…, 비우면 나중에): ")).trim();
      if (bot) settings.set("slack.bot_token", bot);
      const app = (await prompt.secret("앱 토큰 (xapp-…, 비우면 나중에): ")).trim();
      if (app) settings.set("slack.app_token", app);
    }
    for (;;) {
      const url = await prompt.text(
        "외부 접속 주소 (claude.ai·ChatGPT 커넥터용 https 주소, 비우면 나중에)",
        { optional: true },
      );
      if (!url) break;
      try {
        parsePublicUrl(url);
        settings.set("server.public_url", url);
        break;
      } catch (e) {
        log(`⚠️  ${(e as Error).message}`);
      }
    }
  }

  log("\n준비됐어요. 다음으로:");
  log(
    "  jmc place add --name <이름> --genre korean   지점 등록 (또는 jmc place import로 지도에서)",
  );
  log("  jmc doctor                                     설정 점검");
  if (mode === "server")
    log(
      "  jmc serve --mcp-http                           Slack 봇·원격 MCP 실행 (Docker면 docker compose up -d)",
    );
  else log("  jmc rec                                        추천 받아 보기");
}
