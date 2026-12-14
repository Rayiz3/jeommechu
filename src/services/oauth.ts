import { randomBytes, randomInt } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { newId } from "../domain/ids";
import type { DB } from "../store/db";
import {
  type ApiToken,
  apiTokens,
  loginCodes,
  type Member,
  members,
  oauthClients,
  type Team,
  teams,
} from "../store/schema";
import { DEFAULT_TOKEN_DAYS, hashToken, verifyToken } from "./tokens";

/**
 * OAuth for claude.ai / ChatGPT connectors (DESIGN.md 8.3). JMC is its own authorization server:
 * clients register themselves (RFC 7591), the member signs in with a one-time login code (or a
 * personal token), and each connection becomes an `api_tokens` row of kind "oauth", so it shows up
 * in `jmc token list` and stops working when the member leaves.
 */

export const ACCESS_PREFIX = "jmca_";
export const REFRESH_PREFIX = "jmcr_";
export const ACCESS_TTL_S = 3600;
export const LOGIN_CODE_TTL_MS = 10 * 60_000;
const GRANT_MS = DEFAULT_TOKEN_DAYS * 86_400_000;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I

// ── login codes ──────────────────────────────────────────────────────────────

const normalizeCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** A one-time sign-in code like `K7QM-3XRP`, valid for 10 minutes. */
export function createLoginCode(
  db: DB,
  member: Member,
  now = new Date(),
): { code: string; expiresAt: Date } {
  const raw = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join(
    "",
  );
  const expiresAt = new Date(now.getTime() + LOGIN_CODE_TTL_MS);
  db.insert(loginCodes)
    .values({
      hash: hashToken(raw),
      teamId: member.teamId,
      memberId: member.id,
      createdAt: now,
      expiresAt,
    })
    .run();
  return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt };
}

/** Who is signing in: a login code (used up here) or a personal token. */
export function signIn(db: DB, input: string, now = new Date()): Member | null {
  const text = input.trim();
  if (text.startsWith("jmc_")) return verifyToken(db, text, now)?.member ?? null;
  const hash = hashToken(normalizeCode(text));
  const row = db.select().from(loginCodes).where(eq(loginCodes.hash, hash)).get();
  if (!row || row.usedAt || row.expiresAt.getTime() <= now.getTime()) return null;
  const used = db
    .update(loginCodes)
    .set({ usedAt: now })
    .where(and(eq(loginCodes.hash, hash), isNull(loginCodes.usedAt)))
    .run();
  if (used.changes === 0) return null;
  const member = db.select().from(members).where(eq(members.id, row.memberId)).get();
  return member && !member.deactivatedAt ? member : null;
}

// ── clients ──────────────────────────────────────────────────────────────────

export function getClient(db: DB, clientId: string): Record<string, unknown> | undefined {
  return db.select().from(oauthClients).where(eq(oauthClients.clientId, clientId)).get()?.info;
}

export function saveClient(
  db: DB,
  info: Record<string, unknown> & { client_id: string },
  now = new Date(),
) {
  db.insert(oauthClients).values({ clientId: info.client_id, info, createdAt: now }).run();
  return info;
}

// ── grants ───────────────────────────────────────────────────────────────────

export interface IssuedTokens {
  access_token: string;
  refresh_token: string;
  token_type: "bearer";
  expires_in: number;
  scope?: string;
}

function newPair(now: Date) {
  const access = `${ACCESS_PREFIX}${randomBytes(24).toString("base64url")}`;
  const refresh = `${REFRESH_PREFIX}${randomBytes(32).toString("base64url")}`;
  return {
    access,
    refresh,
    cols: {
      hash: hashToken(access),
      refreshHash: hashToken(refresh),
      prefix: access.slice(0, ACCESS_PREFIX.length + 6),
      accessExpiresAt: new Date(now.getTime() + ACCESS_TTL_S * 1000),
      expiresAt: new Date(now.getTime() + GRANT_MS),
    },
  };
}

const tokensOf = (pair: ReturnType<typeof newPair>, scope: string | null): IssuedTokens => ({
  access_token: pair.access,
  refresh_token: pair.refresh,
  token_type: "bearer",
  expires_in: ACCESS_TTL_S,
  ...(scope ? { scope } : {}),
});

export function issueGrant(
  db: DB,
  member: Member,
  o: {
    clientId: string;
    clientName: string;
    scope?: string | null;
    resource?: string | null;
    now?: Date;
  },
): { tokens: IssuedTokens; row: ApiToken } {
  const now = o.now ?? new Date();
  const pair = newPair(now);
  const row = db
    .insert(apiTokens)
    .values({
      id: newId("k"),
      kind: "oauth",
      teamId: member.teamId,
      memberId: member.id,
      label: o.clientName,
      clientId: o.clientId,
      scope: o.scope ?? null,
      resource: o.resource ?? null,
      createdAt: now,
      ...pair.cols,
    })
    .returning()
    .get();
  return { tokens: tokensOf(pair, row.scope), row };
}

function liveMember(db: DB, row: ApiToken): { member: Member; team: Team } | null {
  const member = db.select().from(members).where(eq(members.id, row.memberId)).get();
  if (!member || member.deactivatedAt) return null;
  const team = db.select().from(teams).where(eq(teams.id, row.teamId)).get();
  return team ? { member, team } : null;
}

/** Rotates both tokens. The old refresh token stops working. */
export function refreshGrant(
  db: DB,
  clientId: string,
  refreshToken: string,
  now = new Date(),
): IssuedTokens | null {
  const row = db
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.refreshHash, hashToken(refreshToken)))
    .get();
  if (row?.kind !== "oauth" || row.clientId !== clientId || row.revokedAt) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) return null;
  if (!liveMember(db, row)) return null;
  const pair = newPair(now);
  db.update(apiTokens)
    .set({ ...pair.cols, lastUsedAt: now })
    .where(eq(apiTokens.id, row.id))
    .run();
  return tokensOf(pair, row.scope);
}

export function verifyAccess(
  db: DB,
  token: string,
  now = new Date(),
): { member: Member; team: Team; row: ApiToken } | null {
  if (!token.startsWith(ACCESS_PREFIX)) return null;
  const row = db
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.hash, hashToken(token)))
    .get();
  if (row?.kind !== "oauth" || row.revokedAt) return null;
  if (!row.accessExpiresAt || row.accessExpiresAt.getTime() <= now.getTime()) return null;
  const who = liveMember(db, row);
  if (!who) return null;
  db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, row.id)).run();
  return { ...who, row };
}

/** RFC 7009: revoking either token of a grant ends the whole grant. Unknown tokens are ignored. */
export function revokeByToken(db: DB, clientId: string, token: string, now = new Date()): void {
  const hash = hashToken(token);
  const row =
    db.select().from(apiTokens).where(eq(apiTokens.hash, hash)).get() ??
    db.select().from(apiTokens).where(eq(apiTokens.refreshHash, hash)).get();
  if (row?.kind !== "oauth" || row.clientId !== clientId || row.revokedAt) return;
  db.update(apiTokens).set({ revokedAt: now }).where(eq(apiTokens.id, row.id)).run();
}
