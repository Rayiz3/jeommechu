/**
 * Everything JMC says to people, in one folder (DESIGN.md 5.6).
 *
 * To change wording, edit the file for where the text is shown, then rebuild (`npx tsdown`, or
 * `docker compose up -d --build` for Docker). Code only fills in values.
 *
 *   slack.ts   Slack: lunch card, feedback DM, replies, /jmc help
 *   cli.ts     terminal: `jmc --help` descriptions, command output and errors, `jmc init` wizard,
 *              `jmc config list` key descriptions, simulator labels
 *   tools.ts   tool results (shared by the CLI, Slack and MCP) and confirmation summaries
 *   errors.ts  tool and service errors (shared by the CLI, Slack and MCP)
 *   mcp.ts     MCP replies, the HTTP endpoint and the OAuth sign-in page
 *   common.ts  small shared texts: recommendation reasons, prices, distances, "(없음)"
 *
 * Text that lives elsewhere on purpose:
 *   - genre and tag names: src/domain/genres.ts, aspects.ts (next to the words used to parse input)
 *   - what the LLM reads (prompts, tool descriptions, MCP INSTRUCTIONS): src/llm, src/tools/defs,
 *     src/adapters/mcp/server.ts. These are instructions to a model, not text people see
 *   - words JMC recognizes in replies ("패스", "2번"): src/llm/rules.ts
 *   - the Slack app manifest: docs/slack-app-manifest.yaml (mirrored in adapters/slack/manifest.ts)
 *   - server logs
 *
 * Keep the wording in tests in step: tests compare some texts exactly.
 */
export { cli } from "./cli";
export { common } from "./common";
export { errors } from "./errors";
export { mcp } from "./mcp";
export { slack } from "./slack";
export { confirmDone, summaries, toolResults } from "./tools";
