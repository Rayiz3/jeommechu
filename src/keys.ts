import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Entry } from "@napi-rs/keyring";
import { configPath, jmcHome, loadConfig, saveConfig } from "./config";

/**
 * Program settings and secrets (DESIGN.md 12.3).
 * Precedence: CLI option > environment variable > stored value.
 * Secrets go to the OS keychain, or to a 0600 file where no keychain exists (servers, Docker).
 * Everything is exposed to the rest of the program as environment-variable names, so a stored
 * key and an exported one behave the same.
 */

export interface KeyDef {
  key: string;
  env: string;
  secret: boolean;
  description: string;
  choices?: readonly string[];
}

export const KEYS: readonly KeyDef[] = [
  {
    key: "llm.provider",
    env: "JMC_LLM_PROVIDER",
    secret: false,
    description: "LLM 공급자",
    choices: ["anthropic", "openai", "ollama", "none"],
  },
  { key: "llm.model", env: "JMC_LLM_MODEL", secret: false, description: "LLM 모델 이름" },
  {
    key: "llm.two_stage",
    env: "JMC_LLM_TWO_STAGE",
    secret: false,
    description: "2단계 파싱 (auto면 Ollama에서만)",
    choices: ["auto", "on", "off"],
  },
  {
    key: "anthropic.api_key",
    env: "ANTHROPIC_API_KEY",
    secret: true,
    description: "Anthropic API 키",
  },
  { key: "openai.api_key", env: "OPENAI_API_KEY", secret: true, description: "OpenAI API 키" },
  {
    key: "ollama.host",
    env: "OLLAMA_HOST",
    secret: false,
    description: "Ollama 주소 (기본 http://localhost:11434)",
  },
  {
    key: "ollama.num_ctx",
    env: "JMC_OLLAMA_NUM_CTX",
    secret: false,
    description: "Ollama 컨텍스트 길이 (기본 8192)",
  },
  {
    key: "ollama.keep_alive",
    env: "JMC_OLLAMA_KEEP_ALIVE",
    secret: false,
    description: "Ollama 모델 유지 시간 (기본 5m)",
  },
  {
    key: "kakao.api_key",
    env: "KAKAO_REST_API_KEY",
    secret: true,
    description: "카카오 REST API 키",
  },
  {
    key: "slack.bot_token",
    env: "SLACK_BOT_TOKEN",
    secret: true,
    description: "Slack 봇 토큰 (xoxb-)",
  },
  {
    key: "slack.app_token",
    env: "SLACK_APP_TOKEN",
    secret: true,
    description: "Slack 앱 토큰 (xapp-)",
  },
];

export function keyDef(key: string): KeyDef {
  const def = KEYS.find((k) => k.key === key);
  if (!def)
    throw new Error(
      `알 수 없는 설정 키예요: ${key}\n가능한 키: ${KEYS.map((k) => k.key).join(", ")}`,
    );
  return def;
}

// ── secret stores ────────────────────────────────────────────────────────────

export interface SecretStore {
  kind: "keychain" | "file";
  get(key: string): string | null;
  set(key: string, value: string): void;
  delete(key: string): void;
}

/** One keychain namespace per JMC_HOME, so test homes never touch the real entries. */
function keychainService(env: NodeJS.ProcessEnv): string {
  if (!env.JMC_HOME) return "jmc";
  return `jmc:${createHash("sha1").update(jmcHome(env)).digest("hex").slice(0, 8)}`;
}

export function keychainStore(env: NodeJS.ProcessEnv = process.env): SecretStore | null {
  const service = keychainService(env);
  try {
    new Entry(service, "__probe__").getPassword();
  } catch {
    return null;
  }
  return {
    kind: "keychain",
    get: (key) => {
      try {
        return new Entry(service, key).getPassword() ?? null;
      } catch {
        return null;
      }
    },
    set: (key, value) => new Entry(service, key).setPassword(value),
    delete: (key) => {
      try {
        new Entry(service, key).deletePassword();
      } catch {
        // already absent
      }
    },
  };
}

export function fileStore(path = join(jmcHome(), "secrets.json")): SecretStore {
  const read = (): Record<string, string> =>
    existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  const write = (data: Record<string, string>) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(path, 0o600);
    } catch {
      // Windows ignores POSIX modes; the file stays in the user's profile
    }
  };
  return {
    kind: "file",
    get: (key) => read()[key] ?? null,
    set: (key, value) => write({ ...read(), [key]: value }),
    delete: (key) => {
      const data = read();
      delete data[key];
      write(data);
    },
  };
}

/** `JMC_SECRET_STORE=file` forces the file store; otherwise the keychain when available. */
export function defaultSecretStore(env: NodeJS.ProcessEnv = process.env): SecretStore {
  if (env.JMC_SECRET_STORE === "file") return fileStore(join(jmcHome(env), "secrets.json"));
  return keychainStore(env) ?? fileStore(join(jmcHome(env), "secrets.json"));
}

// ── settings ─────────────────────────────────────────────────────────────────

export type ValueSource = "cli" | "env" | "keychain" | "file" | "config";

export class Settings {
  constructor(
    private readonly cfgPath = configPath(),
    private readonly secrets: SecretStore = defaultSecretStore(),
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  get secretStoreKind(): SecretStore["kind"] {
    return this.secrets.kind;
  }

  private stored(def: KeyDef): { value: string; source: ValueSource } | null {
    if (def.secret) {
      const v = this.secrets.get(def.key);
      return v ? { value: v, source: this.secrets.kind } : null;
    }
    const v = loadConfig(this.cfgPath)?.settings?.[def.key];
    return v ? { value: v, source: "config" } : null;
  }

  get(key: string): { value: string; source: ValueSource } | null {
    const def = keyDef(key);
    const fromEnv = this.env[def.env];
    if (fromEnv) return { value: fromEnv, source: "env" };
    return this.stored(def);
  }

  set(key: string, value: string): ValueSource {
    const def = keyDef(key);
    if (def.choices && !def.choices.includes(value))
      throw new Error(`${key}는 ${def.choices.join(" | ")} 중 하나예요.`);
    if (def.secret) {
      this.secrets.set(key, value);
      return this.secrets.kind;
    }
    const cfg = loadConfig(this.cfgPath);
    if (!cfg)
      throw new Error("설정이 없어요. 먼저 `jmc init --team <팀> --user <이름>`을 실행하세요.");
    saveConfig({ ...cfg, settings: { ...cfg.settings, [key]: value } }, this.cfgPath);
    return "config";
  }

  unset(key: string): void {
    const def = keyDef(key);
    if (def.secret) {
      this.secrets.delete(key);
      return;
    }
    const cfg = loadConfig(this.cfgPath);
    if (!cfg?.settings?.[key]) return;
    const { [key]: _removed, ...rest } = cfg.settings;
    saveConfig({ ...cfg, settings: rest }, this.cfgPath);
  }

  /** Stored values under their env names, overlaid by the real environment, then CLI overrides. */
  effectiveEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
    const out: NodeJS.ProcessEnv = {};
    for (const def of KEYS) {
      const s = this.stored(def);
      if (s) out[def.env] = s.value;
    }
    for (const [k, v] of Object.entries(this.env)) if (v) out[k] = v;
    for (const [k, v] of Object.entries(overrides)) if (v) out[k] = v;
    return out;
  }
}

export function mask(value: string): string {
  return value.length <= 8 ? "••••" : `${value.slice(0, 4)}…${value.slice(-4)}`;
}
