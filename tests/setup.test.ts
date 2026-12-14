import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Prompter, runSetup } from "../src/adapters/cli/setup";
import { loadConfig } from "../src/config";
import { fileStore, Settings } from "../src/keys";
import { findTeam } from "../src/services/admin";
import { closeDb, openDb } from "../src/store/db";

let dir: string;
let cfgPath: string;
let settings: Settings;
let lines: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "jmc-setup-"));
  cfgPath = join(dir, "config.json");
  settings = new Settings(cfgPath, fileStore(join(dir, "secrets.json")), {});
  lines = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Answers questions in order; each answer is matched against the question to catch drift. */
function scripted(answers: [RegExp, string | boolean][]): Prompter {
  const next = (q: string) => {
    const a = answers.shift();
    if (!a) throw new Error(`no answer for: ${q}`);
    if (!a[0].test(q)) throw new Error(`expected ${a[0]} but was asked: ${q}`);
    return a[1];
  };
  return {
    text: async (q, o) => {
      const v = String(next(q));
      return v || o?.default || "";
    },
    secret: async (q) => String(next(q)),
    select: async (q, choices) => {
      const v = String(next(q));
      if (!choices.some((c) => c.value === v)) throw new Error(`bad choice ${v}`);
      return v as never;
    },
    confirm: async (q) => Boolean(next(q)),
  };
}

const deps = (
  prompt: Prompter,
  checkRemote: (server: string, token: string) => Promise<string | null> = async () => null,
) => ({
  prompt,
  settings,
  cfgPath,
  home: dir,
  log: (l: string) => lines.push(l),
  checkRemote,
});

describe("first-run setup", () => {
  it("connects a teammate's PC to the team server", async () => {
    const tried: string[] = [];
    const prompt = scripted([
      [/어떻게 쓸까요/, "remote"],
      [/서버 주소/, "jmc.example.com"],
      [/서버 주소/, "https://jmc.example.com"],
      [/개인 토큰/, "abc"],
      [/개인 토큰/, "jmc_secret"],
      [/다시 입력/, true],
      [/서버 주소/, "https://jmc.example.com"],
      [/개인 토큰/, "jmc_right"],
    ]);
    await runSetup(
      deps(prompt, async (_s, token) => {
        tried.push(token);
        return token === "jmc_right" ? null : "토큰을 거부했어요";
      }),
    );
    expect(tried).toEqual(["jmc_secret", "jmc_right"]);
    expect(settings.get("remote.server")?.value).toBe("https://jmc.example.com");
    expect(settings.get("remote.token")).toMatchObject({ value: "jmc_right", source: "file" });
    expect(loadConfig(cfgPath)?.team).toBeUndefined(); // no local database
    expect(lines.join("\n")).toContain("jmc today");
  });

  it("makes this PC the team server, with LLM and Slack keys", async () => {
    const prompt = scripted([
      [/어떻게 쓸까요/, "server"],
      [/팀 이름/, "점심팀"],
      [/내 이름/, "민수"],
      [/시간대/, ""],
      [/LLM/, "anthropic"],
      [/API 키/, "<키>"],
      [/모델/, ""],
      [/카카오/, ""],
      [/팀 위치 주소/, ""],
      [/Slack 봇을 연결/, true],
      [/봇 토큰/, "xoxb-1"],
      [/앱 토큰/, ""],
      [/외부 접속 주소/, "http://jmc.example.com"],
      [/외부 접속 주소/, "https://jmc.example.com"],
    ]);
    await runSetup(deps(prompt));
    const cfg = loadConfig(cfgPath)!;
    expect(cfg).toMatchObject({ team: "점심팀", user: "민수" });
    const db = openDb(cfg.dbPath!);
    expect(findTeam(db, "점심팀")?.timezone).toBe("Asia/Seoul");
    closeDb(db);
    expect(settings.get("llm.provider")?.value).toBe("anthropic");
    expect(settings.get("llm.model")).toBeNull(); // default kept
    expect(settings.get("anthropic.api_key")?.value).toBe("<키>");
    expect(settings.get("slack.bot_token")?.value).toBe("xoxb-1");
    expect(settings.get("slack.app_token")).toBeNull();
    expect(settings.get("server.public_url")?.value).toBe("https://jmc.example.com");
    expect(lines.join("\n")).toContain("https여야");
    expect(lines.join("\n")).toContain("https://api.slack.com/apps?new_app=1&manifest_json=");
  });

  it("offers to open the Slack create-app link in a browser", async () => {
    const opened: string[] = [];
    const prompt = scripted([
      [/어떻게 쓸까요/, "server"],
      [/팀 이름/, "점심팀"],
      [/내 이름/, "민수"],
      [/시간대/, ""],
      [/LLM/, "none"],
      [/카카오/, ""],
      [/팀 위치 주소/, ""],
      [/Slack 봇을 연결/, true],
      [/브라우저에서/, true],
      [/봇 토큰/, ""],
      [/앱 토큰/, ""],
      [/외부 접속 주소/, ""],
    ]);
    await runSetup({
      ...deps(prompt),
      openUrl: (u) => {
        opened.push(u);
        return true;
      },
    });
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatch(/^https:\/\/api\.slack\.com\/apps\?new_app=1&manifest_json=/);
  });

  it("sets up a solo PC without Slack questions", async () => {
    const prompt = scripted([
      [/어떻게 쓸까요/, "solo"],
      [/팀 이름/, ""],
      [/내 이름/, "나"],
      [/시간대/, ""],
      [/LLM/, "none"],
      [/카카오/, ""],
      [/팀 위치 주소/, ""],
    ]);
    await runSetup(deps(prompt));
    expect(loadConfig(cfgPath)).toMatchObject({ team: "우리팀", user: "나" });
    expect(lines.join("\n")).toContain("jmc rec");
  });
});
