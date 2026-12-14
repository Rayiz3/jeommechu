import pino, { type Logger } from "pino";
import pretty from "pino-pretty";

/** Log levels the server modules use. */
export type LogLevel = "info" | "warn" | "error";

/**
 * Log sink passed into the Slack, scheduler and MCP HTTP modules. A plain `(msg) => void` still fits,
 * so tests can pass `() => {}`.
 */
export type Log = (msg: string, level?: LogLevel) => void;

/**
 * Server log (DESIGN.md 11.1: pino). On a terminal it prints readable lines; otherwise (Docker,
 * systemd) one JSON object per line. `JMC_LOG_LEVEL` sets the level (default info).
 */
export function createLogger(o: { pretty?: boolean; level?: string } = {}): Logger {
  const level = o.level ?? process.env.JMC_LOG_LEVEL ?? "info";
  const usePretty = o.pretty ?? Boolean(process.stdout.isTTY);
  if (!usePretty) return pino({ level, base: undefined });
  return pino(
    { level, base: undefined },
    pretty({ translateTime: "SYS:HH:MM:ss", ignore: "pid,hostname", sync: true }),
  );
}

export function logTo(logger: Logger): Log {
  return (msg, level = "info") => logger[level](msg);
}
