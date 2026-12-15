import { and, desc, eq, isNotNull, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import { newToken } from "../domain/ids";
import { errors as E } from "../messages/errors";
import { summaries } from "../messages/tools";
import { confirmTokens, events } from "../store/schema";
import {
  defineTool,
  type Effect,
  type InvokeResult,
  ok,
  type ToolContext,
  type ToolDef,
  ToolError,
} from "./types";

const CONFIRM_TTL_MS = 10 * 60 * 1000;

/**
 * Single registry of every tool (DESIGN.md 7). Slack, MCP and CLI adapters all
 * call `invoke`, which validates input, checks roles, handles two-step
 * confirmation and writes the event log used by `undo`.
 */
export type ExecutedListener = (e: {
  tool: string;
  teamId: string;
  source: string;
  result: unknown;
}) => void;

export interface ToolSchema {
  name: string;
  description: string;
  effect: Effect;
  inputSchema: unknown;
}

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDef<any>>();
  private readonly listeners: ExecutedListener[] = [];
  private schemaCache: ToolSchema[] | null = null;

  constructor(defs: ToolDef<any>[]) {
    for (const def of [...defs, ...this.systemTools()]) {
      if (this.tools.has(def.name)) throw new Error(`duplicate tool: ${def.name}`);
      this.tools.set(def.name, def);
    }
  }

  /**
   * Called after every successful state-changing tool run, whatever the channel. Lets the Slack
   * adapter redraw today's card when feedback arrives from MCP, for example. Returns an unsubscribe.
   */
  onExecuted(fn: ExecutedListener): () => void {
    this.listeners.push(fn);
    return () => {
      const i = this.listeners.indexOf(fn);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  list(): ToolDef<any>[] {
    return [...this.tools.values()];
  }

  get(name: string): ToolDef<any> {
    const def = this.tools.get(name);
    if (!def) throw new ToolError("not_found", E.unknownTool(name));
    return def;
  }

  /** JSON Schema of each tool, as given to LLMs and MCP clients. Built once: tools never change. */
  schemas(): ToolSchema[] {
    this.schemaCache ??= this.list().map((t) => ({
      name: t.name,
      description: t.description,
      effect: t.effect,
      inputSchema: z.toJSONSchema(t.input, { io: "input" }),
    }));
    return this.schemaCache;
  }

  async invoke(name: string, rawInput: unknown, ctx: ToolContext): Promise<InvokeResult> {
    const def = this.get(name);
    const input = this.parse(def, rawInput);
    if (def.role === "admin" && ctx.actor.role !== "admin") {
      throw new ToolError("forbidden", E.adminOnlyTool(name));
    }
    const needsConfirm =
      typeof def.confirm === "function"
        ? def.confirm(input, ctx)
        : (def.confirm ?? def.effect === "destructive");
    if (needsConfirm) return this.requestConfirmation(def, input, ctx);
    return this.execute(def, input, ctx);
  }

  private parse(def: ToolDef<any>, rawInput: unknown): unknown {
    const parsed = def.input.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new ToolError("invalid_input", z.prettifyError(parsed.error), parsed.error.issues);
    }
    return parsed.data;
  }

  private async execute(
    def: ToolDef<any>,
    input: unknown,
    ctx: ToolContext,
  ): Promise<InvokeResult> {
    const out = await def.handler(ctx, input);
    // `confirm` only wraps another tool, whose own event is logged by the nested execute
    if (def.effect === "read" || def.name === "confirm")
      return { status: "ok", result: out.result };
    const row = ctx.db
      .insert(events)
      .values({
        teamId: ctx.actor.teamId,
        actorId: ctx.actor.memberId,
        tool: def.name,
        input: input ?? {},
        result: out.result ?? null,
        undo: out.undo ?? null,
        source: ctx.source,
        rawText: ctx.rawText ?? null,
        createdAt: ctx.now,
      })
      .returning({ id: events.id })
      .get();
    for (const fn of this.listeners) {
      try {
        fn({ tool: def.name, teamId: ctx.actor.teamId, source: ctx.source, result: out.result });
      } catch {
        // a listener must never fail the tool call
      }
    }
    return { status: "ok", result: out.result, eventId: row.id };
  }

  private requestConfirmation(def: ToolDef<any>, input: unknown, ctx: ToolContext): InvokeResult {
    const token = newToken();
    const expiresAt = new Date(ctx.now.getTime() + CONFIRM_TTL_MS);
    const summary = def.summarize?.(input, ctx) ?? summaries.fallback(def.name);
    ctx.db.delete(confirmTokens).where(lt(confirmTokens.expiresAt, ctx.now)).run();
    ctx.db
      .insert(confirmTokens)
      .values({
        token,
        teamId: ctx.actor.teamId,
        actorId: ctx.actor.memberId,
        tool: def.name,
        input: input ?? {},
        summary,
        expiresAt,
      })
      .run();
    return { status: "needs_confirmation", token, summary, expiresAt: expiresAt.toISOString() };
  }

  private systemTools(): ToolDef<any>[] {
    const confirm = defineTool({
      name: "confirm",
      description:
        "Executes an action that returned requires_confirmation, after the user explicitly agreed. " +
        "Never call this without asking the user first.",
      input: z.object({ token: z.string().describe("Token from the needs_confirmation result") }),
      effect: "write",
      handler: async (ctx, { token }) => {
        const row = ctx.db.select().from(confirmTokens).where(eq(confirmTokens.token, token)).get();
        if (!row || row.actorId !== ctx.actor.memberId || row.teamId !== ctx.actor.teamId) {
          throw new ToolError("not_found", E.confirmTokenInvalid);
        }
        ctx.db.delete(confirmTokens).where(eq(confirmTokens.token, token)).run();
        if (row.expiresAt.getTime() < ctx.now.getTime()) {
          throw new ToolError("conflict", E.confirmExpired);
        }
        const res = await this.execute(this.get(row.tool), row.input, ctx);
        return ok({ tool: row.tool, summary: row.summary, ...res });
      },
    });

    const undo = defineTool({
      name: "undo",
      description: "Reverts the caller's most recent change, or a specific event by id.",
      input: z.object({ event_id: z.number().int().optional() }),
      effect: "write",
      handler: (ctx, { event_id }) => {
        const base = and(
          eq(events.teamId, ctx.actor.teamId),
          isNull(events.undoneAt),
          isNotNull(events.undo),
        );
        const row =
          event_id !== undefined
            ? ctx.db
                .select()
                .from(events)
                .where(and(base, eq(events.id, event_id)))
                .get()
            : ctx.db
                .select()
                .from(events)
                .where(and(base, eq(events.actorId, ctx.actor.memberId)))
                .orderBy(desc(events.id))
                .limit(1)
                .get();
        if (!row) throw new ToolError("not_found", E.nothingToUndo);
        if (row.actorId !== ctx.actor.memberId && ctx.actor.role !== "admin") {
          throw new ToolError("forbidden", E.undoOthersAdminOnly);
        }
        const def = this.get(row.tool);
        if (!def.undo) throw new ToolError("conflict", E.notUndoable(row.tool));
        ctx.db.transaction(() => {
          def.undo!(ctx, row.undo);
          ctx.db.update(events).set({ undoneAt: ctx.now }).where(eq(events.id, row.id)).run();
        });
        return ok({ undoneEventId: row.id, tool: row.tool });
      },
    });

    return [confirm, undo];
  }
}
