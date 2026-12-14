import { and, desc, eq, gt, gte, isNotNull } from "drizzle-orm";
import {
  addDays,
  type Constraints,
  type CoreMember,
  type CoreMemberVisit,
  type DateStr,
  planExploration,
  type RecommendResult,
  randomSeed,
  recommend,
  type ScoreInput,
} from "../core";
import { newId } from "../domain/ids";
import { resolveMemberSettings, resolveTeamSettings } from "../domain/settings";
import type { DB } from "../store/db";
import {
  bans,
  type DailySession,
  dailySessions,
  feedback,
  type Member,
  memberVisits,
  places,
  type SlackCardLine,
  type Team,
  teams,
  visits,
} from "../store/schema";
import { teamMembers } from "./members";
import { activePlaces, aspectSignals, toCorePlace } from "./places";

export { teamMembers };

const HISTORY_DAYS = 365;

/** Active team members minus those who skipped today. */
export function participants(db: DB, team: Team, session: DailySession | null): Member[] {
  const skipped = new Set(session?.skippedMemberIds ?? []);
  return teamMembers(db, team.id).filter((m) => !skipped.has(m.id));
}

/** Assembles the pure core input from the database (DESIGN.md 4). */
export function buildScoreInput(
  db: DB,
  team: Team,
  today: DateStr,
  who: Member[],
  constraints: Constraints = {},
): ScoreInput {
  const settings = resolveTeamSettings(team.settings);
  const since = addDays(today, -HISTORY_DAYS);
  const signals = aspectSignals(db, team.id, today);

  const visitRows = db
    .select({ placeId: visits.placeId, date: visits.date, genre: places.genre })
    .from(visits)
    .innerJoin(places, eq(places.id, visits.placeId))
    .where(and(eq(visits.teamId, team.id), gte(visits.date, since)))
    .all();

  const ratingRows = db
    .select({ memberId: feedback.memberId, placeId: feedback.placeId, rating: feedback.rating })
    .from(feedback)
    .where(and(eq(feedback.teamId, team.id), gte(feedback.date, since), isNotNull(feedback.rating)))
    .all();

  const banRows = db
    .select()
    .from(bans)
    .where(and(eq(bans.teamId, team.id), gt(bans.until, today)))
    .all();

  const memberSettings = who.map((m) => ({ member: m, s: resolveMemberSettings(m.settings) }));
  const coreMembers: CoreMember[] = memberSettings.map(({ member, s }) => ({
    id: member.id,
    name: member.name,
    budget: s.budget,
    maxDistance: s.maxDistance,
  }));
  const temps = memberSettings.map(({ s }) => s.temperature).filter((t): t is number => t !== null);
  const params = {
    ...settings.algo,
    temperature:
      temps.length > 0
        ? temps.reduce((a, b) => a + b, 0) / temps.length
        : settings.algo.temperature,
  };

  return {
    today,
    places: activePlaces(db, team.id).map((p) => toCorePlace(p, team, signals)),
    visits: visitRows,
    ratings: ratingRows.map((r) => ({ ...r, rating: r.rating! })),
    members: coreMembers,
    memberVisits: who.length > 0 ? memberHistory(db, team.id, since, today, who, visitRows) : [],
    bans: banRows.map((b) => ({ placeId: b.placeId, until: b.until, memberId: b.memberId })),
    params,
    constraints: {
      ...constraints,
      maxDistance: constraints.maxDistance ?? settings.maxDistance ?? undefined,
    },
  };
}

/**
 * Each member's own lunches (DESIGN.md 4.8): the team visit of every day they did not opt out of
 * (passed, reported as not joining, or ate elsewhere), plus where they ate separately. A member
 * counts as joining unless told otherwise, so members created later by Slack are not mistaken for
 * newcomers.
 */
export function memberHistory(
  db: DB,
  teamId: string,
  since: DateStr,
  today: DateStr,
  who: Member[],
  teamVisits: { placeId: string; date: string; genre: string }[],
): CoreMemberVisit[] {
  const ids = new Set(who.map((m) => m.id));
  const skipped = new Map<string, Set<string>>();
  for (const s of db
    .select({ date: dailySessions.date, skipped: dailySessions.skippedMemberIds })
    .from(dailySessions)
    .where(and(eq(dailySessions.teamId, teamId), gte(dailySessions.date, since)))
    .all())
    skipped.set(s.date, new Set(s.skipped));

  const elsewhere: CoreMemberVisit[] = db
    .select({
      memberId: memberVisits.memberId,
      placeId: memberVisits.placeId,
      date: memberVisits.date,
      genre: places.genre,
    })
    .from(memberVisits)
    .innerJoin(places, eq(places.id, memberVisits.placeId))
    .where(and(eq(memberVisits.teamId, teamId), gte(memberVisits.date, since)))
    .all()
    .filter((v) => ids.has(v.memberId) && v.date <= today);

  // rating a different place than the team's on a day also means eating elsewhere
  const teamPlace = new Map(teamVisits.map((v) => [v.date, v.placeId]));
  const reported = new Set(elsewhere.map((v) => `${v.memberId}|${v.date}`));
  for (const f of db
    .select({
      memberId: feedback.memberId,
      placeId: feedback.placeId,
      date: feedback.date,
      genre: places.genre,
    })
    .from(feedback)
    .innerJoin(places, eq(places.id, feedback.placeId))
    .where(and(eq(feedback.teamId, teamId), gte(feedback.date, since)))
    .all()) {
    const key = `${f.memberId}|${f.date}`;
    if (!ids.has(f.memberId) || reported.has(key) || f.date > today) continue;
    if (teamPlace.has(f.date) && teamPlace.get(f.date) !== f.placeId) {
      elsewhere.push(f);
      reported.add(key);
    }
  }

  const out = [...elsewhere];
  for (const v of teamVisits) {
    if (v.date > today) continue;
    const away = skipped.get(v.date);
    for (const m of who)
      if (!away?.has(m.id) && !reported.has(`${m.id}|${v.date}`))
        out.push({ memberId: m.id, placeId: v.placeId, genre: v.genre, date: v.date as DateStr });
  }
  return out;
}

export function getSession(db: DB, teamId: string, date: DateStr): DailySession | null {
  return (
    db
      .select()
      .from(dailySessions)
      .where(and(eq(dailySessions.teamId, teamId), eq(dailySessions.date, date)))
      .get() ?? null
  );
}

export interface OpenTodayResult {
  session: DailySession;
  created: boolean;
  result: RecommendResult | null;
}

/**
 * Creates today's session with a fresh recommendation, once per team per day.
 * Adds exploration credit and spends it when an exploration slot was filled.
 */
export function openToday(
  db: DB,
  team: Team,
  today: DateStr,
  seed = randomSeed(),
): OpenTodayResult {
  const existing = getSession(db, team.id, today);
  if (existing) return { session: existing, created: false, result: null };

  const settings = resolveTeamSettings(team.settings);
  const plan = planExploration(team.exploreCredit, settings.algo.exploreEpsilon);
  const input = buildScoreInput(db, team, today, participants(db, team, null));
  const result = recommend({
    ...input,
    count: settings.recommendCount,
    exploreSlots: plan.slots,
    seed,
  });

  const session = db.transaction((tx) => {
    tx.update(teams)
      .set({ exploreCredit: plan.credit - result.exploreUsed })
      .where(eq(teams.id, team.id))
      .run();
    return tx
      .insert(dailySessions)
      .values({
        id: newId("s"),
        teamId: team.id,
        date: today,
        candidates: result.picks.map((p) => ({
          placeId: p.place.id,
          slot: p.slot,
          probability: p.probability,
        })),
        shownPlaceIds: result.picks.map((p) => p.place.id),
        seed,
        exploreUsed: result.exploreUsed,
      })
      .returning()
      .get();
  });
  return { session, created: true, result };
}

/** Replaces today's candidates, excluding everything already shown today. */
export function rerollToday(
  db: DB,
  team: Team,
  session: DailySession,
  constraints: Constraints,
  seed = randomSeed(),
): { session: DailySession; result: RecommendResult } {
  const settings = resolveTeamSettings(team.settings);
  const input = buildScoreInput(db, team, session.date, participants(db, team, session), {
    ...constraints,
    excludePlaceIds: [...(constraints.excludePlaceIds ?? []), ...session.shownPlaceIds],
  });
  const result = recommend({ ...input, count: settings.recommendCount, exploreSlots: 0, seed });
  const updated = db
    .update(dailySessions)
    .set({
      candidates: result.picks.map((p) => ({
        placeId: p.place.id,
        slot: p.slot,
        probability: p.probability,
      })),
      shownPlaceIds: [...session.shownPlaceIds, ...result.picks.map((p) => p.place.id)],
      seed,
    })
    .where(eq(dailySessions.id, session.id))
    .returning()
    .get();
  return { session: updated, result };
}

// ── Slack card state (written by the Slack adapter) ──────────────────────────

export function saveSlackCard(
  db: DB,
  sessionId: string,
  card: { ts?: string; lines: SlackCardLine[] },
): void {
  db.update(dailySessions)
    .set({ ...(card.ts ? { slackTs: card.ts } : {}), slackCard: card.lines })
    .where(eq(dailySessions.id, sessionId))
    .run();
}

export function markFeedbackSent(db: DB, sessionId: string, now: Date): void {
  db.update(dailySessions)
    .set({ feedbackSentAt: now })
    .where(eq(dailySessions.id, sessionId))
    .run();
}

/** The most recent day whose lunch card went out to Slack. */
export function latestCardSession(db: DB, teamId: string): DailySession | null {
  return (
    db
      .select()
      .from(dailySessions)
      .where(and(eq(dailySessions.teamId, teamId), isNotNull(dailySessions.slackTs)))
      .orderBy(desc(dailySessions.date))
      .get() ?? null
  );
}

export function sessionBySlackTs(db: DB, teamId: string, ts: string): DailySession | null {
  return (
    db
      .select()
      .from(dailySessions)
      .where(and(eq(dailySessions.teamId, teamId), eq(dailySessions.slackTs, ts)))
      .get() ?? null
  );
}
