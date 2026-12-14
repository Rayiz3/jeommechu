import * as clack from "@clack/prompts";
import { cli } from "../../messages/cli";
import type { Prompter } from "./setup";

const P = cli.prompt;

/** Thrown when the user cancels a prompt (Ctrl+C or Esc). */
export class PromptCancelled extends Error {
  constructor() {
    super(P.cancelled);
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
          !s?.trim() && o.default === undefined && !o.optional ? P.required : undefined,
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
        active: P.yes,
        inactive: P.no,
      }),
    );
  },
};
