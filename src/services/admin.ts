import { and, eq } from "drizzle-orm";
import { newId } from "../domain/ids";
import { errors as E } from "../messages/errors";
import type { DB } from "../store/db";
import { type Member, members, type Team, teams } from "../store/schema";
import type { Actor } from "../tools/types";

/** CLI-only operations (DESIGN.md 9.2): teams and location. Members live in `members.ts`. */

export function findTeam(db: DB, name: string): Team | null {
  return db.select().from(teams).where(eq(teams.name, name)).get() ?? null;
}

export function listTeams(db: DB): Team[] {
  return db.select().from(teams).all();
}

export function createTeam(db: DB, name: string, opts: { timezone?: string } = {}): Team {
  if (findTeam(db, name)) throw new Error(E.teamExists(name));
  return db
    .insert(teams)
    .values({ id: newId("t"), name, timezone: opts.timezone ?? "Asia/Seoul" })
    .returning()
    .get();
}

export function findMember(db: DB, teamId: string, name: string): Member | null {
  return (
    db
      .select()
      .from(members)
      .where(and(eq(members.teamId, teamId), eq(members.name, name)))
      .get() ?? null
  );
}

export function setTeamLocation(
  db: DB,
  teamId: string,
  loc: { lat: number; lng: number; address: string | null },
): void {
  db.update(teams).set(loc).where(eq(teams.id, teamId)).run();
}

export function actorOf(member: Member): Actor {
  return { memberId: member.id, teamId: member.teamId, role: member.role, name: member.name };
}
