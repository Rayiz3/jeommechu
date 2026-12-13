import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";

const configSchema = z.object({
  dbPath: z.string(),
  team: z.string(),
  user: z.string(),
  /** Non-secret program settings (`jmc config set`). Secrets live in the keychain (keys.ts). */
  settings: z.record(z.string(), z.string()).default({}),
});
export type Config = z.infer<typeof configSchema>;

export function jmcHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.JMC_HOME ?? join(homedir(), ".jmc");
}

export function configPath(override?: string): string {
  return override ?? join(jmcHome(), "config.json");
}

export function loadConfig(path = configPath()): Config | null {
  if (!existsSync(path)) return null;
  return configSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

export function saveConfig(config: z.input<typeof configSchema>, path = configPath()): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}
