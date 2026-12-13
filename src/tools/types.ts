import type { z } from "zod";
import type { MapProvider } from "../providers/map/types";
import type { DB } from "../store/db";

export type Source = "cli" | "slack" | "mcp";
export type Role = "admin" | "member";

/** The member performing a call. Injected by the adapter, never a tool parameter (DESIGN.md 7.4). */
export interface Actor {
  memberId: string;
  teamId: string;
  role: Role;
  name: string;
}

export interface ToolContext {
  db: DB;
  actor: Actor;
  now: Date;
  source: Source;
  /** Original natural-language message, stored in the event log. */
  rawText?: string;
  map?: MapProvider | null;
}

export type Effect = "read" | "write" | "destructive";

export interface HandlerOutput<O> {
  result: O;
  /** Data passed back to `undo` when this event is reverted. */
  undo?: unknown;
}

export interface ToolDef<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  input: S;
  effect: Effect;
  role?: Role;
  /** Requires two-step confirmation. Defaults to true for destructive tools. */
  confirm?: boolean | ((input: z.output<S>, ctx: ToolContext) => boolean);
  /** One-line Korean summary shown when asking for confirmation. */
  summarize?: (input: z.output<S>, ctx: ToolContext) => string;
  handler: (
    ctx: ToolContext,
    input: z.output<S>,
  ) => HandlerOutput<unknown> | Promise<HandlerOutput<unknown>>;
  undo?: (ctx: ToolContext, data: any) => void;
}

export type ErrorCode =
  "invalid_input" | "not_found" | "forbidden" | "conflict" | "ambiguous" | "unavailable";

export class ToolError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ToolError";
  }
}

export type InvokeResult<O = unknown> =
  | { status: "ok"; result: O; eventId?: number }
  | { status: "needs_confirmation"; token: string; summary: string; expiresAt: string };

export function defineTool<S extends z.ZodType>(def: ToolDef<S>): ToolDef<S> {
  return def;
}

export function ok<O>(result: O, undo?: unknown): HandlerOutput<O> {
  return undo === undefined ? { result } : { result, undo };
}
