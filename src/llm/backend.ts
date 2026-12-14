import {
  generateObject,
  generateText,
  jsonSchema,
  type LanguageModel,
  type ToolSet,
  tool,
} from "ai";
import { errors as E } from "../messages/errors";
import type { ToolCall } from "./rules";

/**
 * The two things the parser asks of a model: pick tools (tool use) or fill a JSON schema.
 * Cloud providers go through the AI SDK; Ollama uses its native API, which is the only way to set
 * `num_ctx`, `keep_alive` and schema-constrained `format` (DESIGN.md 12.5).
 */

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: unknown;
}

export interface LlmBackend {
  toolCall(o: {
    system: string;
    prompt: string;
    tools: ToolSpec[];
    signal?: AbortSignal;
  }): Promise<{ calls: ToolCall[]; text: string }>;
  json(o: {
    system: string;
    prompt: string;
    schema: unknown;
    signal?: AbortSignal;
  }): Promise<unknown>;
}

/** Drops JSON Schema keys that some backends reject (`$schema`). */
export function cleanSchema(schema: unknown): Record<string, unknown> {
  const { $schema: _drop, ...rest } = (schema ?? {}) as Record<string, unknown>;
  return { type: "object", ...rest };
}

const timeout = (signal?: AbortSignal) => signal ?? AbortSignal.timeout(60_000);

export function aiSdkBackend(model: LanguageModel): LlmBackend {
  return {
    async toolCall({ system, prompt, tools, signal }) {
      const set: ToolSet = Object.fromEntries(
        tools.map((t) => [
          t.name,
          tool({
            description: t.description,
            inputSchema: jsonSchema(cleanSchema(t.inputSchema) as any),
          }),
        ]),
      );
      const res = await generateText({
        model,
        system,
        prompt,
        tools: set,
        toolChoice: "auto",
        maxRetries: 1,
        abortSignal: timeout(signal),
      });
      return {
        calls: res.toolCalls.map((c) => ({
          name: c.toolName,
          input: (c.input ?? {}) as Record<string, unknown>,
        })),
        text: res.text.trim(),
      };
    },
    async json({ system, prompt, schema, signal }) {
      const res = await generateObject({
        model,
        system,
        prompt,
        schema: jsonSchema(cleanSchema(schema) as any),
        maxRetries: 1,
        abortSignal: timeout(signal),
      });
      return res.object;
    },
  };
}

export interface OllamaOptions {
  host: string;
  model: string;
  /** Context window. Ollama's default is small and silently truncates the prompt. */
  numCtx: number;
  /** How long the model stays in VRAM after a call, e.g. "5m". */
  keepAlive: string;
  fetch?: typeof fetch;
}

interface OllamaChatResponse {
  message?: {
    content?: string;
    tool_calls?: { function: { name: string; arguments: Record<string, unknown> | string } }[];
  };
  error?: string;
}

export function ollamaBackend(o: OllamaOptions): LlmBackend {
  const doFetch = o.fetch ?? fetch;
  const chat = async (body: Record<string, unknown>, signal?: AbortSignal) => {
    const url = `${o.host.replace(/\/$/, "")}/api/chat`;
    const res = await doFetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: o.model,
        stream: false,
        keep_alive: o.keepAlive,
        options: { num_ctx: o.numCtx, temperature: 0 },
        ...body,
      }),
      signal: timeout(signal),
    }).catch((e: Error) => {
      throw new Error(E.ollamaUnreachable(o.host, e.message));
    });
    const data = (await res.json()) as OllamaChatResponse;
    if (!res.ok || data.error) throw new Error(`Ollama: ${data.error ?? res.status}`);
    return data;
  };
  const messages = (system: string, prompt: string) => [
    { role: "system", content: system },
    { role: "user", content: prompt },
  ];
  return {
    async toolCall({ system, prompt, tools, signal }) {
      const data = await chat(
        {
          messages: messages(system, prompt),
          tools: tools.map((t) => ({
            type: "function",
            function: {
              name: t.name,
              description: t.description,
              parameters: cleanSchema(t.inputSchema),
            },
          })),
        },
        signal,
      );
      return {
        calls: (data.message?.tool_calls ?? []).map((c) => ({
          name: c.function.name,
          input:
            typeof c.function.arguments === "string"
              ? JSON.parse(c.function.arguments)
              : (c.function.arguments ?? {}),
        })),
        text: (data.message?.content ?? "").trim(),
      };
    },
    async json({ system, prompt, schema, signal }) {
      // `format` constrains decoding to the schema: small models stay inside it
      const data = await chat(
        { messages: messages(system, prompt), format: cleanSchema(schema) },
        signal,
      );
      return JSON.parse(data.message?.content || "{}");
    },
  };
}
