import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";

const configSchema = z.object({
  // absent on a PC that only talks to a remote server (`jmc config set remote.server …`)
  dbPath: z.string().optional(),
  team: z.string().optional(),
  user: z.string().optional(),
  /** Non-secret program settings (`jmc config set`). Secrets live in the keychain (keys.ts). */
  settings: z.record(z.string(), z.string()).default({}),
});
export type Config = z.infer<typeof configSchema>;
/** A config made by `jmc init`: this PC has the database. */
export type LocalConfig = Config & { dbPath: string; team: string; user: string };

export function isLocal(c: Config | null): c is LocalConfig {
  return Boolean(c?.dbPath && c.team && c.user);
}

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
