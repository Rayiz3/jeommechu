import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { aiSdkBackend, type LlmBackend, ollamaBackend } from "./backend";

/**
 * LLM selection (DESIGN.md 12.2): explicit provider > Anthropic key > OpenAI key > local Ollama > none.
 * Takes an environment so stored keys (keys.ts `effectiveEnv`) and CLI overrides apply the same way.
 */

export type LlmProviderName = "anthropic" | "openai" | "ollama";

export interface LlmConfig {
  provider: LlmProviderName;
  model: string;
  /** Where the choice came from, for `jmc doctor`. */
  via: string;
  /** Route first, then fill one tool's schema (DESIGN.md 6.1). Default: Ollama only. */
  twoStage: boolean;
}

export interface Llm extends LlmConfig {
  backend: LlmBackend;
}

export const DEFAULT_MODELS: Record<LlmProviderName, string> = {
  anthropic: "claude-haiku-5-5",
  openai: "gpt-5-mini",
  ollama: "qwen3:8b",
};

export const OLLAMA_DEFAULTS = { host: "http://localhost:11434", numCtx: 8192, keepAlive: "5m" };

type Env = Record<string, string | undefined>;

export const ollamaHost = (env: Env) =>
  (env.OLLAMA_HOST || OLLAMA_DEFAULTS.host).replace(/\/$/, "");

async function ollamaUp(env: Env, timeoutMs = 800): Promise<boolean> {
  try {
    const res = await fetch(`${ollamaHost(env)}/api/tags`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function twoStageFor(provider: LlmProviderName, env: Env): boolean {
  const v = env.JMC_LLM_TWO_STAGE?.toLowerCase();
  if (v === "on" || v === "true" || v === "1") return true;
  if (v === "off" || v === "false" || v === "0") return false;
  return provider === "ollama";
}

export async function detectLlm(env: Env = process.env): Promise<LlmConfig | null> {
  const model = env.JMC_LLM_MODEL || undefined;
  const pick = (provider: LlmProviderName, via: string): LlmConfig => ({
    provider,
    model: model ?? DEFAULT_MODELS[provider],
    via,
    twoStage: twoStageFor(provider, env),
  });
  const forced = env.JMC_LLM_PROVIDER?.toLowerCase();
  if (forced === "none" || forced === "off") return null;
  if (forced === "anthropic" || forced === "openai" || forced === "ollama")
    return pick(forced, "JMC_LLM_PROVIDER");
  if (env.ANTHROPIC_API_KEY) return pick("anthropic", "ANTHROPIC_API_KEY");
  if (env.OPENAI_API_KEY) return pick("openai", "OPENAI_API_KEY");
  if (await ollamaUp(env)) return pick("ollama", ollamaHost(env));
  return null;
}

export function createLlm(config: LlmConfig, env: Env = process.env): Llm {
  const backend = (() => {
    switch (config.provider) {
      case "anthropic":
        return aiSdkBackend(createAnthropic({ apiKey: env.ANTHROPIC_API_KEY })(config.model));
      case "openai":
        return aiSdkBackend(createOpenAI({ apiKey: env.OPENAI_API_KEY })(config.model));
      case "ollama":
        return ollamaBackend({
          host: ollamaHost(env),
          model: config.model,
          numCtx: Number(env.JMC_OLLAMA_NUM_CTX) || OLLAMA_DEFAULTS.numCtx,
          keepAlive: env.JMC_OLLAMA_KEEP_ALIVE || OLLAMA_DEFAULTS.keepAlive,
        });
    }
  })();
  return { ...config, backend };
}
