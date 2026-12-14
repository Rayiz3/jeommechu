import { randomBytes } from "node:crypto";
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidTargetError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { and, eq, isNull } from "drizzle-orm";
import type { Request, Response } from "express";
import {
  getClient,
  issueGrant,
  refreshGrant,
  revokeByToken,
  saveClient,
  signIn,
  verifyAccess,
} from "../../services/oauth";
import { verifyToken } from "../../services/tokens";
import type { DB } from "../../store/db";
import { type Member, members } from "../../store/schema";

/**
 * JMC as an OAuth 2.1 authorization server for MCP connectors (claude.ai, ChatGPT). The SDK's
 * router handles metadata, registration, PKCE and the token endpoint; this class supplies storage
 * and the sign-in page. Sign-in uses Sign in with Slack (when the Slack app's OAuth credentials are
 * set), a one-time code from Slack `/jmc login` (or the CLI), or a personal token, so no passwords
 * exist anywhere. Clients may only register redirect URIs on allowed hosts (DESIGN.md 8.3).
 */

/** Where connectors send users back: Claude, ChatGPT and local apps (Claude Code, Desktop). */
export const DEFAULT_REDIRECT_HOSTS = [
  "claude.ai",
  "claude.com",
  "chatgpt.com",
  "openai.com",
  "localhost",
  "127.0.0.1",
  "[::1]",
];

/** "a.com, b.com" → hosts; "*" → any. Empty → the defaults. */
export function parseRedirectHosts(raw: string | undefined | null): string[] | "*" {
  const list = (raw ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (list.includes("*")) return "*";
  return list.length ? list : DEFAULT_REDIRECT_HOSTS;
}

/** The host itself or a subdomain of an allowed host. */
export function redirectAllowed(uri: string, hosts: string[] | "*"): boolean {
  if (hosts === "*") return true;
  let host: string;
  try {
    host = new URL(uri).hostname.toLowerCase();
  } catch {
    return false;
  }
  return hosts.some((h) => host === h || host.endsWith(`.${h}`));
}

const hostOf = (uri: string) => {
  try {
    return new URL(uri).host || uri;
  } catch {
    return uri;
  }
};

/** Sign in with Slack (OpenID Connect). */
export interface SlackSignIn {
  clientId: string;
  clientSecret: string;
  /** For tests. */
  fetch?: typeof fetch;
}

export interface OAuthOptions {
  /** Allowed redirect hosts for client registration; default DEFAULT_REDIRECT_HOSTS. */
  redirectHosts?: string[] | "*";
  slack?: SlackSignIn | null;
  now?: () => Date;
}

const SLACK_AUTHORIZE = "https://slack.com/openid/connect/authorize";
const SLACK_TOKEN = "https://slack.com/api/openid.connect.token";

interface SlackState {
  requestId: string;
  nonce: string;
  expires: number;
}

const LOGIN_TTL_MS = 10 * 60_000;
const CODE_TTL_MS = 5 * 60_000;

interface LoginRequest {
  client: OAuthClientInformationFull;
  params: AuthorizationParams;
  expires: number;
}

interface AuthCode {
  clientId: string;
  memberId: string;
  params: AuthorizationParams;
  expires: number;
}

const sameResource = (a: string, b: string) =>
  a.replace(/#.*$/, "").replace(/\/$/, "") === b.replace(/\/$/, "");

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

// Token error descriptions end up in the WWW-Authenticate header, so they stay ASCII.

export function personalTokenVerifier(db: DB, resource?: URL) {
  return {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      const who = verifyToken(db, token);
      if (!who) throw new InvalidTokenError("Invalid or expired token");
      return {
        token,
        clientId: "personal-token",
        scopes: ["jmc"],
        // the SDK requires an expiry; tokens without one are good for a long time
        expiresAt: Math.floor((who.expiresAt?.getTime() ?? Date.now() + 3650 * 86_400_000) / 1000),
        ...(resource ? { resource } : {}),
        extra: { memberId: who.member.id },
      };
    },
  };
}

export class JmcOAuthProvider implements OAuthServerProvider {
  private logins = new Map<string, LoginRequest>();
  private codes = new Map<string, AuthCode>();
  private slackStates = new Map<string, SlackState>();
  private personal: ReturnType<typeof personalTokenVerifier>;
  private readonly now: () => Date;
  private readonly redirectHosts: string[] | "*";
  private readonly slack: SlackSignIn | null;

  constructor(
    private readonly db: DB,
    private readonly resource: URL,
    opts: OAuthOptions = {},
  ) {
    this.personal = personalTokenVerifier(db, resource);
    this.now = opts.now ?? (() => new Date());
    this.redirectHosts = opts.redirectHosts ?? DEFAULT_REDIRECT_HOSTS;
    this.slack = opts.slack ?? null;
  }

  /** Where Slack sends the user back: `<public url>/oauth/slack/callback`. */
  get slackRedirectUri(): string {
    return new URL("/oauth/slack/callback", this.resource).href;
  }

  get clientsStore() {
    return {
      getClient: (id: string) => getClient(this.db, id) as OAuthClientInformationFull | undefined,
      registerClient: (
        client: Omit<OAuthClientInformationFull, "client_id" | "client_id_issued_at">,
      ) => {
        const blocked = client.redirect_uris.filter(
          (u) => !redirectAllowed(String(u), this.redirectHosts),
        );
        if (blocked.length)
          throw new InvalidClientMetadataError(
            `redirect_uri not allowed by this server: ${blocked.map((u) => hostOf(String(u))).join(", ")} (server.oauth_redirect_hosts)`,
          );
        // the SDK's registration handler has already generated client_id
        return saveClient(
          this.db,
          client as OAuthClientInformationFull,
          this.now(),
        ) as OAuthClientInformationFull;
      },
    };
  }

  private prune(): void {
    const t = Date.now();
    for (const [k, v] of this.logins) if (v.expires < t) this.logins.delete(k);
    for (const [k, v] of this.codes) if (v.expires < t) this.codes.delete(k);
    for (const [k, v] of this.slackStates) if (v.expires < t) this.slackStates.delete(k);
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response) {
    if (params.resource && !sameResource(params.resource.href, this.resource.href))
      throw new InvalidTargetError(`이 서버의 리소스는 ${this.resource.href}예요.`);
    // registered before the allow-list changed: do not send anyone there
    if (!redirectAllowed(params.redirectUri, this.redirectHosts)) {
      res
        .status(400)
        .type("html")
        .send(
          messagePage(
            `${hostOf(params.redirectUri)}(으)로 돌아가는 앱은 이 서버에서 허용하지 않아요. 서버 관리자에게 문의해 주세요.`,
          ),
        );
      return;
    }
    this.prune();
    const id = randomBytes(18).toString("base64url");
    this.logins.set(id, { client, params, expires: Date.now() + LOGIN_TTL_MS });
    res
      .status(200)
      .type("html")
      .send(this.page(id, client, params.redirectUri));
  }

  private page(
    id: string,
    client: OAuthClientInformationFull,
    redirectUri: string,
    error?: string,
  ) {
    return loginPage({ id, client, redirectUri, slack: Boolean(this.slack), error });
  }

  private expired(res: Response): void {
    res
      .status(400)
      .type("html")
      .send(messagePage("요청이 만료됐어요. 앱에서 연결을 처음부터 다시 시작해 주세요."));
  }

  /** Signed in: hand the app an authorization code. */
  private finish(requestId: string, login: LoginRequest, member: Member, res: Response): void {
    this.logins.delete(requestId);
    this.prune();
    const code = randomBytes(24).toString("base64url");
    this.codes.set(code, {
      clientId: login.client.client_id,
      memberId: member.id,
      params: login.params,
      expires: Date.now() + CODE_TTL_MS,
    });
    const back = new URL(login.params.redirectUri);
    if (login.params.state) back.searchParams.set("state", login.params.state);
    back.searchParams.set("code", code);
    res.redirect(302, back.href);
  }

  /** GET /oauth/slack?request=…: off to Slack's sign-in. */
  async startSlack(req: Request, res: Response): Promise<void> {
    const requestId = String(req.query.request ?? "");
    const login = this.logins.get(requestId);
    if (!this.slack || !login || login.expires < Date.now()) return this.expired(res);
    const state = randomBytes(18).toString("base64url");
    const nonce = randomBytes(18).toString("base64url");
    this.slackStates.set(state, { requestId, nonce, expires: Date.now() + LOGIN_TTL_MS });
    const url = new URL(SLACK_AUTHORIZE);
    url.search = new URLSearchParams({
      response_type: "code",
      scope: "openid profile",
      client_id: this.slack.clientId,
      redirect_uri: this.slackRedirectUri,
      state,
      nonce,
    }).toString();
    res.redirect(302, url.href);
  }

  /** GET /oauth/slack/callback: Slack says who this is; the member linked to that Slack user signs in. */
  async slackCallback(req: Request, res: Response): Promise<void> {
    const state = this.slackStates.get(String(req.query.state ?? ""));
    if (state) this.slackStates.delete(String(req.query.state));
    const login = state && this.logins.get(state.requestId);
    if (!this.slack || !state || !login || login.expires < Date.now() || state.expires < Date.now())
      return this.expired(res);
    const retry = (msg: string) => {
      res
        .status(400)
        .type("html")
        .send(this.page(state.requestId, login.client, login.params.redirectUri, msg));
    };
    if (req.query.error || !req.query.code)
      return retry("Slack 로그인을 취소했거나 실패했어요. 다시 시도하거나 코드로 로그인해 주세요.");

    const slackUserId = await this.slackUser(String(req.query.code), state.nonce);
    if (!slackUserId)
      return retry("Slack에서 로그인 정보를 확인하지 못했어요. 다시 시도해 주세요.");
    const member = this.db
      .select()
      .from(members)
      .where(and(eq(members.slackUserId, slackUserId), isNull(members.deactivatedAt)))
      .get();
    if (!member)
      return retry(
        "이 Slack 계정과 연결된 JMC 멤버가 없어요. 팀 채널에서 /jmc 명령이나 카드 버튼을 한 번 써서 계정을 연결한 뒤 다시 시도하거나, /jmc login 코드로 로그인해 주세요.",
      );
    this.finish(state.requestId, login, member, res);
  }

  /** Exchanges Slack's code for an ID token and returns the Slack user ID in it. */
  private async slackUser(code: string, nonce: string): Promise<string | null> {
    const slack = this.slack!;
    const res = await (slack.fetch ?? fetch)(SLACK_TOKEN, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: slack.clientId,
        client_secret: slack.clientSecret,
        code,
        redirect_uri: this.slackRedirectUri,
      }).toString(),
    });
    const body = (await res.json().catch(() => null)) as {
      ok?: boolean;
      id_token?: string;
    } | null;
    if (!body?.ok || !body.id_token) return null;
    // received straight from Slack over TLS, so the claims are checked rather than the signature
    let claims: Record<string, unknown>;
    try {
      claims = JSON.parse(Buffer.from(body.id_token.split(".")[1] ?? "", "base64url").toString());
    } catch {
      return null;
    }
    const audOk = Array.isArray(claims.aud)
      ? claims.aud.includes(slack.clientId)
      : claims.aud === slack.clientId;
    if (claims.iss !== "https://slack.com" || !audOk || claims.nonce !== nonce) return null;
    if (typeof claims.exp === "number" && claims.exp * 1000 < this.now().getTime()) return null;
    const user = claims["https://slack.com/user_id"] ?? claims.sub;
    return typeof user === "string" && user ? user : null;
  }

  /** POST /oauth/login: the sign-in form. Approve → redirect with a code; deny → access_denied. */
  async handleLogin(req: Request, res: Response): Promise<void> {
    const body = (req.body ?? {}) as Record<string, string>;
    const login = this.logins.get(String(body.request ?? ""));
    if (!login || login.expires < Date.now()) return this.expired(res);
    const { client, params } = login;
    const back = new URL(params.redirectUri);
    if (params.state) back.searchParams.set("state", params.state);
    if (body.action === "deny") {
      this.logins.delete(String(body.request));
      back.searchParams.set("error", "access_denied");
      res.redirect(302, back.href);
      return;
    }
    const member = signIn(this.db, String(body.code ?? ""), this.now());
    if (!member) {
      res
        .status(400)
        .type("html")
        .send(
          this.page(
            String(body.request),
            client,
            params.redirectUri,
            "코드가 맞지 않거나 만료됐어요. Slack에서 /jmc login으로 새 코드를 받아 주세요.",
          ),
        );
      return;
    }
    this.finish(String(body.request), login, member, res);
  }

  private code(client: OAuthClientInformationFull, code: string): AuthCode {
    const c = this.codes.get(code);
    if (!c || c.clientId !== client.client_id || c.expires < Date.now())
      throw new InvalidGrantError("인가 코드가 유효하지 않아요.");
    return c;
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string) {
    return this.code(client, code).params.codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    const c = this.code(client, authorizationCode);
    this.codes.delete(authorizationCode);
    if (redirectUri && redirectUri !== c.params.redirectUri)
      throw new InvalidGrantError("redirect_uri가 인가 요청과 달라요.");
    if (resource && !sameResource(resource.href, this.resource.href))
      throw new InvalidTargetError(`이 서버의 리소스는 ${this.resource.href}예요.`);
    const member = this.db.select().from(members).where(eq(members.id, c.memberId)).get();
    if (!member || member.deactivatedAt) throw new InvalidGrantError("팀에서 빠진 멤버예요.");
    return issueGrant(this.db, member, {
      clientId: client.client_id,
      clientName: client.client_name ?? "OAuth 앱",
      scope: c.params.scopes?.join(" ") || null,
      resource: this.resource.href,
      now: this.now(),
    }).tokens;
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
  ): Promise<OAuthTokens> {
    const tokens = refreshGrant(this.db, client.client_id, refreshToken, this.now());
    if (!tokens)
      throw new InvalidGrantError("refresh token이 유효하지 않아요. 다시 연결해 주세요.");
    return tokens;
  }

  /** Accepts OAuth access tokens and personal tokens alike, so one `/mcp` serves both. */
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    if (token.startsWith("jmc_")) return this.personal.verifyAccessToken(token);
    const who = verifyAccess(this.db, token, this.now());
    if (!who) throw new InvalidTokenError("Invalid or expired token");
    return {
      token,
      clientId: who.row.clientId ?? "",
      scopes: who.row.scope ? who.row.scope.split(" ") : [],
      expiresAt: who.row.accessExpiresAt
        ? Math.floor(who.row.accessExpiresAt.getTime() / 1000)
        : undefined,
      resource: this.resource,
      extra: { memberId: who.member.id },
    };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest) {
    revokeByToken(this.db, client.client_id, request.token, this.now());
  }
}

// ── pages ────────────────────────────────────────────────────────────────────

const STYLE = `body{font-family:system-ui,-apple-system,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;background:#f6f6f4;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;color:#222}
main{background:#fff;border-radius:14px;box-shadow:0 2px 16px #0001;padding:28px 28px 22px;max-width:380px;width:calc(100% - 40px)}
h1{font-size:20px;margin:0 0 6px}p{line-height:1.55;margin:8px 0}.muted{color:#666;font-size:14px}
.app{background:#f3f3ef;border-radius:8px;padding:10px 12px;margin:14px 0;font-size:14px}
input{width:100%;box-sizing:border-box;font-size:20px;letter-spacing:2px;padding:10px 12px;border:1px solid #ccc;border-radius:8px;text-align:center;margin:6px 0 14px}
.row{display:flex;gap:8px}button{flex:1;font-size:15px;padding:10px;border-radius:8px;border:0;cursor:pointer}
.ok{background:#1f6f43;color:#fff}.no{background:#eee}
.slack{display:block;text-align:center;text-decoration:none;background:#4a154b;color:#fff;border-radius:8px;padding:11px;font-size:15px;margin:14px 0 6px}
.or{text-align:center;color:#999;font-size:13px;margin:12px 0 4px}.err{color:#b3261e;font-size:14px}code{background:#f3f3ef;padding:1px 4px;border-radius:4px}`;

function page(body: string): string {
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>JMC 연결</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

function messagePage(text: string): string {
  return page(`<h1>🍚 JMC</h1><p>${esc(text)}</p>`);
}

function loginPage(o: {
  id: string;
  client: OAuthClientInformationFull;
  redirectUri: string;
  slack: boolean;
  error?: string;
}): string {
  const name = o.client.client_name ?? "이름 없는 앱";
  const host = hostOf(o.redirectUri);
  const slack = o.slack
    ? `<a class="slack" href="/oauth/slack?request=${encodeURIComponent(o.id)}">Slack으로 로그인</a><p class="or">또는 코드로 로그인</p>`
    : "";
  return page(`<h1>🍚 JMC에 연결</h1>
<div class="app"><b>${esc(name)}</b>이(가) 내 JMC 계정으로 점심 추천·피드백 도구를 쓰려고 해요.<br><span class="muted">연결 후 이동할 곳: <b>${esc(host)}</b></span></div>
${o.error ? `<p class="err">${esc(o.error)}</p>` : ""}${slack}
<p class="muted">Slack에서 <code>/jmc login</code>을 입력해 받은 코드(또는 개인 토큰)를 넣어 주세요. 직접 연결을 시작한 게 아니라면 진행하지 마세요.</p>
<form method="post" action="/oauth/login" autocomplete="off">
<input type="hidden" name="request" value="${esc(o.id)}">
<input name="code" placeholder="ABCD-1234" autofocus required>
<div class="row"><button class="no" name="action" value="deny" formnovalidate>거부</button><button class="ok" name="action" value="approve">연결</button></div>
</form>`);
}
