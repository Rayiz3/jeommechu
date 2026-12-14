import * as clack from "@clack/prompts";
import type { Prompter } from "./setup";

/** Thrown when the user cancels a prompt (Ctrl+C or Esc). */
export class PromptCancelled extends Error {
  constructor() {
    super("취소했어요.");
    this.name = "PromptCancelled";
  }
}

/** Questions in setup.ts are written for a plain line prompt; clack draws its own separator. */
const label = (q: string) => q.replace(/[:：]\s*$/, "").trim();

function answer<T>(v: T): Exclude<T, symbol> {
  if (clack.isCancel(v)) throw new PromptCancelled();
  return v as Exclude<T, symbol>;
}

/** Reads a secret without echoing it. Empty when skipped. */
export async function askSecretClack(question: string): Promise<string> {
  return answer(await clack.password({ message: label(question), mask: "•" })) ?? "";
}

/** Interactive prompts for `jmc init` (DESIGN.md 9.1, 11.1: @clack/prompts). */
export const clackPrompter: Prompter = {
  async text(question, o = {}) {
    const v = answer(
      await clack.text({
        message: label(question),
        placeholder: o.default,
        defaultValue: o.default,
        validate: (s) =>
          !s?.trim() && o.default === undefined && !o.optional ? "값을 입력해 주세요." : undefined,
      }),
    );
    return (v ?? "").trim() || o.default || "";
  },
  secret: (question) => askSecretClack(question),
  async select<T extends string>(question: string, choices: { value: T; label: string }[]) {
    const options = choices.map((c) => ({ value: c.value, label: c.label })) as clack.Option<T>[];
    return answer(await clack.select<T>({ message: label(question), options }));
  },
  async confirm(question, def = false) {
    return answer(
      await clack.confirm({
        message: label(question),
        initialValue: def,
        active: "네",
        inactive: "아니요",
      }),
    );
  },
};
