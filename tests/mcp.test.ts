import type { Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mcpEndpoint, RemoteError, remoteInvoker } from "../src/adapters/cli/remote";
import { startMcpHttp } from "../src/adapters/mcp/http";
import { createMcpProxy, createMcpServer } from "../src/adapters/mcp/server";
import { actorOf, createTeam } from "../src/services/admin";
import { insertMember, setMemberActive } from "../src/services/members";
import { issueToken, listTokens, revokeToken, verifyToken } from "../src/services/tokens";
import { type DB, openDb } from "../src/store/db";
import type { Member } from "../src/store/schema";
import { createRegistry, type ToolContext } from "../src/tools";

const registry = createRegistry();
let db: DB;
let admin: Member;
let jisu: Member;

beforeEach(() => {
  db = openDb(":memory:");
  const team = createTeam(db, "lunch");
  admin = insertMember(db, team.id, { name: "민수", role: "admin" });
  jisu = insertMember(db, team.id, { name: "지수" });
});

const text = (r: any) => r.content.map((c: any) => c.text).join("\n");

describe("personal tokens", () => {
  it("verifies, expires, revokes, and stops working for members who left", () => {
    const now = new Date("2026-12-14T03:00:00Z");
    const { token, row } = issueToken(db, jisu, { days: 1, now });
    expect(token).toMatch(/^jmc_/);
    expect(row.hash).not.toContain(token);
    expect(verifyToken(db, token, now)?.member.id).toBe(jisu.id);
    expect(verifyToken(db, token, new Date("2026-12-15T03:00:01Z"))).toBeNull();
    expect(verifyToken(db, "jmc_wrong", now)).toBeNull();

    const forever = issueToken(db, jisu, { days: null, now });
    expect(() =>
      revokeToken(db, insertMember(db, jisu.teamId, { name: "철수" }), forever.row.id),
    ).toThrow();
    revokeToken(db, admin, forever.row.prefix);
    expect(verifyToken(db, forever.token, now)).toBeNull();

    const third = issueToken(db, jisu, { now });
    setMemberActive(db, jisu.id, false);
    expect(verifyToken(db, third.token, now)).toBeNull();
    expect(listTokens(db, jisu.teamId, jisu.id)).toHaveLength(3);
  });
});

describe("MCP server", () => {
  async function connect(member: Member) {
    const ctx = (): ToolContext => ({ db, actor: actorOf(member), now: new Date(), source: "mcp" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createMcpServer(registry, ctx).connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    return client;
  }

  it("lists every registry tool with clean schemas and hints", async () => {
    const client = await connect(jisu);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(registry.list().map((t) => t.name));
    const remove = tools.find((t) => t.name === "remove_place")!;
    expect(remove.annotations).toMatchObject({ destructiveHint: true, readOnlyHint: false });
    expect(JSON.stringify(tools)).not.toContain("$schema");
    expect(JSON.stringify(tools)).not.toMatch(/"(user_id|member_id)"/);
    expect(client.getInstructions()).toContain("confirm(token)");
  });

  it("runs tools as the bound member and goes through confirmation", async () => {
    const client = await connect(admin);
    const added = await client.callTool({
      name: "add_place",
      arguments: { name: "할매국밥", genre: "korean", distance_m: 150 },
    });
    expect(text(added)).toContain("추가했어요");
    const placeId = JSON.parse(text(added).split("\n").at(-1)!).result.id;

    const ask = (await client.callTool({
      name: "remove_place",
      arguments: { place_id: placeId },
    })) as any;
    expect(ask.structuredContent).toMatchObject({ requires_confirmation: true });
    const done = await client.callTool({
      name: "confirm",
      arguments: { token: ask.structuredContent.token },
    });
    expect(text(done)).toContain("풀에서 제거했어요");
  });

  it("reports tool errors as isError results", async () => {
    const client = await connect(jisu);
    const r = (await client.callTool({ name: "add_member", arguments: { name: "x" } })) as any;
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("관리자만");
  });
});

describe("remote MCP over HTTP", () => {
  let http: HttpServer;
  let url: string;
  beforeEach(async () => {
    http = await startMcpHttp({ db, registry, port: 0, host: "127.0.0.1", log: () => {} });
    url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
  });
  afterEach(() => new Promise<void>((r) => http.close(() => r())));

  it("rejects requests without a valid token", async () => {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
  });

  it("serves tools to a client with a token, as that member", async () => {
    const { token } = issueToken(db, jisu);
    const client = new Client({ name: "remote", version: "0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    const { tools } = await client.listTools();
    expect(tools.length).toBe(registry.list().length);
    const r = await client.callTool({ name: "list_members", arguments: {} });
    expect(text(r)).toContain("지수");
    await client.close();
  });
  it("lets the CLI run tools remotely, with confirmation, as the token's member", async () => {
    const { token } = issueToken(db, admin);
    const r = remoteInvoker(url.replace(/\/mcp$/, ""), token);
    expect(r.url.pathname).toBe("/mcp");
    const added = await r.invoke("add_place", {
      name: "할매국밥",
      genre: "korean",
      distance_m: 100,
    });
    expect(added).toMatchObject({ status: "ok", result: { name: "할매국밥" } });
    const placeId = (added as any).result.id;
    const ask = await r.invoke("remove_place", { place_id: placeId });
    expect(ask.status).toBe("needs_confirmation");
    const done = await r.invoke("confirm", { token: (ask as any).token });
    expect(done).toMatchObject({ status: "ok", result: { tool: "remove_place" } });
    await expect(
      r.invoke("set_member_role", { member: "없는사람", role: "admin" }),
    ).rejects.toThrow(RemoteError);
    await r.close();
    const bad = remoteInvoker(url, "jmc_nope");
    await expect(bad.invoke("get_today", {})).rejects.toThrow(/토큰을 거부/);
    await bad.close();
  });
});

describe("remote endpoint", () => {
  it("adds /mcp to a bare server address", () => {
    expect(mcpEndpoint("https://jmc.example.com").href).toBe("https://jmc.example.com/mcp");
    expect(mcpEndpoint("https://jmc.example.com/mcp").href).toBe("https://jmc.example.com/mcp");
    expect(() => mcpEndpoint("jmc.example.com")).toThrow(RemoteError);
  });
});

describe("stdio proxy to a remote server", () => {
  const quiet = (m: string) => process.env.DEBUG_PROXY && console.error(m);
  async function freePort(): Promise<number> {
    const h = await startMcpHttp({ db, registry, port: 0, host: "127.0.0.1", log: quiet });
    const port = (h.address() as AddressInfo).port;
    await new Promise<void>((r) => h.close(() => r()));
    return port;
  }
  async function proxyClient(url: string, token: string) {
    const proxy = createMcpProxy({ url, token, registry, retryDelayMs: 10, log: quiet });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await proxy.connect(a);
    const client = new Client({ name: "agent", version: "0" });
    await client.connect(b);
    return { client, proxy };
  }
  const up = (port: number) => startMcpHttp({ db, registry, port, host: "127.0.0.1", log: quiet });
  const down = (h: HttpServer) =>
    new Promise<void>((r) => {
      h.closeAllConnections();
      h.close(() => r());
    });

  it("starts while the server is down and recovers when it comes back, without restarting", async () => {
    const port = await freePort();
    const { token } = issueToken(db, jisu);
    const { client, proxy } = await proxyClient(`http://127.0.0.1:${port}/mcp`, token);

    const { tools } = await client.listTools();
    expect(tools.length).toBe(registry.list().length);
    const offline = (await client.callTool({ name: "list_members", arguments: {} })) as any;
    expect(offline.isError).toBe(true);
    expect(text(offline)).toContain("연결할 수 없어요");

    let http = await up(port);
    expect(text(await client.callTool({ name: "list_members", arguments: {} }))).toContain("지수");

    await down(http);
    http = await up(port);
    expect(text(await client.callTool({ name: "list_members", arguments: {} }))).toContain("지수");

    await proxy.closeRemote();
    await down(http);
  });

  it("explains a rejected token", async () => {
    const port = await freePort();
    const http = await up(port);
    const { client, proxy } = await proxyClient(`http://127.0.0.1:${port}/mcp`, "jmc_revoked");
    const r = (await client.callTool({ name: "list_members", arguments: {} })) as any;
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("토큰을 거부했어요");
    await proxy.closeRemote();
    await down(http);
  });
});
