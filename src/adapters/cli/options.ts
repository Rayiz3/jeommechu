import { type Command, InvalidArgumentError, Option } from "commander";
import type { z } from "zod";
import { cli } from "../../messages/cli";

/**
 * Generates CLI options from a tool's zod input schema (DESIGN.md 9.1), so a
 * tool and its command share one definition. Flat fields only: strings,
 * numbers, booleans, enums and arrays of those. Nested objects are skipped.
 */

type Def = {
  type: string;
  innerType?: z.ZodType;
  element?: z.ZodType;
  entries?: Record<string, string>;
};

function def(s: z.ZodType): Def {
  return (s as any)._zod.def as Def;
}

function unwrap(s: z.ZodType): z.ZodType {
  let cur = s;
  for (
    let d = def(cur);
    ["optional", "default", "nullable", "prefault", "readonly"].includes(d.type);
    d = def(cur)
  ) {
    cur = d.innerType!;
  }
  return cur;
}

export function kebab(field: string): string {
  return field
    .replace(/_/g, "-")
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .toLowerCase();
}

function parseNumber(v: string): number {
  const n = Number(v);
  if (Number.isNaN(n)) throw new InvalidArgumentError(cli.options.notNumber);
  return n;
}

/**
 * Korean help text for generated options. Schema descriptions are written in English for LLMs and
 * MCP clients; the CLI shows these instead. `tool.field` entries override `field` entries.
 */
const LABELS: Record<string, string> = cli.options.labels;

export function labelOf(tool: string | undefined, field: string, fallback: string): string {
  return (tool && LABELS[`${tool}.${field}`]) ?? LABELS[field] ?? fallback;
}

export interface FieldOption {
  field: string;
  attr: string;
}

export function shapeOf(schema: z.ZodType): Record<string, z.ZodType> {
  const d = (schema as any)._zod.def;
  return d.type === "object" ? d.shape : {};
}

export function addSchemaOptions(
  cmd: Command,
  schema: z.ZodType,
  omit: readonly string[] = [],
  tool?: string,
): FieldOption[] {
  const out: FieldOption[] = [];
  for (const [field, raw] of Object.entries(shapeOf(schema))) {
    if (omit.includes(field)) continue;
    const base = unwrap(raw);
    const d = def(base);
    const flag = `--${kebab(field)}`;
    const desc = labelOf(tool, field, (raw as any).description ?? (base as any).description ?? "");
    let opt: Option;
    if (d.type === "string") opt = new Option(`${flag} <value>`, desc);
    else if (d.type === "number") opt = new Option(`${flag} <n>`, desc).argParser(parseNumber);
    else if (d.type === "boolean") opt = new Option(flag, desc);
    else if (d.type === "enum")
      opt = new Option(`${flag} <value>`, desc).choices(Object.values(d.entries!));
    else if (d.type === "array") {
      const el = def(unwrap(d.element!));
      if (el.type !== "string" && el.type !== "enum") continue;
      opt = new Option(`${flag} <list>`, cli.options.list(desc)).argParser((v: string) =>
        v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      );
    } else continue;
    cmd.addOption(opt);
    out.push({ field, attr: opt.attributeName() });
  }
  return out;
}

export function collectSchemaOptions(
  fields: FieldOption[],
  opts: Record<string, unknown>,
): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  for (const { field, attr } of fields) if (opts[attr] !== undefined) input[field] = opts[attr];
  return input;
}
