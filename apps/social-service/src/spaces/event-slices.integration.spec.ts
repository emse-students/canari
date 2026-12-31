/**
 * EVENTS VALIDATED PER SPACE SLICE (WP-E, reform section 4; migration 261) against a REAL PostgreSQL.
 *
 * What it proves:
 *  - THE BACKFILL keeps every existing decision: for each validated or rejected event, one decision
 *    row per governor its ceiling reaches (organiser's rules, an institution's ticks, an ACCEPTED
 *    co-organiser's rules), copying status, author, date and reason; a pending event gets none; an
 *    event reaching no space gets the platform admin's (NULL) slice; a re-run writes nothing;
 *  - the readers see after the migration exactly what they saw before it;
 *  - THE PREDICATES: a space opens an event only once its governor validated it; membership (D21)
 *    reads it whatever the slices say; a viewer who sees proposals also gets the slices still pending
 *    (never a rejected one); the anonymous selection (and so the .ics feed) follows the same rule;
 *  - D4: a date move spends every validation (a refusal stays); a partner joining re-asks only the governors whose set of
 *    spaces changed; a space changing governor leaves the new governor pending (the old one's
 *    decision inert);
 *  - the queue: a PARTLY validated event stays in the other governors' queue, never in a governor's
 *    that already decided; the summary status follows the slices.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like `agenda-reached-spaces.integration.spec.ts`; locally:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- event-slices
 */
import { Client } from 'pg';
import {
  carryPastDecisions,
  clearDecisions,
  decideMoves,
  decideSlices,
  eventSlices,
  governorsHeldBy,
  moveStatusOf,
  recomputeEventSummary,
  settleMove,
  reopenChangedSlices,
  snapshotEventSpaces,
  type DecisionDb,
} from '../associations/event-decisions';
import { calendarEventPendingSql } from '../admin-queues/admin-queue-sql';
import {
  EVENT_SLICES_SCHEMA_SQL,
  MIGRATION_261,
  applyReaderMigrations,
  migration,
} from './event-slices.it-fixture';
import {
  eventReachesSpaceMatchingSql,
  eventVisibleToUserSql,
  eventVisibleToViewerSql,
  associationVisibleToUserSql,
  institutionReachAdmitsUserSql,
  institutionReachNotForStudentsSql,
  institutionReachStaffCampusDoorSql,
  isMemberSql,
  type ReadOpts,
} from './reader-spaces';
import { holdsAgendaRightOverEventSql } from './event-slices';
import { institutionReachHoldsSpaceSql } from './rule-sql';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
// Associations.
const BDE_SE = id(0xb1); // governs ICM x saint-etienne
const BDE_GA = id(0xb2); // governs ISMIN x gardanne
const ASSO_X = id(0xa1); // ICM@SE + ISMIN@GA: two governors
const ASSO_Y = id(0xa2); // ISMIN@SE: an ungoverned space (the platform admin's slice)
const ASSO_M = id(0xa3); // no audience at all: members only
const SCHOOL = id(0xa4); // an institution addressing everyone
const NEW_GOV = id(0xb3); // takes over ICM x saint-etienne in the governor-change test
// Events.
const E_VAL = id(0xe1);
const E_REJ = id(0xe2);
const E_PEND = id(0xe3);
const E_NONE = id(0xe4);
const E_CO = id(0xe5);
const E_INST = id(0xe6);
const E_NEW = id(0xe7);

const T1 = '2026-12-01T10:00:00Z';
const T2 = '2026-12-02T11:00:00Z';

const USERS: Record<
  string,
  { campus: string | null; cursus: object[]; admin?: boolean; posts?: string[] }
> = {
  icmSe: { campus: 'saint-etienne', cursus: [{ formation: 'ICM', campus: 'saint-etienne' }] },
  isminGa: { campus: 'gardanne', cursus: [{ formation: 'ISMIN', campus: 'gardanne' }] },
  isminSe: { campus: 'saint-etienne', cursus: [{ formation: 'ISMIN', campus: 'saint-etienne' }] },
  memberX: { campus: null, cursus: [] }, // a member of ASSO_X, no space
  memberM: { campus: null, cursus: [] }, // a member of ASSO_M, no space
  grantGa: { campus: null, cursus: [] }, // a read grant over the whole gardanne campus
  valSe: { campus: null, cursus: [] }, // VALIDATE_EVENTS in BDE_SE
  valGa: { campus: null, cursus: [] }, // VALIDATE_EVENTS in BDE_GA
  nobody: { campus: 'saint-etienne', cursus: [] },
  staffSe: { campus: 'saint-etienne', cursus: [], posts: ['EMSE'] }, // staff of a campus: the staff-by-campus door
};
const VALIDATE_EVENTS = 1 << 5;
const byFirst = (a: unknown[], b: unknown[]): number => String(a[0]).localeCompare(String(b[0]));

maybe('events validated per space slice against PostgreSQL', () => {
  const schema = `event_slices_it_${Math.random().toString(36).slice(2, 10)}`;
  let client: Client;
  const db: DecisionDb = {
    query: async (sql, params) => (await client.query(sql, params as unknown[])).rows,
  };

  const sees = async (user: string, event: string, opts = {}): Promise<boolean> => {
    const { rows } = await client.query(
      `SELECT EXISTS (SELECT 1 FROM association_calendar_events e JOIN users u ON u.id = $1
         WHERE e.id = $2 AND e.status = 'validated' AND ${eventVisibleToUserSql('e', 'u', opts)}) AS seen`,
      [user, event]
    );
    return rows[0].seen as boolean;
  };
  const seesViewer = async (user: string, event: string, pending = false): Promise<boolean> => {
    const { rows } = await client.query(
      `SELECT EXISTS (SELECT 1 FROM association_calendar_events e
         WHERE e.id = $2 AND ${eventVisibleToViewerSql('e', '$1', pending)}) AS seen`,
      [user, event]
    );
    return rows[0].seen as boolean;
  };
  const decisions = async (event: string) =>
    (
      await client.query(
        `SELECT governor_id AS governor, verdict, decided_by AS "by", decided_at AS "at", reason
           FROM association_calendar_event_decisions WHERE event_id = $1
          ORDER BY governor_id NULLS FIRST`,
        [event]
      )
    ).rows as {
      governor: string | null;
      verdict: string;
      by: string | null;
      at: Date;
      reason: string | null;
    }[];
  const governors = async (event: string) => (await decisions(event)).map((d) => d.governor);

  const insertEvent = (
    eventId: string,
    association: string,
    status: string,
    extra: { by?: string; at?: string; reason?: string; ticks?: string } = {}
  ) =>
    client.query(
      `INSERT INTO association_calendar_events (id, "associationId", title, "startsAt", status,
         "validatedBy", "validatedAt", "rejectedBy", "rejectedAt", "rejectionReason", "reachPublic", "reachSpaces")
       VALUES ($1, $2, 'ev', now() + interval '10 days', $3,
         $4, $5, $6, $7, $8, $9, $10)`,
      [
        eventId,
        association,
        status,
        status === 'validated' ? (extra.by ?? 'val-user') : null,
        status === 'validated' ? (extra.at ?? T1) : null,
        status === 'rejected' ? (extra.by ?? 'rej-user') : null,
        status === 'rejected' ? (extra.at ?? T2) : null,
        status === 'rejected' ? (extra.reason ?? null) : null,
        extra.ticks ? 'all' : null,
        extra.ticks ?? null,
      ]
    );

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}, public`);
    await client.query(EVENT_SLICES_SCHEMA_SQL);
    await applyReaderMigrations(client);
    for (const [aid, name, type] of [
      [BDE_SE, 'BDE Saint-Etienne', 'association'],
      [BDE_GA, 'BDE Gardanne', 'association'],
      [NEW_GOV, 'Nouveau BDE', 'association'],
      [ASSO_X, 'X', 'association'],
      [ASSO_Y, 'Y', 'association'],
      [ASSO_M, 'M', 'association'],
      [SCHOOL, 'School', 'institution'],
    ]) {
      await client.query(`INSERT INTO associations (id, name, type) VALUES ($1, $2, $3)`, [
        aid,
        name,
        type,
      ]);
    }
    await client.query(
      `UPDATE spaces SET "bdeAssociationId" = $1 WHERE formation = 'ICM' AND campus = 'saint-etienne'`,
      [BDE_SE]
    );
    await client.query(
      `UPDATE spaces SET "bdeAssociationId" = $1 WHERE formation = 'ISMIN' AND campus = 'gardanne'`,
      [BDE_GA]
    );
    await client.query(
      `INSERT INTO association_audiences ("associationId", formation, campus) VALUES
         ($1, 'ICM', 'saint-etienne'), ($1, 'ISMIN', 'gardanne'),
         ($2, 'ISMIN', 'saint-etienne'),
         ($3, NULL, NULL)`,
      [ASSO_X, ASSO_Y, SCHOOL]
    );
    for (const [uid, u] of Object.entries(USERS)) {
      await client.query(
        `INSERT INTO users (id, campus, cursus, admin, posts) VALUES ($1, $2, $3, $4, $5)`,
        [uid, u.campus, JSON.stringify(u.cursus), u.admin ?? false, u.posts ?? []]
      );
    }
    await client.query(
      `INSERT INTO association_members ("associationId", "userId", permissions) VALUES
         ($1, 'memberX', 0), ($2, 'memberM', 0), ($3, 'valSe', ${VALIDATE_EVENTS}), ($4, 'valGa', ${VALIDATE_EVENTS})`,
      [ASSO_X, ASSO_M, BDE_SE, BDE_GA]
    );
    await client.query(
      `INSERT INTO read_grants (user_id, campus, formation, granted_by) VALUES ('grantGa', 'gardanne', NULL, 'admin')`
    );

    // THE STATE BEFORE THE MIGRATION: one status per event, decided as a whole.
    await insertEvent(E_VAL, ASSO_X, 'validated');
    await insertEvent(E_REJ, ASSO_X, 'rejected', { reason: 'salle prise' });
    await insertEvent(E_PEND, ASSO_X, 'pending');
    await insertEvent(E_NONE, ASSO_M, 'validated', { by: 'older-validator' });
    await insertEvent(E_CO, ASSO_X, 'validated');
    await client.query(
      `INSERT INTO association_calendar_event_co_owners (event_id, association_id) VALUES ($1, $2)`,
      [E_CO, ASSO_Y]
    );
    // The School's event ticking ONE space (ICM x saint-etienne) of its audience.
    await insertEvent(E_INST, SCHOOL, 'validated', {
      ticks: JSON.stringify([{ formation: 'ICM', campus: 'saint-etienne' }]),
    });
    await client.query(migration(MIGRATION_261));
  });

  afterAll(async () => {
    if (!client) return;
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  });

  describe('the backfill of migration 261', () => {
    it('gives a validated event one decision per governor of its ceiling, copying author and date', async () => {
      const rows = await decisions(E_VAL);
      expect(rows.map((r) => r.governor).sort()).toEqual([BDE_GA, BDE_SE].sort());
      for (const r of rows) {
        expect(r.verdict).toBe('validated');
        expect(r.by).toBe('val-user');
        expect(r.at.toISOString()).toBe(new Date(T1).toISOString());
      }
    });

    it('copies a rejection with its reason, and gives a pending event none', async () => {
      const rows = await decisions(E_REJ);
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.verdict === 'rejected' && r.reason === 'salle prise')).toBe(true);
      expect(rows.every((r) => r.by === 'rej-user')).toBe(true);
      expect(await decisions(E_PEND)).toEqual([]);
    });

    it("gives an event that reaches no space the platform admin's slice (NULL governor)", async () => {
      const rows = await decisions(E_NONE);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        governor: null,
        verdict: 'validated',
        by: 'older-validator',
      });
    });

    it("counts an ACCEPTED co-organiser's spaces: its ungoverned space is the admin's slice", async () => {
      expect(new Set(await governors(E_CO))).toEqual(new Set([null, BDE_GA, BDE_SE]));
    });

    it("narrows an institution's event to the ticked space: one governor, not every space", async () => {
      expect(await governors(E_INST)).toEqual([BDE_SE]);
    });

    it('is idempotent: a re-run writes nothing over what is there', async () => {
      const before = (
        await client.query(`SELECT count(*)::int AS n FROM association_calendar_event_decisions`)
      ).rows[0].n;
      await client.query(migration(MIGRATION_261));
      const after = (
        await client.query(`SELECT count(*)::int AS n FROM association_calendar_event_decisions`)
      ).rows[0].n;
      expect(after).toBe(before);
      expect(before).toBe(2 + 2 + 0 + 1 + 3 + 1);
    });

    it('leaves the summary status of every event as it was', async () => {
      const { rows } = await client.query(
        `SELECT id, status FROM association_calendar_events ORDER BY id`
      );
      expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({
        [E_VAL]: 'validated',
        [E_REJ]: 'rejected',
        [E_PEND]: 'pending',
        [E_NONE]: 'validated',
        [E_CO]: 'validated',
        [E_INST]: 'validated',
      });
    });

    it('keeps every reader seeing exactly what they saw before the slices', async () => {
      // Before: a validated event was seen by whoever its audience reached (a space, a member, a grant).
      expect(await sees('icmSe', E_VAL)).toBe(true);
      expect(await sees('isminGa', E_VAL)).toBe(true);
      expect(await sees('grantGa', E_VAL, { readGrants: true })).toBe(true);
      expect(await sees('memberX', E_VAL)).toBe(true);
      expect(await sees('isminSe', E_VAL)).toBe(false);
      expect(await sees('nobody', E_VAL)).toBe(false);
      // A co-organised event reaches the partner's space too.
      expect(await sees('isminSe', E_CO)).toBe(true);
      // The members-only event reads through D21 alone.
      expect(await sees('memberM', E_NONE)).toBe(true);
      expect(await sees('icmSe', E_NONE)).toBe(false);
      // The institution's ticked space only.
      expect(await sees('icmSe', E_INST)).toBe(true);
      expect(await sees('isminGa', E_INST)).toBe(false);
      // Rejected and pending events are read by nobody through a space.
      expect(await sees('icmSe', E_REJ)).toBe(false);
      expect(await sees('icmSe', E_PEND)).toBe(false);
    });
  });

  describe('equivalence with the door-only rule over the whole population', () => {
    /**
     * A LITERAL COPY of `eventVisibleToUserSql` as it stood on main before WP-E (no slice door), sharing nothing
     * with the backfill or the new predicate except the unchanged building blocks it was made of.
     */
    const legacyEventVisibleToUserSql = (event: string, user: string): string => {
      const opts = { readGrants: true } as ReadOpts;
      const grantGuard = institutionReachNotForStudentsSql(event);
      const coOpts: ReadOpts = { ...opts, grantGuard };
      const ownOpts: ReadOpts = {
        ...coOpts,
        spaceFilter: (space) => institutionReachHoldsSpaceSql(event, space),
      };
      const coOrganiserMember = `EXISTS (SELECT 1 FROM association_calendar_event_co_owners vis_comember
      WHERE vis_comember.event_id = ${event}.id
        AND ${isMemberSql('vis_comember.association_id', user)})`;
      return `((${institutionReachAdmitsUserSql(event, user)} OR ${coOrganiserMember})
    AND (${associationVisibleToUserSql(`${event}."associationId"`, user, ownOpts)}
    OR ${institutionReachStaffCampusDoorSql(event, user)}
    OR EXISTS (SELECT 1 FROM association_calendar_event_co_owners vis_coorg
      WHERE vis_coorg.event_id = ${event}.id
        AND ${associationVisibleToUserSql('vis_coorg.association_id', user, coOpts)})))`;
    };
    const matrix = async (predicate: (e: string, u: string) => string): Promise<string[]> => {
      const out: string[] = [];
      for (const user of Object.keys(USERS)) {
        for (const event of [E_VAL, E_REJ, E_PEND, E_NONE, E_CO, E_INST]) {
          const { rows } = await client.query(
            `SELECT EXISTS (SELECT 1 FROM association_calendar_events e JOIN users u ON u.id = $1
               WHERE e.id = $2 AND e.status = 'validated' AND ${predicate('e', 'u')}) AS seen`,
            [user, event]
          );
          out.push(`${user}|${event}|${rows[0].seen}`);
        }
      }
      return out;
    };

    it('every (user, event) pair reads as before: the backfilled decisions change nothing', async () => {
      const before = await matrix(legacyEventVisibleToUserSql);
      const after = await matrix((e, u) => eventVisibleToUserSql(e, u, { readGrants: true }));
      expect(after).toEqual(before);
      // The matrix is not vacuous: some pairs are seen, some are not, staff by campus included.
      expect(before.some((l) => l.endsWith('|true'))).toBe(true);
      expect(before.some((l) => l.endsWith('|false'))).toBe(true);
      expect(before).toContain(`staffSe|${E_INST}|true`);
    });
  });

  describe('a moved session is decided per slice, and a slice that refused the event leaves the move', () => {
    const E_MV = id(0xea);
    const move = id(0x4d);
    const moveStatus = async () =>
      (
        await client.query(
          `SELECT move_status FROM association_calendar_event_exceptions WHERE id = $1`,
          [move]
        )
      ).rows[0].move_status as string;
    beforeEach(async () => {
      await insertEvent(E_MV, ASSO_X, 'pending');
      await client.query(
        `INSERT INTO association_calendar_event_exceptions (id, event_id, move_status) VALUES ($1, $2, 'pending')`,
        [move, E_MV]
      );
    });
    afterEach(async () => {
      await client.query(`DELETE FROM association_calendar_event_exceptions WHERE id = $1`, [move]);
      await client.query(`DELETE FROM association_calendar_event_decisions WHERE event_id = $1`, [
        E_MV,
      ]);
      await client.query(`DELETE FROM association_calendar_events WHERE id = $1`, [E_MV]);
    });

    it('waits for EVERY slice that shows the event', async () => {
      await decideSlices(db, E_MV, [BDE_SE, BDE_GA], 'validated', 'v');
      await decideMoves(db, [move], [BDE_SE], 'validated', 'v');
      expect(await settleMove(db, E_MV, move)).toBe('pending');
      await decideMoves(db, [move], [BDE_GA], 'validated', 'v');
      expect(await settleMove(db, E_MV, move)).toBe('validated');
      expect(await moveStatus()).toBe('validated');
    });

    it('a slice that REJECTED the event is left out: the others decide, it never blocks the move', async () => {
      await decideSlices(db, E_MV, [BDE_GA], 'rejected', 'v', 'non');
      await decideSlices(db, E_MV, [BDE_SE], 'validated', 'v');
      await decideMoves(db, [move], [BDE_SE], 'validated', 'v');
      expect(await settleMove(db, E_MV, move)).toBe('validated');
    });

    it('when every slice refused the event nobody shows it, so the move is refused', async () => {
      await decideSlices(db, E_MV, [BDE_SE, BDE_GA], 'rejected', 'v', 'non');
      expect(await settleMove(db, E_MV, move)).toBe('rejected');
      expect(await moveStatus()).toBe('rejected');
    });
  });

  describe('an ABSENT viewer (the card of an event on a public post)', () => {
    const card = async (event: string): Promise<boolean> =>
      (
        await client.query(
          `SELECT ${eventVisibleToViewerSql('e', 'NULL')} AS seen FROM association_calendar_events e WHERE e.id = $1`,
          [event]
        )
      ).rows[0].seen as boolean;

    it('is granted what the public agenda grants: a public event a validated slice reaches', async () => {
      expect(await card(E_VAL)).toBe(true);
      expect(await card(E_INST)).toBe(true);
    });

    it('is refused a pending or refused event, a members-only one, and a students-only or staff one', async () => {
      expect(await card(E_PEND)).toBe(false);
      expect(await card(E_REJ)).toBe(false);
      expect(await card(E_NONE)).toBe(false);
      for (const reach of ['students', 'staff']) {
        await client.query(
          `UPDATE association_calendar_events SET "reachPublic" = $2 WHERE id = $1`,
          [E_INST, reach]
        );
        expect(await card(E_INST)).toBe(false);
      }
      await client.query(
        `UPDATE association_calendar_events SET "reachPublic" = 'all' WHERE id = $1`,
        [E_INST]
      );
    });
  });

  describe('the per-slice predicates', () => {
    beforeAll(async () => {
      await insertEvent(E_NEW, ASSO_X, 'pending');
    });

    it('a pending event is read through no space', async () => {
      expect(await sees('icmSe', E_NEW)).toBe(false);
      expect(await sees('isminGa', E_NEW)).toBe(false);
    });

    it("one governor's validation opens ONLY its own spaces, and the summary follows", async () => {
      await decideSlices(db, E_NEW, [BDE_SE], 'validated', 'valSe');
      expect(await recomputeEventSummary(db, E_NEW)).toBe('validated');
      expect(await sees('icmSe', E_NEW)).toBe(true);
      expect(await sees('isminGa', E_NEW)).toBe(false);
      expect(await sees('grantGa', E_NEW, { readGrants: true })).toBe(false);
      // Membership is no space: the organiser's member reads it as soon as ANY slice is validated.
      expect(await sees('memberX', E_NEW)).toBe(true);
    });

    it('a viewer who sees proposals also gets a slice still pending - never a rejected one', async () => {
      expect(await seesViewer('isminGa', E_NEW, false)).toBe(false);
      expect(await seesViewer('isminGa', E_NEW, true)).toBe(true);
      await decideSlices(db, E_NEW, [BDE_GA], 'rejected', 'valGa', 'pas de salle');
      await recomputeEventSummary(db, E_NEW);
      expect(await seesViewer('isminGa', E_NEW, true)).toBe(false);
      expect(await seesViewer('icmSe', E_NEW, true)).toBe(true);
    });

    it('the anonymous selection (the .ics feed) follows the validated slices', async () => {
      const reach = async (campus: string): Promise<boolean> =>
        (
          await client.query(
            `SELECT EXISTS (SELECT 1 FROM association_calendar_events e WHERE e.id = $1
               AND ${eventReachesSpaceMatchingSql('e', { campus: '$2', formation: null })}) AS ok`,
            [E_NEW, campus]
          )
        ).rows[0].ok as boolean;
      expect(await reach('saint-etienne')).toBe(true);
      expect(await reach('gardanne')).toBe(false);
      await decideSlices(db, E_NEW, [BDE_GA], 'validated', 'valGa');
      await recomputeEventSummary(db, E_NEW);
      expect(await reach('gardanne')).toBe(true);
    });

    it('summary: rejected only when EVERY slice is, validated if any is', async () => {
      await decideSlices(db, E_NEW, [BDE_SE, BDE_GA], 'rejected', 'x', 'non');
      expect(await recomputeEventSummary(db, E_NEW)).toBe('rejected');
      await decideSlices(db, E_NEW, [BDE_GA], 'validated', 'valGa');
      expect(await recomputeEventSummary(db, E_NEW)).toBe('validated');
    });

    it('the slices read: who validated, who refused and why, who is still asked', async () => {
      await clearDecisions(db, E_NEW, 'date_moved');
      await decideSlices(db, E_NEW, [BDE_GA], 'rejected', 'valGa', 'complet');
      const slices = await eventSlices(db, E_NEW);
      expect(slices.map((s) => [s.governorName, s.verdict, s.reason]).sort(byFirst)).toEqual(
        [
          ['BDE Gardanne', 'rejected', 'complet'],
          ['BDE Saint-Etienne', 'pending', null],
        ].sort(byFirst)
      );
    });

    it('a governor holds the right on the slices of its own spaces only', async () => {
      expect(await governorsHeldBy(db, E_NEW, 'valSe')).toEqual([BDE_SE]);
      expect(await governorsHeldBy(db, E_NEW, 'valGa')).toEqual([BDE_GA]);
      expect(await governorsHeldBy(db, E_NEW, 'memberX')).toEqual([]);
    });
  });

  describe('D4: what a change re-opens', () => {
    it('a DATE move clears every slice: the whole event is pending again', async () => {
      await decideSlices(db, E_VAL, [BDE_SE, BDE_GA], 'validated', 'v');
      const removed = await clearDecisions(db, E_VAL, 'date_moved');
      expect(removed.sort()).toEqual([BDE_GA, BDE_SE].sort());
      expect(await recomputeEventSummary(db, E_VAL)).toBe('pending');
      expect(await sees('icmSe', E_VAL)).toBe(false);
      // Restored for the next tests.
      await decideSlices(db, E_VAL, [BDE_SE, BDE_GA], 'validated', 'val-user');
      await recomputeEventSummary(db, E_VAL);
    });

    it('a DATE move clears EVERY decision, refusals included (owner, 2026-12-28)', async () => {
      await decideSlices(db, E_VAL, [BDE_SE], 'validated', 'v');
      await decideSlices(db, E_VAL, [BDE_GA], 'rejected', 'v', 'no');
      const removed = await clearDecisions(db, E_VAL, 'date_moved');
      expect(removed.sort()).toEqual([BDE_GA, BDE_SE].sort());
      expect(await decisions(E_VAL)).toEqual([]);
      // Restored for the next tests.
      await decideSlices(db, E_VAL, [BDE_SE, BDE_GA], 'validated', 'val-user');
      await recomputeEventSummary(db, E_VAL);
    });

    it('a space GAINED by a slice re-asks it: validations go, a refusal stays', async () => {
      await decideSlices(db, E_VAL, [BDE_SE], 'validated', 'v');
      await decideSlices(db, E_VAL, [BDE_GA], 'rejected', 'v', 'no');
      const removed = await clearDecisions(db, E_VAL, 'space_added', [BDE_SE, BDE_GA], 'validated');
      expect(removed).toEqual([BDE_SE]);
      expect((await decisions(E_VAL)).map((d) => [d.governor, d.verdict])).toEqual([
        [BDE_GA, 'rejected'],
      ]);
      await decideSlices(db, E_VAL, [BDE_SE, BDE_GA], 'validated', 'val-user');
      await recomputeEventSummary(db, E_VAL);
    });

    it('an ENDED event keeps its visibility when a space changes governor', async () => {
      const past = id(0xe9);
      await insertEvent(past, ASSO_X, 'validated');
      await client.query(
        `UPDATE association_calendar_events SET "startsAt" = now() - interval '20 days' WHERE id = $1`,
        [past]
      );
      await decideSlices(db, past, [BDE_SE, BDE_GA], 'validated', 'v');
      const icm = (
        await client.query(
          `SELECT id FROM spaces WHERE formation = 'ICM' AND campus = 'saint-etienne'`
        )
      ).rows[0].id as string;
      await client.query(`UPDATE spaces SET "bdeAssociationId" = $2 WHERE id = $1`, [icm, NEW_GOV]);
      expect(await carryPastDecisions(db, new Map([[icm, BDE_SE]]))).toBe(1);
      expect((await decisions(past)).map((d) => d.governor)).toContain(NEW_GOV);
      // Running it again writes nothing (the new governor already holds a decision).
      expect(await carryPastDecisions(db, new Map([[icm, BDE_SE]]))).toBe(0);
      await client.query(`UPDATE spaces SET "bdeAssociationId" = $2 WHERE id = $1`, [icm, BDE_SE]);
      await client.query(`DELETE FROM association_calendar_event_decisions WHERE event_id = $1`, [
        past,
      ]);
      await client.query(`DELETE FROM association_calendar_events WHERE id = $1`, [past]);
    });

    it('a moved session is applied only when EVERY slice validated it, refused on any refusal', () => {
      const v = (g: string | null) => ({
        governor_id: g,
        verdict: 'validated' as const,
        reason: null,
      });
      const r = (g: string | null) => ({
        governor_id: g,
        verdict: 'rejected' as const,
        reason: 'non',
      });
      const gov = [BDE_SE, BDE_GA];
      expect(moveStatusOf(gov, []).status).toBe('pending');
      expect(moveStatusOf(gov, [v(BDE_SE)]).status).toBe('pending');
      expect(moveStatusOf(gov, [v(BDE_SE), v(BDE_GA)]).status).toBe('validated');
      expect(moveStatusOf(gov, [v(BDE_SE), r(BDE_GA)])).toEqual({
        status: 'rejected',
        reason: 'non',
      });
      expect(moveStatusOf([], [v(null)]).status).toBe('pending');
    });

    it('a partner joining re-asks ONLY the governors whose set of spaces GAINED a space', async () => {
      // E_VAL: BDE_SE and BDE_GA validated. Y (ISMIN@SE, ungoverned) joins: only the admin's slice is new.
      const before = await snapshotEventSpaces(db, E_VAL);
      await client.query(
        `INSERT INTO association_calendar_event_co_owners (event_id, association_id) VALUES ($1, $2)`,
        [E_VAL, ASSO_Y]
      );
      const { changed, removed } = await reopenChangedSlices(
        db,
        E_VAL,
        before,
        'coorganiser_joined'
      );
      expect(changed).toEqual([null]);
      expect(removed).toEqual([]);
      // The others stand: both existing readers keep the event, the new space does not have it yet.
      expect(await sees('icmSe', E_VAL)).toBe(true);
      expect(await sees('isminGa', E_VAL)).toBe(true);
      expect(await sees('isminSe', E_VAL)).toBe(false);
      expect((await eventSlices(db, E_VAL)).map((s) => s.verdict).sort()).toEqual([
        'pending',
        'validated',
        'validated',
      ]);
      // The admin's slice decided: the partner's space opens.
      await decideSlices(db, E_VAL, [null], 'validated', 'admin');
      expect(await sees('isminSe', E_VAL)).toBe(true);
    });

    it('a partner LEAVING spends nothing: a set that only shrank stays validated', async () => {
      // After the previous case Y is a co-organiser and the admin slice has decided: Y withdraws.
      const before = await snapshotEventSpaces(db, E_VAL);
      await client.query(
        `DELETE FROM association_calendar_event_co_owners WHERE event_id = $1 AND association_id = $2`,
        [E_VAL, ASSO_Y]
      );
      const { changed, removed } = await reopenChangedSlices(db, E_VAL, before, 'coorganiser_left');
      expect(changed).toEqual([]);
      expect(removed).toEqual([]);
      expect(await sees('icmSe', E_VAL)).toBe(true);
      expect(await sees('isminGa', E_VAL)).toBe(true);
    });

    it('a space changing governor leaves the new governor pending; the old decision is inert', async () => {
      const before = await snapshotEventSpaces(db, E_VAL);
      await client.query(
        `UPDATE spaces SET "bdeAssociationId" = $1 WHERE formation = 'ICM' AND campus = 'saint-etienne'`,
        [NEW_GOV]
      );
      const { changed } = await reopenChangedSlices(db, E_VAL, before, 'governor_changed');
      expect(changed).toContain(NEW_GOV);
      expect(await sees('icmSe', E_VAL)).toBe(false);
      const slices = await eventSlices(db, E_VAL);
      expect(slices.find((s) => s.governorId === NEW_GOV)?.verdict).toBe('pending');
      expect(slices.some((s) => s.governorId === BDE_SE)).toBe(false);
      await client.query(
        `UPDATE spaces SET "bdeAssociationId" = $1 WHERE formation = 'ICM' AND campus = 'saint-etienne'`,
        [BDE_SE]
      );
    });
  });

  describe('the validators queue', () => {
    it('a partly validated event waits only for the governors that have not decided', async () => {
      await insertEvent(id(0xe8), ASSO_X, 'pending');
      await decideSlices(db, id(0xe8), [BDE_SE], 'validated', 'valSe');
      await recomputeEventSummary(db, id(0xe8));
      const queue = async (user: string): Promise<boolean> =>
        (
          await client.query(
            `SELECT EXISTS (SELECT 1 FROM association_calendar_events e WHERE e.id = $2
               AND ${calendarEventPendingSql('e')}
               AND ${holdsAgendaRightOverEventSql('$1', 'e', true)}) AS waits`,
            [user, id(0xe8)]
          )
        ).rows[0].waits as boolean;
      expect(await queue('valGa')).toBe(true);
      expect(await queue('valSe')).toBe(false);
      await decideSlices(db, id(0xe8), [BDE_GA], 'rejected', 'valGa', 'non');
      expect(await queue('valGa')).toBe(false);
    });
  });
});
