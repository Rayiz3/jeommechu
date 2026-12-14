import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { newId } from "../domain/ids";
import { errors as E } from "../messages/errors";
import type { DB } from "../store/db";
import {
  type ApiToken,
  apiTokens,
  loginCodes,
  type Member,
  members,
  type Team,
  teams,
} from "../store/schema";

/**
 * Personal tokens bind an MCP client to one member (DESIGN.md 8.3). The token is shown once;
 * only its hash is stored. Tokens of a deactivated member stop working.
 */

export const TOKEN_PREFIX = "jmc_";
export const DEFAULT_TOKEN_DAYS = 90;

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function issueToken(
  db: DB,
  member: Member,
  opts: { label?: string | null; days?: number | null; now?: Date } = {},
): { token: string; row: ApiToken } {
  const now = opts.now ?? new Date();
  const token = `${TOKEN_PREFIX}${randomBytes(24).toString("base64url")}`;
  const days = opts.days === undefined ? DEFAULT_TOKEN_DAYS : opts.days;
  const row = db
    .insert(apiTokens)
    .values({
      id: newId("k"),
      teamId: member.teamId,
      memberId: member.id,
      label: opts.label ?? null,
      hash: hashToken(token),
      prefix: token.slice(0, TOKEN_PREFIX.length + 6),
      createdAt: now,
      expiresAt: days ? new Date(now.getTime() + days * 86_400_000) : null,
    })
    .returning()
    .get();
  return { token, row };
}

export function verifyToken(
  db: DB,
  token: string,
  now = new Date(),
): { member: Member; team: Team; tokenId: string; expiresAt: Date | null } | null {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const row = db
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.hash, hashToken(token)))
    .get();
  if (row?.kind !== "personal" || row.revokedAt) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) return null;
  const member = db.select().from(members).where(eq(members.id, row.memberId)).get();
  if (!member || member.deactivatedAt) return null;
  const team = db.select().from(teams).where(eq(teams.id, row.teamId)).get();
  if (!team) return null;
  db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, row.id)).run();
  return { member, team, tokenId: row.id, expiresAt: row.expiresAt };
}

export function listTokens(db: DB, teamId: string, memberId?: string): ApiToken[] {
  const where = memberId
    ? and(eq(apiTokens.teamId, teamId), eq(apiTokens.memberId, memberId))
    : eq(apiTokens.teamId, teamId);
  return db.select().from(apiTokens).where(where).orderBy(desc(apiTokens.createdAt)).all();
}

/** Revokes a token by id or prefix. Members may revoke their own; admins any in the team. */
export function revokeToken(db: DB, by: Member, idOrPrefix: string, now = new Date()): ApiToken {
  const row = listTokens(db, by.teamId).find((t) => t.id === idOrPrefix || t.prefix === idOrPrefix);
  if (!row) throw new Error(E.tokenNotFound(idOrPrefix));
  if (row.memberId !== by.id && by.role !== "admin") throw new Error(E.revokeAdminOnly);
  if (row.revokedAt) return row;
  return db
    .update(apiTokens)
    .set({ revokedAt: now })
    .where(eq(apiTokens.id, row.id))
    .returning()
    .get();
}

export function deleteMemberTokens(db: DB, memberId: string): void {
  db.delete(apiTokens).where(eq(apiTokens.memberId, memberId)).run();
  db.delete(loginCodes).where(eq(loginCodes.memberId, memberId)).run();
}
