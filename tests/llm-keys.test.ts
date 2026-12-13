import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { saveConfig } from "../src/config";
import { fileStore, mask, Settings } from "../src/keys";
import { detectLlm, type LlmBackend, ollamaBackend, parseTwoStage } from "../src/llm";

describe("settings and secrets", () => {
  let dir: string;
  let cfg: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "jmc-keys-"));
    cfg = join(dir, "config.json");
    saveConfig({ dbPath: join(dir, "jmc.db"), team: "t", user: "u" }, cfg);
  });
  const make = (env: NodeJS.ProcessEnv = {}) =>
    new Settings(cfg, fileStore(join(dir, "secrets.json")), env);

  it("stores secrets in the secret store and the rest in config.json", () => {
    const st = make();
    expect(st.set("anthropic.api_key", "sk-ant-test-1234567890")).toBe("file");
    expect(st.set("llm.model", "claude-haiku-5-5")).toBe("config");
    expect(JSON.parse(readFileSync(cfg, "utf8")).settings).toEqual({
      "llm.model": "claude-haiku-5-5",
    });
    expect(readFileSync(cfg, "utf8")).not.toContain("sk-ant");
    expect(st.get("anthropic.api_key")).toEqual({
      value: "sk-ant-test-1234567890",
      source: "file",
    });
  });

  it("lets the environment override stored values, and CLI overrides win over both", () => {
    make().set("llm.provider", "openai");
    make().set("openai.api_key", "sk-stored");
    const st = make({ JMC_LLM_PROVIDER: "anthropic" });
    expect(st.get("llm.provider")).toEqual({ value: "anthropic", source: "env" });
    const env = st.effectiveEnv({ JMC_LLM_MODEL: "from-cli" });
    expect(env).toMatchObject({
      JMC_LLM_PROVIDER: "anthropic",
      OPENAI_API_KEY: "sk-stored",
      JMC_LLM_MODEL: "from-cli",
    });
  });

  it("validates choices, unsets, and masks", () => {
    const st = make();
    expect(() => st.set("llm.two_stage", "maybe")).toThrow(/auto \| on \| off/);
    expect(() => st.set("nope.key", "x")).toThrow(/알 수 없는 설정 키/);
    st.set("kakao.api_key", "kakao-secret-value");
    st.unset("kakao.api_key");
    expect(st.get("kakao.api_key")).toBeNull();
    expect(mask("sk-ant-api03-abcdefgh")).toBe("sk-a…efgh");
  });
});

describe("LLM selection", () => {
  it("uses two-stage parsing for Ollama by default, overridable", async () => {
    expect(await detectLlm({ JMC_LLM_PROVIDER: "ollama" })).toMatchObject({
      provider: "ollama",
      model: "qwen3:8b",
      twoStage: true,
    });
    expect(await detectLlm({ ANTHROPIC_API_KEY: "k" })).toMatchObject({
      provider: "anthropic",
      twoStage: false,
    });
    expect(
      await detectLlm({ ANTHROPIC_API_KEY: "k", JMC_LLM_TWO_STAGE: "on", JMC_LLM_MODEL: "m" }),
    ).toMatchObject({ model: "m", twoStage: true });
    expect(await detectLlm({ JMC_LLM_PROVIDER: "none", ANTHROPIC_API_KEY: "k" })).toBeNull();
  });
});

describe("Ollama backend", () => {
  const calls: any[] = [];
  const fakeFetch = (reply: object) =>
    (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(reply), { status: 200 });
    }) as unknown as typeof fetch;
  const opts = { host: "http://gpu:11434/", model: "qwen3:8b", numCtx: 8192, keepAlive: "10m" };

  it("sends num_ctx, keep_alive and tools to /api/chat, and reads tool calls", async () => {
    calls.length = 0;
    const b = ollamaBackend({
      ...opts,
      fetch: fakeFetch({
        message: { content: "", tool_calls: [{ function: { name: "skip_today", arguments: {} } }] },
      }),
    });
    const r = await b.toolCall({
      system: "s",
      prompt: "p",
      tools: [
        { name: "skip_today", description: "d", inputSchema: { $schema: "x", type: "object" } },
      ],
    });
    expect(r.calls).toEqual([{ name: "skip_today", input: {} }]);
    expect(calls[0].url).toBe("http://gpu:11434/api/chat");
    expect(calls[0].body).toMatchObject({
      model: "qwen3:8b",
      stream: false,
      keep_alive: "10m",
      options: { num_ctx: 8192 },
    });
    expect(calls[0].body.tools[0].function.parameters).toEqual({ type: "object" });
  });

  it("constrains JSON output with format", async () => {
    calls.length = 0;
    const b = ollamaBackend({
      ...opts,
      fetch: fakeFetch({ message: { content: '{"tools":[]}' } }),
    });
    const out = await b.json({
      system: "s",
      prompt: "p",
      schema: { $schema: "x", type: "object", properties: { tools: { type: "array" } } },
    });
    expect(out).toEqual({ tools: [] });
    expect(calls[0].body.format).toEqual({
      type: "object",
      properties: { tools: { type: "array" } },
    });
  });

  it("surfaces Ollama errors", async () => {
    const b = ollamaBackend({ ...opts, fetch: fakeFetch({ error: "model not found" }) });
    await expect(b.json({ system: "s", prompt: "p", schema: {} })).rejects.toThrow(
      /model not found/,
    );
  });
});

describe("two-stage parsing", () => {
  const tools = [
    {
      name: "ban_place",
      description: "Hides a place. More text.",
      inputSchema: { type: "object" },
    },
    { name: "submit_feedback", description: "Saves feedback.", inputSchema: { type: "object" } },
  ];
  const fake = (answers: unknown[]): LlmBackend & { prompts: string[] } => {
    const prompts: string[] = [];
    return {
      prompts,
      toolCall: async () => {
        throw new Error("not used");
      },
      json: async ({ prompt }) => {
        prompts.push(prompt);
        return answers.shift();
      },
    };
  };

  it("routes, then extracts each tool's input with that tool's schema", async () => {
    const b = fake([
      { tools: ["submit_feedback", "ban_place", "bogus", "ban_place"] },
      { place_id: "p1", rating: 2 },
      { place_id: "p1", days: 14 },
    ]);
    const r = await parseTwoStage(b, { text: "국밥 별로였어 2주 빼줘", context: "ctx", tools });
    expect(r).toEqual({
      stages: 2,
      text: "",
      calls: [
        { name: "submit_feedback", input: { place_id: "p1", rating: 2 } },
        { name: "ban_place", input: { place_id: "p1", days: 14 } },
      ],
    });
    expect(b.prompts[0]).toContain("- ban_place: Hides a place.");
    expect(b.prompts[0]).not.toContain("More text");
    expect(b.prompts[1]).toContain("[도구] submit_feedback");
  });

  it("returns the router's question when no tool fits", async () => {
    const r = await parseTwoStage(fake([{ tools: [], reply: "어떤 지점 말씀이세요?" }]), {
      text: "거기",
      context: "",
      tools,
    });
    expect(r).toEqual({ calls: [], text: "어떤 지점 말씀이세요?", stages: 2 });
  });
});
