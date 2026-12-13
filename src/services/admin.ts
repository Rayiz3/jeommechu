import { and, eq } from "drizzle-orm";
import { newId } from "../domain/ids";
import type { DB } from "../store/db";
import { type Member, members, type Team, teams } from "../store/schema";
import type { Actor } from "../tools/types";

/** CLI-only operations (DESIGN.md 9.2): teams, members, location. Not exposed as tools. */

export function findTeam(db: DB, name: string): Team | null {
  return db.select().from(teams).where(eq(teams.name, name)).get() ?? null;
}

export function createTeam(db: DB, name: string, opts: { timezone?: string } = {}): Team {
  if (findTeam(db, name)) throw new Error(`이미 있는 팀이에요: ${name}`);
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

export function addMember(
  db: DB,
  teamId: string,
  name: string,
  role: Member["role"] = "member",
): Member {
  if (findMember(db, teamId, name)) throw new Error(`이미 있는 멤버예요: ${name}`);
  return db
    .insert(members)
    .values({ id: newId("m"), teamId, name, role })
    .returning()
    .get();
}

export function setMemberRole(db: DB, memberId: string, role: Member["role"]): void {
  db.update(members).set({ role }).where(eq(members.id, memberId)).run();
}

export function removeMember(db: DB, memberId: string): void {
  db.delete(members).where(eq(members.id, memberId)).run();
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
