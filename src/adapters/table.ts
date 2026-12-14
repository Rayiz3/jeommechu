import { common } from "../messages/common";

/** Plain-text tables for the CLI, Slack code blocks and MCP results. */

/** Display width: Hangul and other wide characters count as 2 columns. */
export function strWidth(s: string): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    w +=
      (c >= 0x1100 && c <= 0x115f) ||
      (c >= 0x2e80 && c <= 0xa4cf) ||
      (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xff00 && c <= 0xff60)
        ? 2
        : 1;
  }
  return w;
}

function pad(s: string, width: number): string {
  return s + " ".repeat(Math.max(0, width - strWidth(s)));
}

export function table(rows: string[][], header: readonly string[]): string {
  if (rows.length === 0) return common.none;
  const all = [header, ...rows];
  const widths = header.map((_, i) => Math.max(...all.map((r) => strWidth(r[i] ?? ""))));
  return all
    .map((r) =>
      r
        .map((c, i) => pad(c ?? "", widths[i]!))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}
