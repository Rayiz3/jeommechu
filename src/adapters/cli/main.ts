#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Command, Option } from "commander";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { configPath, isLocal, jmcHome, type LocalConfig, loadConfig } from "../../config";
import { type AlgoParams, type CorePlace, DEFAULT_PARAMS, todayIn } from "../../core";
import { TAGS, tagToAspect } from "../../domain/aspects";
import { keyValueToPatch, parseSettingValue } from "../../domain/settings";
import { KEYS, keyDef, mask, Settings } from "../../keys";
import { buildLlmContext, createLlm, detectLlm, parseWithLlm, toolsFor } from "../../llm";
import { createLogger, logTo } from "../../logger";
import { cli as T } from "../../messages/cli";
import { common } from "../../messages/common";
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
import { createLoginCode } from "../../services/oauth";
import { ALIAS_EXACT } from "../../services/places";
import { buildScoreInput } from "../../services/recommendation";
import { nameKey } from "../../services/search";
import { issueToken, listTokens, revokeToken } from "../../services/tokens";
import {
  backupDb,
  defaultBackupPath,
  inspectBackup,
  type LoadItem,
  loadItems,
  parsePlaceFile,
  placeRows,
  purgeCounts,
  purgePlace,
  restoreDb,
  toCsv,
} from "../../services/transfer";
import {
  averageMetrics,
  formatMetric,
  htmlReport,
  METRIC_LABELS,
  parseParams,
  simulate,
} from "../../sim";
import { closeDb, type DB, openDb } from "../../store/db";
import { events, places, type Team } from "../../store/schema";
import { createRegistry, type InvokeResult, type ToolContext, ToolError } from "../../tools";
import { addPlaceInput } from "../../tools/defs/places";
import { formatResult, table } from "../format";
import { parsePublicUrl, startMcpHttp } from "../mcp/http";
import { parseRedirectHosts } from "../mcp/oauth";
import { serveStdio, serveStdioProxy } from "../mcp/server";
import { startSlack } from "../slack/app";
import { slackAppCreateUrl } from "../slack/manifest";
import { openUrl } from "./open";
import { addSchemaOptions, collectSchemaOptions } from "./options";
import { askSecretClack, clackPrompter } from "./prompter";
import { mcpEndpoint, RemoteError, type RemoteInvoker, remoteInvoker } from "./remote";
import { initLocal, runSetup } from "./setup";

const registry = createRegistry();

class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
  }
}

/** What tool commands need: a way to run a tool, locally or on a remote server. */
interface ToolRuntime {
  json: boolean;
  yes: boolean;
  invoke(tool: string, input: Record<string, unknown>): Promise<InvokeResult>;
}

/** A command that works on this PC's database. */
interface Runtime extends ToolRuntime {
  db: DB;
  config: LocalConfig;
  team: Team;
  ctx: ToolContext;
}

function globals(cmd: Command): {
  team?: string;
  as?: string;
  json?: boolean;
  yes?: boolean;
  config?: string;
  server?: string;
  token?: string;
} {
  return cmd.optsWithGlobals();
}

function localConfig(g: { config?: string }): LocalConfig {
  const config = loadConfig(configPath(g.config));
  if (!isLocal(config)) throw new CliError(T.noConfig);
  return config;
}

/** Remote mode: --server/--token, JMC_SERVER/JMC_TOKEN, or `config set remote.*`. */
function remoteTarget(g: ReturnType<typeof globals>): { server: string; token: string } | null {
  const env = envOf(g);
  const server = g.server ?? env.JMC_SERVER;
  if (!server) return null;
  const token = g.token ?? env.JMC_TOKEN;
  if (!token) throw new CliError(T.remoteNeedsToken);
  if (g.as || g.team) throw new CliError(T.remoteNoAsTeam);
  return { server, token };
}

let remote: RemoteInvoker | null = null;

/** For tool commands: remote when a server is configured, otherwise this PC's database. */
function toolRuntime(cmd: Command): ToolRuntime {
  const g = globals(cmd);
  const target = remoteTarget(g);
  if (!target) return runtime(cmd);
  remote ??= remoteInvoker(target.server, target.token);
  const r = remote;
  return {
    json: Boolean(g.json),
    yes: Boolean(g.yes),
    invoke: (tool, input) => r.invoke(tool, input),
  };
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

/** For commands that need this PC's database (server-side administration). */
function runtime(cmd: Command): Runtime {
  const g = globals(cmd);
  if (remoteTarget(g)) throw new CliError(T.serverOnly);
  const config = localConfig(g);
  const db = openDb(config.dbPath);
  const team = findTeam(db, g.team ?? config.team);
  if (!team) throw new CliError(T.teamNotFound(g.team ?? config.team));
  const member = findMember(db, team.id, g.as ?? config.user);
  if (!member) throw new CliError(T.memberNotInTeam(team.name, g.as ?? config.user));
  const ctx: ToolContext = {
    db,
    actor: actorOf(member),
    now: new Date(),
    source: "cli",
    map: KakaoMapProvider.fromEnv(envOf(g)),
  };
  return {
    db,
    config,
    team,
    json: Boolean(g.json),
    yes: Boolean(g.yes),
    ctx,
    invoke: (tool, input) => registry.invoke(tool, input, ctx),
  };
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

function print(rt: Pick<ToolRuntime, "json">, tool: string, result: unknown): void {
  console.log(rt.json ? JSON.stringify(result, null, 2) : formatResult(tool, result));
}

async function wizard(g: ReturnType<typeof globals>): Promise<void> {
  await runSetup({
    prompt: clackPrompter,
    settings: settingsOf(g),
    cfgPath: g.config,
    home: jmcHome(),
    log: (l) => console.log(l),
    openUrl,
    async checkRemote(server, token) {
      const r = remoteInvoker(server, token);
      try {
        await r.invoke("get_settings", { scope: "me" });
        return null;
      } catch (e) {
        return (e as Error).message;
      } finally {
        await r.close();
      }
    },
  });
}

/** Invokes a tool, handling two-step confirmation with a prompt or --yes. */
async function execute(
  rt: ToolRuntime,
  tool: string,
  input: Record<string, unknown>,
): Promise<void> {
  const res = await rt.invoke(tool, input);
  if (res.status === "ok") return print(rt, tool, res.result);
  // stderr in --json mode, so stdout stays one JSON document
  (rt.json ? console.error : console.log)(T.confirmWarn(res.summary));
  if (!rt.yes) {
    if (!interactive()) throw new CliError(T.needsYes, 2);
    if (!/^y(es)?$/i.test(await ask(T.continueAsk))) {
      console.log(T.cancelled);
      return;
    }
  }
  const done = await rt.invoke("confirm", { token: res.token });
  if (done.status === "ok") print(rt, "confirm", done.result);
}

async function choose<T>(items: T[], label: (t: T) => string, ambiguous: string): Promise<T> {
  if (items.length === 1) return items[0]!;
  const list = items.map((t, i) => `  ${i + 1}) ${label(t)}`).join("\n");
  if (!interactive()) throw new CliError(T.ambiguous(ambiguous, list));
  console.log(list);
  const n = Number(await ask(T.pickNumber));
  const picked = items[n - 1];
  if (!picked) throw new CliError(T.cancelled);
  return picked;
}

/** Turns a place name or ID typed by the user into a place ID. */
async function resolvePlace(
  rt: ToolRuntime,
  query: string,
  includeRemoved = false,
): Promise<string> {
  const res = await rt.invoke("search_places", {
    query,
    include_removed: includeRemoved,
    limit: 8,
  });
  const hits = (res.status === "ok" ? res.result : []) as {
    id: string;
    name: string;
    genreLabel: string;
    match: number;
  }[];
  if (hits.length === 0) throw new CliError(T.placeNotFound(query));
  // an exact name, or an alias (kept to one place)
  if (hits[0]!.match >= ALIAS_EXACT) return hits[0]!.id;
  const hit = await choose(
    hits,
    (h) => `${h.name} (${h.genreLabel}) ${h.id}`,
    T.placeAmbiguous(query),
  );
  return hit.id;
}

interface ToolCommandConfig {
  description: string;
  omit?: string[];
  isDefault?: boolean;
  extend?: (cmd: Command) => void;
  build?: (
    rt: ToolRuntime,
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
  const fields = addSchemaOptions(cmd, registry.get(tool).input, cfg.omit, tool);
  cfg.extend?.(cmd);
  cmd.action(async (...actionArgs: unknown[]) => {
    const command = actionArgs.at(-1) as Command;
    const args = actionArgs.slice(0, -2) as string[];
    const opts = command.opts();
    const rt = toolRuntime(command);
    const input = { ...collectSchemaOptions(fields, opts), ...(await cfg.build?.(rt, args, opts)) };
    await execute(rt, tool, input);
  });
  return cmd;
}

const placeArg = async (rt: ToolRuntime, args: string[]) => ({
  place_id: await resolvePlace(rt, args[0]!),
});

const program = new Command("jmc")
  .description(T.help.root)
  .version("0.1.0", "-V, --version", T.help.version)
  .helpOption("-h, --help", T.help.help)
  .helpCommand("help [command]", T.help.helpCommand)
  .option("--team <name>", T.help.optTeam)
  .option("--as <member>", T.help.optAs)
  .option("--json", T.help.optJson)
  .option("-y, --yes", T.help.optYes)
  .option("--config <path>", T.help.optConfig)
  .option("--server <url>", T.help.optServer)
  .option("--token <token>", T.help.optToken)
  .option("--env <file>", T.help.optEnv)
  .showHelpAfterError()
  // before any subcommand runs, so keys, LLM detection and JMC_HOME all see the file
  .hook("preAction", (_root, action) => {
    const file = action.optsWithGlobals().env as string | undefined;
    if (!file) return;
    // Not --env-file: node scans all of argv for that flag and handles it itself.
    // loadEnvFile also exits the process on a missing file instead of throwing.
    if (!existsSync(file)) throw new CliError(T.envFileMissing(file));
    try {
      process.loadEnvFile(file);
    } catch (e) {
      throw new CliError(T.envFileUnreadable(file, (e as Error).message));
    }
  });

// `jmc` alone: the first run starts the setup, like other agent CLIs; afterwards, help
program.action(async (_o: unknown, command: Command) => {
  if (command.args.length) throw new CliError(T.unknownCommand(command.args[0]!));
  const g = globals(command);
  const config = loadConfig(configPath(g.config));
  if (!isLocal(config) && !remoteTarget(g) && interactive()) return wizard(g);
  program.outputHelp();
});

// ── setup (CLI only) ──────────────────────────────────────────────────────────
program
  .command("init")
  .description(T.help.init)
  .option("--user <name>", T.help.initUser)
  .option("--db <path>", T.help.initDb)
  .option("--timezone <tz>", T.help.timezone, "Asia/Seoul")
  .action(async (opts: { user?: string; db?: string; timezone: string }, command: Command) => {
    const g = globals(command);
    if (!g.team && !opts.user) {
      if (!interactive()) throw new CliError(T.initInteractiveOnly);
      await wizard(g);
      return;
    }
    if (!g.team || !opts.user) throw new CliError(T.initNeedsBoth);
    const r = initLocal({
      cfgPath: g.config,
      home: jmcHome(),
      team: g.team,
      user: opts.user,
      dbPath: opts.db,
      timezone: opts.timezone,
    });
    console.log(T.initDone(r.team.name, r.member.name, r.member.role));
    console.log(`   DB: ${r.dbPath}`);
    console.log(T.initConfigPath(configPath(g.config)));
    if (r.team.lat === null) console.log(T.initNext);
  });

program
  .command("doctor")
  .description(T.help.doctor)
  .action(async (_opts: unknown, command: Command) => {
    const g = globals(command);
    const ok = (b: boolean) => (b ? "✅" : "⚠️ ");
    console.log(`Node ${process.version}`);
    const config = loadConfig(configPath(g.config));
    console.log(T.doctor.config(ok(Boolean(config)), configPath(g.config)));
    const target = remoteTarget(g);
    if (target) {
      const r = remoteInvoker(target.server, target.token);
      try {
        const res = await r.invoke("get_settings", { scope: "me" });
        console.log(T.doctor.remoteOk(r.url.href, res.status !== "ok"));
      } catch (e) {
        console.log(T.doctor.remoteFail(r.url.href, (e as Error).message));
      } finally {
        await r.close();
      }
      return;
    }
    if (isLocal(config)) {
      const rt = runtime(command);
      const count = rt.db
        .select({ id: places.id })
        .from(places)
        .where(eq(places.teamId, rt.team.id))
        .all().length;
      console.log(`✅ DB: ${config.dbPath}`);
      console.log(
        T.doctor.team(
          rt.team.name,
          rt.ctx.actor.name,
          rt.ctx.actor.role,
          teamMembers(rt.db, rt.team.id).length,
        ),
      );
      console.log(
        T.doctor.location(
          ok(rt.team.lat !== null),
          rt.team.lat !== null ? `${rt.team.address ?? ""} (${rt.team.lat}, ${rt.team.lng})` : null,
        ),
      );
      console.log(T.doctor.places(ok(count > 0), count));
    }
    const st = settingsOf(g);
    const env = st.effectiveEnv();
    const src = (key: string) => {
      const v = st.get(key);
      return v ? ` (${T.doctor.source(v.source)})` : "";
    };
    console.log(T.doctor.kakao(ok(Boolean(env.KAKAO_REST_API_KEY)), src("kakao.api_key")));
    const slack = Boolean(env.SLACK_BOT_TOKEN && env.SLACK_APP_TOKEN);
    console.log(T.doctor.slack(ok(slack), slack ? src("slack.bot_token") : null));
    const llm = await detectLlm(env);
    console.log(T.doctor.llm(ok(Boolean(llm)), llm));
    let publicErr = "";
    if (env.JMC_PUBLIC_URL) {
      try {
        parsePublicUrl(env.JMC_PUBLIC_URL);
      } catch (e) {
        publicErr = (e as Error).message;
      }
    }
    const publicOk = Boolean(env.JMC_PUBLIC_URL) && !publicErr;
    console.log(T.doctor.publicUrl(ok(publicOk), env.JMC_PUBLIC_URL, publicErr));
    if (publicOk) {
      const slackOk = Boolean(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET);
      console.log(
        T.doctor.slackSignIn(ok(slackOk), slackOk ? env.JMC_PUBLIC_URL!.replace(/\/$/, "") : null),
      );
      const hosts = parseRedirectHosts(env.JMC_OAUTH_REDIRECT_HOSTS);
      console.log(T.doctor.oauthHosts(hosts === "*" ? null : hosts));
    }
    console.log(T.doctor.secretStore(st.secretStoreKind));
  });

program
  .command("serve")
  .description(T.help.serve)
  .option("--no-slack", T.help.serveNoSlack)
  .option("--no-scheduler", T.help.serveNoScheduler)
  .option("--mcp-http", T.help.serveMcpHttp)
  .option("--port <n>", T.help.servePort, Number, 8787)
  .option("--host <addr>", T.help.serveHost, "127.0.0.1")
  .option("--public-url <url>", T.help.servePublicUrl)
  .option("--llm-provider <name>", T.help.llmProviderChoices)
  .option("--llm-model <name>", T.help.llmModel)
  .option("--two-stage <mode>", T.help.twoStage)
  .action(
    async (
      opts: {
        slack: boolean;
        scheduler: boolean;
        mcpHttp?: boolean;
        port: number;
        host: string;
        publicUrl?: string;
        llmProvider?: string;
        llmModel?: string;
        twoStage?: string;
      },
      command: Command,
    ) => {
      const g = globals(command);
      const config = localConfig(g);
      const env = envOf(g, {
        JMC_LLM_PROVIDER: opts.llmProvider,
        JMC_LLM_MODEL: opts.llmModel,
        JMC_LLM_TWO_STAGE: opts.twoStage,
        JMC_PUBLIC_URL: opts.publicUrl,
      });
      const publicUrl = env.JMC_PUBLIC_URL || null;
      if (publicUrl) {
        try {
          parsePublicUrl(publicUrl);
        } catch (e) {
          throw new CliError((e as Error).message);
        }
      }
      const botToken = env.SLACK_BOT_TOKEN;
      const appToken = env.SLACK_APP_TOKEN;
      const wantSlack = opts.slack && Boolean(botToken && appToken);
      if (!wantSlack && !opts.mcpHttp)
        throw new CliError(opts.slack ? T.serve.noSlackToken : T.serve.nothingToRun);
      const db = openDb(config.dbPath);
      const map = KakaoMapProvider.fromEnv(env);
      const logger = createLogger();
      const log = logTo(logger);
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
            publicUrl,
            log,
          });
        } catch (e) {
          const code = (e as any)?.data?.error ?? (e as Error).message;
          throw new CliError(T.serve.slackFailed(code));
        }
        stops.push(() => started.app.stop());
        log(T.serve.slackConnected(config.dbPath));
        log(T.serve.llm(llm));
        if (opts.scheduler) {
          const cron = startScheduler(db, started.svc, log);
          stops.push(() => cron.stop());
          log(T.serve.scheduler);
        }
      }
      if (opts.mcpHttp) {
        const redirectHosts = parseRedirectHosts(env.JMC_OAUTH_REDIRECT_HOSTS);
        const slackSignIn =
          env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET
            ? { clientId: env.SLACK_CLIENT_ID, clientSecret: env.SLACK_CLIENT_SECRET }
            : null;
        const http = await startMcpHttp({
          db,
          registry,
          map,
          port: opts.port,
          host: opts.host,
          publicUrl,
          redirectHosts,
          slackSignIn,
          log,
        });
        stops.push(() => new Promise((r) => http.close(r)));
        log(T.serve.mcp(opts.host, opts.port));
        log(
          publicUrl
            ? T.serve.oauthOn(
                publicUrl.replace(/\/$/, ""),
                Boolean(slackSignIn),
                redirectHosts === "*" ? null : redirectHosts,
              )
            : T.serve.oauthOff,
        );
        if (publicUrl && !slackSignIn) log(T.serve.slackSignInHint);
        if (opts.host !== "127.0.0.1" && opts.host !== "localhost") log(T.serve.httpsHint, "warn");
      }
      const stop = async () => {
        log(T.serve.stopping);
        for (const s of stops) await s();
        process.exit(0);
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
    },
  );

program
  .command("backup [file]")
  .description(T.help.backup)
  .action(async (file: string | undefined, _o: unknown, command: Command) => {
    const g = globals(command);
    if (remoteTarget(g)) throw new CliError(T.backup.serverOnly);
    const config = localConfig(g);
    const target = file ?? defaultBackupPath(jmcHome());
    try {
      await backupDb(config.dbPath, target);
    } catch (e) {
      throw new CliError(T.backup.failed((e as Error).message));
    }
    console.log(T.backup.done(target));
  });

program
  .command("restore <file>")
  .description(T.help.restore)
  .action(async (file: string, _o: unknown, command: Command) => {
    const g = globals(command);
    if (remoteTarget(g)) throw new CliError(T.restore.serverOnly);
    const config = localConfig(g);
    let info: { teams: string[]; places: number };
    try {
      info = inspectBackup(file);
    } catch (e) {
      throw new CliError((e as Error).message);
    }
    console.log(T.restore.warn(config.dbPath, info.teams.join(", "), info.places));
    console.log(T.restore.stopServer);
    if (!globals(command).yes) {
      if (!interactive()) throw new CliError(T.needsYes, 2);
      if (!/^y(es)?$/i.test(await ask(T.continueAsk))) return console.log(T.cancelled);
    }
    const safety = defaultBackupPath(jmcHome()).replace(/\.db$/, "-before-restore.db");
    if (existsSync(config.dbPath)) {
      await backupDb(config.dbPath, safety);
      console.log(T.restore.kept(safety));
    }
    restoreDb(file, config.dbPath);
    // brings an older backup up to the current schema
    const restored = openDb(config.dbPath);
    const hasTeam = Boolean(findTeam(restored, config.team));
    closeDb(restored);
    if (!hasTeam) console.log(T.restore.teamMissing(config.team));
    console.log(T.restore.done);
  });

// ── MCP, tokens, LLM, settings ───────────────────────────────────────────────

program
  .command("mcp")
  .description(T.help.mcp)
  .action(async (_opts: unknown, command: Command) => {
    // with --server (or remote.server): a stdio proxy to the remote /mcp
    const target = remoteTarget(globals(command));
    if (target) {
      await serveStdioProxy({
        url: mcpEndpoint(target.server).href,
        token: target.token,
        registry,
      });
      return;
    }
    const rt = runtime(command);
    await serveStdio(registry, () => ({ ...rt.ctx, source: "mcp", now: new Date() }));
  });

const slackCmd = program.command("slack").description(T.help.slack);
slackCmd
  .command("app-link")
  .description(T.help.slackAppLink)
  .option("--open", T.help.openBrowser)
  .action((opts: { open?: boolean }) => {
    const link = slackAppCreateUrl();
    console.log(link);
    if (opts.open && !openUrl(link)) console.error(T.openFailed);
  });

const token = program.command("token").description(T.help.token);
token
  .command("issue")
  .description(T.help.tokenIssue)
  .option("--user <name>", T.help.tokenIssueUser)
  .option("--days <n>", T.help.tokenDays, Number, 90)
  .option("--label <text>", T.help.tokenLabel)
  .action((opts: { user?: string; days: number; label?: string }, command: Command) => {
    const rt = runtime(command);
    let member = findMember(rt.db, rt.team.id, rt.ctx.actor.name)!;
    if (opts.user && opts.user !== member.name) {
      if (rt.ctx.actor.role !== "admin") throw new CliError(T.token.adminOnlyIssue);
      const target = findMember(rt.db, rt.team.id, opts.user);
      if (!target) throw new CliError(T.token.noMember(opts.user));
      member = target;
    }
    const { token: t, row } = issueToken(rt.db, member, {
      label: opts.label,
      days: opts.days || null,
    });
    if (rt.json)
      return console.log(JSON.stringify({ token: t, id: row.id, expiresAt: row.expiresAt }));
    console.log(T.token.issued(member.name, t));
    console.log(
      T.token.expires(row.expiresAt ? row.expiresAt.toISOString().slice(0, 10) : null, row.id),
    );
    console.log(T.token.howToUse);
  });
token
  .command("list")
  .description(T.help.tokenList)
  .option("--all", T.help.tokenListAll)
  .action((opts: { all?: boolean }, command: Command) => {
    const rt = runtime(command);
    if (opts.all && rt.ctx.actor.role !== "admin") throw new CliError(T.token.adminOnlyList);
    const names = new Map(
      teamMembers(rt.db, rt.team.id, { includeInactive: true }).map((m) => [m.id, m.name]),
    );
    const rows = listTokens(rt.db, rt.team.id, opts.all ? undefined : rt.ctx.actor.memberId);
    const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "-");
    const state = (t: (typeof rows)[number]) =>
      t.revokedAt
        ? T.token.revoked
        : t.expiresAt && t.expiresAt < new Date()
          ? T.token.expired
          : T.token.active;
    if (rt.json)
      return console.log(
        JSON.stringify(
          rows.map(({ hash: _h, refreshHash: _r, ...r }) => r),
          null,
          2,
        ),
      );
    console.log(
      table(
        rows.map((t) => [
          t.id,
          t.kind === "oauth" ? T.token.connector : t.prefix,
          names.get(t.memberId) ?? "?",
          t.label ?? "",
          day(t.expiresAt),
          day(t.lastUsedAt),
          state(t),
        ]),
        T.token.columns,
      ),
    );
  });
token
  .command("login-code")
  .description(T.help.loginCode)
  .option("--user <name>", T.help.loginCodeUser)
  .action((opts: { user?: string }, command: Command) => {
    const rt = runtime(command);
    let member = findMember(rt.db, rt.team.id, rt.ctx.actor.name)!;
    if (opts.user && opts.user !== member.name) {
      if (rt.ctx.actor.role !== "admin") throw new CliError(T.token.adminOnlyCode);
      const target = findMember(rt.db, rt.team.id, opts.user);
      if (!target) throw new CliError(T.token.noMember(opts.user));
      member = target;
    }
    const { code, expiresAt } = createLoginCode(rt.db, member);
    if (rt.json) return console.log(JSON.stringify({ code, expiresAt }));
    console.log(T.token.loginCode(member.name, code));
    console.log(T.token.loginCodeHint);
  });
token
  .command("revoke <id>")
  .description(T.help.tokenRevoke)
  .action((id: string, _o: unknown, command: Command) => {
    const rt = runtime(command);
    const me = findMember(rt.db, rt.team.id, rt.ctx.actor.name)!;
    try {
      const row = revokeToken(rt.db, me, id);
      console.log(T.token.revokedOne(row.id, row.prefix));
    } catch (e) {
      throw new CliError((e as Error).message);
    }
  });

const llmCmd = program.command("llm").description(T.help.llm);
llmCmd
  .command("test [text...]")
  .description(T.help.llmTest)
  .option("--context <ctx>", T.help.llmContext, "mention")
  .option("--llm-provider <name>", T.help.llmProvider)
  .option("--llm-model <name>", T.help.llmModel)
  .option("--two-stage <mode>", T.help.twoStage)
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
      if (!cfg) throw new CliError(T.llm.notConfigured);
      const llm = createLlm(cfg, env);
      const text = words.join(" ") || T.llm.sample;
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
      console.log(T.llm.summary(llm.provider, llm.model, r.stages, result.ms));
      console.log(`💬 ${text}`);
      if (r.calls.length === 0) console.log(T.llm.noCall(r.text));
      for (const c of r.calls) console.log(`→ ${c.name} ${JSON.stringify(c.input)}`);
    },
  );

const configCmd = program.command("config").description(T.help.config);
configCmd
  .command("list")
  .description(T.help.configList)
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
        T.config.columns,
      ),
    );
    console.log(T.config.secretStore(st.secretStoreKind));
  });
configCmd
  .command("get <key>")
  .description(T.help.configGet)
  .option("--show", T.help.configShow)
  .action((key: string, opts: { show?: boolean }, command: Command) => {
    const st = settingsOf(globals(command));
    let v: ReturnType<Settings["get"]>;
    try {
      v = st.get(key);
    } catch (e) {
      throw new CliError((e as Error).message);
    }
    if (!v) return console.log(common.none);
    console.log(`${keyDef(key).secret && !opts.show ? mask(v.value) : v.value}  (${v.source})`);
  });
configCmd
  .command("set <key> [value]")
  .description(T.help.configSet)
  .option("--stdin", T.help.configStdin)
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
        if (!interactive()) throw new CliError(T.config.needValue);
        v = def.secret ? await askSecretClack(key) : await ask(`${key}: `);
      }
      if (!v) throw new CliError(T.config.emptyValue);
      if (def.secret && value !== undefined) console.error(T.config.secretOnCommandLine);
      let where: string;
      try {
        where = st.set(key, v);
      } catch (e) {
        throw new CliError((e as Error).message);
      }
      console.log(T.config.saved(key, where));
      if (process.env[def.env]) console.log(T.config.envWins(def.env));
    },
  );
configCmd
  .command("unset <key>")
  .description(T.help.configUnset)
  .action((key: string, _o: unknown, command: Command) => {
    const st = settingsOf(globals(command));
    try {
      st.unset(key);
    } catch (e) {
      throw new CliError((e as Error).message);
    }
    console.log(T.config.unset(key));
  });

const location = program.command("location").description(T.help.location);
location
  .command("set [address]")
  .description(T.help.locationSet)
  .option("--lat <n>", T.help.lat, Number)
  .option("--lng <n>", T.help.lng, Number)
  .action(
    async (address: string | undefined, opts: { lat?: number; lng?: number }, command: Command) => {
      const rt = runtime(command);
      if (rt.ctx.actor.role !== "admin") throw new CliError(T.location.adminOnly);
      let loc: { lat: number; lng: number; address: string | null };
      if (opts.lat !== undefined && opts.lng !== undefined)
        loc = { lat: opts.lat, lng: opts.lng, address: address ?? null };
      else if (address) {
        if (!rt.ctx.map) throw new CliError(T.location.needsKakao);
        const found = await rt.ctx.map.geocode(address);
        if (!found) throw new CliError(T.location.notFound(address));
        loc = found;
      } else throw new CliError(T.location.needInput);
      setTeamLocation(rt.db, rt.team.id, loc);
      console.log(T.location.set(loc.address, loc.lat, loc.lng));
    },
  );
location
  .command("show")
  .description(T.help.locationShow)
  .action((_o: unknown, command: Command) => {
    const { team } = runtime(command);
    console.log(
      team.lat === null ? T.location.unset : T.location.show(team.address, team.lat, team.lng!),
    );
  });

const team = program.command("team").description(T.help.team);
team
  .command("list")
  .description(T.help.teamList)
  .action((_o: unknown, command: Command) => {
    const g = globals(command);
    const cfg = localConfig(g);
    const db = openDb(cfg.dbPath);
    console.log(
      table(
        listTeams(db).map((t) => [
          t.name === cfg.team ? `${t.name} *` : t.name,
          String(teamMembers(db, t.id).length),
          t.slackChannel ?? "-",
          t.address ?? (t.lat === null ? "-" : `${t.lat}, ${t.lng}`),
        ]),
        T.team.columns,
      ),
    );
  });
team
  .command("create <name>")
  .description(T.help.teamCreate)
  .requiredOption("--admin <name>", T.help.teamAdmin)
  .option("--timezone <tz>", T.help.timezone, "Asia/Seoul")
  .action((name: string, opts: { admin: string; timezone: string }, command: Command) => {
    const g = globals(command);
    const cfg = localConfig(g);
    const db = openDb(cfg.dbPath);
    if (findTeam(db, name)) throw new CliError(T.team.exists(name));
    const created = db.transaction(() => {
      const t = createTeam(db, name, { timezone: opts.timezone });
      insertMember(db, t.id, { name: opts.admin, role: "admin" });
      return t;
    });
    console.log(T.team.created(created.name, opts.admin));
    console.log(T.team.howToUse(created.name, opts.admin));
  });

const member = program.command("member").description(T.help.member);
member
  .command("list")
  .description(T.help.memberList)
  .option("--all", T.help.memberListAll)
  .action(async (opts: { all?: boolean }, command: Command) => {
    await execute(toolRuntime(command), "list_members", { include_inactive: opts.all ?? false });
  });
member
  .command("add <name>")
  .description(T.help.memberAdd)
  .addOption(
    new Option("--role <role>", T.help.role).choices(["admin", "member"]).default("member"),
  )
  .option("--slack <userId>", T.help.memberSlack)
  .action(async (name: string, opts: { role: string; slack?: string }, command: Command) => {
    await execute(toolRuntime(command), "add_member", {
      name,
      role: opts.role,
      ...(opts.slack ? { slack_user_id: opts.slack } : {}),
    });
  });
member
  .command("role <name> <role>")
  .description(T.help.memberSetRole)
  .action(async (name: string, role: string, _o: unknown, command: Command) => {
    await execute(toolRuntime(command), "set_member_role", { member: name, role });
  });
member
  .command("remove <name>")
  .description(T.help.memberRemove)
  .action(async (name: string, _o: unknown, command: Command) => {
    await execute(toolRuntime(command), "remove_member", { member: name });
  });

// ── places ────────────────────────────────────────────────────────────────────
const place = program.command("place").description(T.help.place);
toolCommand(place, "search <query>", "search_places", {
  description: T.help.placeSearch,
  omit: ["query"],
  build: (_rt, args) => ({ query: args[0] }),
});
toolCommand(place, "list", "list_places", { description: T.help.placeList });
toolCommand(place, "show <place>", "get_place", {
  description: T.help.placeShow,
  omit: ["place_id"],
  build: async (rt, args) => ({ place_id: await resolvePlace(rt, args[0]!, true) }),
});
toolCommand(place, "add", "add_place", {
  description: T.help.placeAdd,
  extend: (c) => c.option("--from-map <query>", T.help.placeFromMap),
  build: async (rt, _args, opts) => {
    if (!opts.fromMap) return {};
    const res = await rt.invoke("search_map", { query: opts.fromMap });
    const results = (res.status === "ok" ? res.result : []) as any[];
    if (results.length === 0) throw new CliError(T.place.notOnMap(opts.fromMap));
    const picked = await choose(
      results,
      (r) => `${r.name} · ${r.category} · ${r.address ?? ""}`,
      T.place.mapAmbiguous,
    );
    const { distanceM: _d, ...map } = picked;
    return { map };
  },
});
toolCommand(place, "import", "import_places", {
  description: T.help.placeImport,
});
toolCommand(place, "edit <place>", "update_place", {
  description: T.help.placeEdit,
  omit: ["place_id"],
  extend: (c) => c.option("--clear <fields>", T.help.placeClear),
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
  description: T.help.placeRemove,
  omit: ["place_id"],
  build: placeArg,
});
toolCommand(place, "restore <place>", "restore_place", {
  description: T.help.placeRestore,
  omit: ["place_id"],
  build: async (rt, args) => ({ place_id: await resolvePlace(rt, args[0]!, true) }),
});

const placeAlias = place.command("alias").description(T.help.placeAlias);
for (const [command, tool, description] of [
  ["add <place> <alias...>", "add_place_alias", T.help.placeAliasAdd],
  ["remove <place> <alias...>", "remove_place_alias", T.help.placeAliasRemove],
] as const)
  toolCommand(placeAlias, command, tool, {
    description,
    omit: ["place_id", "aliases"],
    // commander passes a variadic argument as an array
    build: async (rt, args) => ({ ...(await placeArg(rt, args)), aliases: args[1] }),
  });

place
  .command("export")
  .description(T.help.placeExport)
  .addOption(new Option("--format <format>", T.help.format).choices(["csv", "json"]).default("csv"))
  .option("--output <file>", T.help.output)
  .option("--include-removed", T.help.includeRemoved)
  .action(
    (opts: { format: string; output?: string; includeRemoved?: boolean }, command: Command) => {
      const rt = runtime(command);
      const rows = placeRows(rt.db, rt.team.id, Boolean(opts.includeRemoved));
      const text = opts.format === "json" ? `${JSON.stringify(rows, null, 2)}\n` : toCsv(rows);
      if (!opts.output) return void process.stdout.write(text);
      writeFileSync(opts.output, text, "utf8");
      console.log(T.place.exported(rows.length, opts.output));
    },
  );
/** The most places `add_places` takes at once. */
const LOAD_BATCH = 500;

place
  .command("load <file>")
  .description(T.help.placeLoad)
  .option("--dry-run", T.help.dryRun)
  .action(async (file: string, opts: { dryRun?: boolean }, command: Command) => {
    const rt = toolRuntime(command);
    let items: LoadItem[];
    try {
      items = loadItems(parsePlaceFile(readFileSync(file, "utf8")));
    } catch (e) {
      throw new CliError(T.place.fileUnreadable((e as Error).message));
    }
    let added = 0;
    const skipped: string[] = [];
    const failed: string[] = [];
    const valid: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    for (const it of items) {
      if (it.removed && !it.error) {
        skipped.push(T.place.loadRemoved(it.name));
        continue;
      }
      // check each row here, so one bad row does not reject the file
      const parsed = it.input ? addPlaceInput.safeParse(it.input) : null;
      const error = it.error ?? (parsed?.error && z.prettifyError(parsed.error));
      if (error) failed.push(T.place.loadLineError(it.line, it.name, error));
      else if (seen.has(nameKey(it.name))) skipped.push(T.place.loadExists(it.name));
      else {
        seen.add(nameKey(it.name));
        valid.push(it.input!);
      }
    }
    for (let i = 0; i < valid.length; i += LOAD_BATCH) {
      const batch = { places: valid.slice(i, i + LOAD_BATCH), dry_run: Boolean(opts.dryRun) };
      let r = await rt.invoke("add_places", batch);
      let result = r.status === "ok" ? r.result : null;
      if (r.status === "needs_confirmation") {
        // naming the file is the confirmation; --dry-run is the preview
        r = await rt.invoke("confirm", { token: r.token });
        result = r.status === "ok" ? (r.result as { result: unknown }).result : null;
      }
      const done = result as { added: number; skipped: string[] };
      added += done.added;
      skipped.push(...done.skipped.map((name) => T.place.loadExists(name)));
    }
    if (rt.json)
      return console.log(JSON.stringify({ added, skipped, failed, dryRun: Boolean(opts.dryRun) }));
    console.log(T.place.loadSummary(Boolean(opts.dryRun), added, skipped.length, failed.length));
    for (const x of skipped) console.log(T.place.loadSkipped(x));
    for (const x of failed) console.log(`  ⚠️  ${x}`);
    if (failed.length) process.exitCode = 1;
  });
place
  .command("purge <place>")
  .description(T.help.placePurge)
  .action(async (query: string, _o: unknown, command: Command) => {
    const rt = runtime(command);
    if (rt.ctx.actor.role !== "admin") throw new CliError(T.place.purgeAdminOnly);
    const placeId = await resolvePlace(rt, query, true);
    const row = rt.db.select().from(places).where(eq(places.id, placeId)).get()!;
    const n = purgeCounts(rt.db, placeId);
    console.log(T.place.purgeWarn(row.name, n.visits + n.memberVisits, n.feedback, n.bans));
    if (!row.removedAt) console.log(T.place.purgeHint);
    if (!rt.yes) {
      if (!interactive()) throw new CliError(T.needsYes, 2);
      if ((await ask(T.place.purgeAsk(row.name))) !== row.name) {
        console.log(T.cancelled);
        return;
      }
    }
    purgePlace(rt.db, rt.team.id, placeId);
    console.log(T.place.purged(row.name));
  });

// ── bans ──────────────────────────────────────────────────────────────────────
const ban = program.command("ban").description(T.help.ban);
toolCommand(ban, "add <place>", "ban_place", {
  description: T.help.banAdd,
  omit: ["place_id"],
  build: placeArg,
});
toolCommand(ban, "list", "list_bans", { description: T.help.banList });
toolCommand(ban, "remove <place>", "unban_place", {
  description: T.help.banRemove,
  omit: ["place_id"],
  build: placeArg,
});

// ── recommendation and today ──────────────────────────────────────────────────
toolCommand(program, "rec", "recommend", { description: T.help.rec });
const today = program.command("today").description(T.help.today);
toolCommand(today, "show", "get_today", { description: T.help.todayShow, isDefault: true });
toolCommand(today, "open", "open_today", { description: T.help.todayOpen });
toolCommand(today, "reroll", "reroll_today", { description: T.help.todayReroll });
toolCommand(program, "pick <place>", "confirm_choice", {
  description: T.help.pick,
  omit: ["place_id"],
  build: placeArg,
});
toolCommand(program, "skip", "skip_today", { description: T.help.skip });
toolCommand(program, "explain <place>", "explain_recommendation", {
  description: T.help.explain,
  omit: ["place_id"],
  build: placeArg,
});

// ── visits and feedback ───────────────────────────────────────────────────────
toolCommand(program, "visit <place>", "report_visit", {
  description: T.help.visit,
  omit: ["place_id"],
  build: placeArg,
});
const fb = program.command("feedback").description(T.help.feedback);
toolCommand(fb, "add <place>", "submit_feedback", {
  description: T.help.feedbackAdd,
  isDefault: true,
  omit: ["place_id", "aspects"],
  extend: (c) => c.option("--tag <tags>", T.help.tags(Object.keys(TAGS).join(", "))),
  build: async (rt, args, opts) => {
    const aspects = String(opts.tag ?? "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean)
      .map((t) => {
        const a = tagToAspect(t);
        if (!a) throw new CliError(T.unknownTag(t, Object.keys(TAGS).join(", ")));
        return a;
      });
    return { ...(aspects.length ? { aspects } : {}), ...(await placeArg(rt, args)) };
  },
});
toolCommand(fb, "list", "get_team_feedback", { description: T.help.feedbackList });
toolCommand(fb, "pending", "get_pending_feedback", { description: T.help.feedbackPending });
toolCommand(fb, "decline", "decline_feedback", {
  description: T.help.feedbackDecline,
});
toolCommand(program, "history", "get_history", { description: T.help.history });
toolCommand(program, "stats", "get_stats", {
  description: T.help.stats,
  omit: ["place_id"],
  extend: (c) => c.option("--place <place>", T.help.statsPlace),
  build: async (rt, _args, opts) =>
    opts.place ? { scope: "place", place_id: await resolvePlace(rt, opts.place, true) } : {},
});

// ── settings ──────────────────────────────────────────────────────────────────
const settings = program.command("settings").description(T.help.settings);
toolCommand(settings, "show", "get_settings", { description: T.help.settingsShow });
toolCommand(settings, "set <key> <value>", "update_settings", {
  description: T.help.settingsSet,
  omit: ["patch"],
  build: (_rt, args) => ({
    patch: keyValueToPatch(args[0]!, parseSettingValue(args[0]!, args[1]!)),
  }),
});

// ── history of changes ────────────────────────────────────────────────────────
toolCommand(program, "undo [eventId]", "undo", {
  description: T.help.undo,
  omit: ["event_id"],
  build: (_rt, args) => (args[0] ? { event_id: Number(args[0]) } : {}),
});
program
  .command("log")
  .description(T.help.log)
  .option("--limit <n>", T.help.logLimit, Number, 20)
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
          e.undoneAt ? T.log.undone : e.undo ? "" : "-",
        ]),
        T.log.columns,
      ),
    );
  });

// ── simulator (tuning, DESIGN.md 4.10) ───────────────────────────────────────
program
  .command("simulate")
  .description(T.help.simulate)
  .option("--days <n>", T.help.simDays, Number, 60)
  .option("--users <n>", T.help.simUsers, Number, 4)
  .option("--seed <n>", T.help.simSeed, Number, 1)
  .option("--runs <n>", T.help.simRuns, Number, 3)
  .option("--places <n>", T.help.simPlaces, Number, 25)
  .option("--count <n>", T.help.simCount, Number, 3)
  .option("--real-places", T.help.simRealPlaces)
  .option("--params <file>", T.help.simParams)
  .option("--vary <key=v1,v2>", T.help.simVary)
  .option("--report <file>", T.help.simReport)
  .action(
    (
      opts: {
        days: number;
        users: number;
        seed: number;
        runs: number;
        places: number;
        count: number;
        realPlaces?: boolean;
        params?: string;
        vary?: string;
        report?: string;
      },
      command: Command,
    ) => {
      const g = globals(command);
      let base: AlgoParams = { ...DEFAULT_PARAMS };
      let realPlaces: CorePlace[] | undefined;
      if (opts.realPlaces) {
        const rt = runtime(command);
        const input = buildScoreInput(rt.db, rt.team, todayIn(rt.team.timezone), []);
        realPlaces = input.places;
        base = { ...input.params };
        if (input.places.length < 3) throw new CliError(T.simulate.needPlaces);
      }
      try {
        if (opts.params) base = { ...base, ...parseParams(readFileSync(opts.params, "utf8")) };
      } catch (e) {
        throw new CliError(T.simulate.paramsUnreadable((e as Error).message));
      }
      const variants: { label: string; params: AlgoParams }[] = [];
      if (opts.vary) {
        const m = /^(\w+)=(.+)$/.exec(opts.vary);
        if (!m || !(m[1]! in DEFAULT_PARAMS))
          throw new CliError(T.simulate.badVary(Object.keys(DEFAULT_PARAMS).join(", ")));
        for (const v of m[2]!.split(",")) {
          const n = Number(v);
          if (!Number.isFinite(n)) throw new CliError(T.simulate.notNumber(v));
          variants.push({ label: `${m[1]}=${n}`, params: { ...base, [m[1]!]: n } });
        }
      } else variants.push({ label: T.simulate.current, params: base });

      const results = variants.map((v) => {
        const runs = Array.from({ length: Math.max(1, opts.runs) }, (_, i) =>
          simulate({
            days: opts.days,
            users: opts.users,
            seed: opts.seed + i,
            params: v.params,
            places: realPlaces,
            placeCount: opts.places,
            count: opts.count,
          }),
        );
        return { label: v.label, metrics: averageMetrics(runs.map((r) => r.metrics)), runs };
      });

      if (g.json)
        return console.log(
          JSON.stringify(
            results.map((r) => ({ label: r.label, metrics: r.metrics })),
            null,
            2,
          ),
        );
      console.log(
        T.simulate.header(
          opts.days,
          opts.users,
          realPlaces?.length ?? opts.places,
          Boolean(realPlaces),
          opts.seed,
          Math.max(1, opts.runs),
        ),
      );
      console.log(
        table(
          METRIC_LABELS.map(([k, label]) => [
            label,
            ...results.map((r) => formatMetric(k, r.metrics[k])),
          ]),
          [T.simulate.metric, ...results.map((r) => r.label)],
        ),
      );
      if (opts.report) {
        writeFileSync(
          opts.report,
          htmlReport({
            title: T.simulate.reportTitle,
            variants: results,
            sample: results[0]!.runs[0]!,
          }),
          "utf8",
        );
        console.log(T.simulate.reportSaved(opts.report));
      }
    },
  );

// ── tools (debugging, MCP parity) ─────────────────────────────────────────────
program
  .command("tools")
  .description(T.help.tools)
  .action((_o: unknown, command: Command) => {
    if (globals(command).json) return console.log(JSON.stringify(registry.schemas(), null, 2));
    console.log(
      table(
        registry.list().map((t) => [t.name, t.effect, t.description.split(". ")[0]!]),
        T.toolColumns,
      ),
    );
  });
program
  .command("tool <name> [input]")
  .description(T.help.tool)
  .action(async (name: string, input: string | undefined, _o: unknown, command: Command) => {
    const rt = toolRuntime(command);
    let parsed: Record<string, unknown> = {};
    if (input) {
      try {
        parsed = JSON.parse(input);
      } catch {
        throw new CliError(T.toolInputJson);
      }
    }
    await execute(rt, name, parsed);
  });

async function main() {
  // set last so subcommands keep rejecting stray arguments; the root reports unknown commands
  program.allowExcessArguments(true);
  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    if (err instanceof ToolError || err instanceof RemoteError) {
      console.error(T.error(err.message));
      process.exitCode = 1;
    } else if (err instanceof CliError) {
      console.error(err.message);
      process.exitCode = err.exitCode;
    } else {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    }
  } finally {
    await remote?.close();
  }
}

await main();
