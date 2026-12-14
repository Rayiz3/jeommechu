import { configPath, loadConfig, saveConfig } from "../../config";
import { parsePublicUrl, type Settings } from "../../keys";
import { DEFAULT_MODELS, OLLAMA_DEFAULTS } from "../../llm";
import { cli } from "../../messages/cli";
import { KakaoMapProvider } from "../../providers/map/kakao";
import { createTeam, findMember, findTeam, setTeamLocation } from "../../services/admin";
import { insertMember } from "../../services/members";
import { closeDb, openDb } from "../../store/db";
import type { Member, Team } from "../../store/schema";
import { slackAppCreateUrl } from "../slack/manifest";
import { mcpEndpoint } from "./remote";

const S = cli.setup;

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
  log(S.welcome);
  const mode = await prompt.select<Mode>(S.modeAsk, [
    { value: "remote", label: S.modeRemote },
    { value: "server", label: S.modeServer },
    { value: "solo", label: S.modeSolo },
  ]);
  if (mode === "remote") await setupRemote(d);
  else await setupLocal(d, mode);
  return mode;
}

async function setupRemote(d: SetupDeps): Promise<void> {
  const { prompt, log, settings } = d;
  log(S.remoteIntro);
  for (;;) {
    let server = "";
    for (;;) {
      server = await prompt.text(S.serverAsk);
      try {
        mcpEndpoint(server);
        break;
      } catch (e) {
        log(S.warn((e as Error).message));
      }
    }
    let token = "";
    while (!token.startsWith("jmc_")) {
      token = (await prompt.secret(S.tokenAsk)).trim();
      if (!token.startsWith("jmc_")) log(S.tokenFormat);
    }
    log(S.checking);
    const problem = await d.checkRemote(server, token);
    if (problem) {
      log(`⚠️  ${problem}`);
      if (await prompt.confirm(S.retryAsk, true)) continue;
      if (!(await prompt.confirm(S.saveAnywayAsk, false))) return;
    } else log(S.connected);
    settings.set("remote.server", server);
    settings.set("remote.token", token);
    break;
  }
  log(S.remoteReady);
  log(S.remoteNext1);
  log(S.remoteNext2);
  log(S.remoteNext3);
  log(S.remoteMcp);
}

async function setupLocal(d: SetupDeps, mode: "server" | "solo"): Promise<void> {
  const { prompt, log, settings } = d;
  const existing = loadConfig(configPath(d.cfgPath));
  const team = await prompt.text(S.teamAsk, { default: existing?.team ?? S.teamDefault });
  const user = await prompt.text(S.userAsk, { default: existing?.user });
  const timezone = await prompt.text(S.timezoneAsk, { default: "Asia/Seoul" });
  const r = initLocal({ cfgPath: d.cfgPath, home: d.home, team, user, timezone });
  log(S.teamReady(r.team.name, r.member.name, r.member.role, r.createdTeam));

  // LLM: optional; rules cover buttons and short replies
  const provider = await prompt.select<"none" | "anthropic" | "openai" | "ollama">(S.llmAsk, [
    { value: "none", label: S.llmNone },
    { value: "anthropic", label: S.llmAnthropic },
    { value: "openai", label: S.llmOpenai },
    { value: "ollama", label: S.llmOllama },
  ]);
  settings.set("llm.provider", provider);
  if (provider === "anthropic" || provider === "openai") {
    const key = (
      await prompt.secret(S.apiKeyAsk(provider === "anthropic" ? "Anthropic" : "OpenAI"))
    ).trim();
    if (key) settings.set(`${provider}.api_key`, key);
  }
  if (provider === "ollama") {
    const host = await prompt.text(S.ollamaAsk, { default: OLLAMA_DEFAULTS.host });
    if (host !== OLLAMA_DEFAULTS.host) settings.set("ollama.host", host);
  }
  if (provider !== "none") {
    const model = await prompt.text(S.modelAsk, { default: DEFAULT_MODELS[provider] });
    if (model !== DEFAULT_MODELS[provider]) settings.set("llm.model", model);
  }

  // Kakao: address → team location, and map search for adding places
  const kakao = (await prompt.secret(S.kakaoAsk)).trim();
  if (kakao) settings.set("kakao.api_key", kakao);
  if (r.team.lat === null) {
    const address = await prompt.text(S.addressAsk, {
      optional: true,
    });
    if (address) {
      const map = kakao ? KakaoMapProvider.fromEnv({ KAKAO_REST_API_KEY: kakao }) : null;
      const found = map ? await map.geocode(address).catch(() => null) : null;
      if (found) {
        const db = openDb(r.dbPath);
        setTeamLocation(db, r.team.id, found);
        closeDb(db);
        log(S.located(found.address ?? address, found.lat, found.lng));
      } else log(S.notLocated(Boolean(kakao)));
    }
  }

  if (mode === "server") {
    if (await prompt.confirm(S.slackAsk, true)) {
      const link = slackAppCreateUrl();
      log(["", S.slackLinkIntro, link, S.slackStep1, S.slackStep2, S.slackStep3, ""].join("\n"));
      if (d.openUrl && (await prompt.confirm(S.openAsk, true)))
        if (!d.openUrl(link)) log(S.openFailed);
      const bot = (await prompt.secret(S.botTokenAsk)).trim();
      if (bot) settings.set("slack.bot_token", bot);
      const app = (await prompt.secret(S.appTokenAsk)).trim();
      if (app) settings.set("slack.app_token", app);
    }
    for (;;) {
      const url = await prompt.text(S.publicUrlAsk, { optional: true });
      if (!url) break;
      try {
        parsePublicUrl(url);
        settings.set("server.public_url", url);
        break;
      } catch (e) {
        log(S.warn((e as Error).message));
      }
    }
  }

  log(S.ready);
  log(S.next1);
  log(S.next2);
  if (mode === "server") log(S.nextServer);
  else log(S.nextSolo);
}
