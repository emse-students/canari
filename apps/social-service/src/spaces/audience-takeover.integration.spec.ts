/**
 * ONE CAMPUS, TWO BDEs: A BDE CANNOT TAKE OVER THE OTHER'S ASSOCIATION, against a REAL PostgreSQL.
 *
 * Governance is by PARENT since WP-D2 (`holdsBdeFlagOverSql`); it was read from reach, and the
 * audience bound per CAMPUS before that. So an officer of the BDE governing (ICM, saint-etienne) could
 * rewrite the audience of an association reaching only (ISMIN, saint-etienne) - governed by another
 * BDE - into its own space, become its super-admin, then seat itself there; and a whole-campus rule
 * made BOTH BDEs its super-admins. This file runs the real standing SQL (`BDE_SPACE_STANDINGS_SQL`,
 * `ENTITY_GOVERNOR_SPACE_STANDINGS_SQL`) and the real governance SQL (`HOLDS_BDE_FLAG_OVER_SQL`) and
 * feeds them to the policies that decide (`assertBdeMayWriteAudience`, `grantCeiling`).
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like `bde.integration.spec.ts`; CI's `test-social-integration`
 * sets it. Locally:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- audience-takeover.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
import { eventSliceSetupSql } from './event-slices.it-fixture';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { ForbiddenException, HttpException, Logger } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { AssociationsService } from '../associations/associations.service';
import { GlobalAdminOrAssociationRoleGuard } from '../associations/guards/global-admin-or-association-role.guard';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { flagsBeyondCeiling, grantCeiling } from '../associations/member-flag-ceiling';
import { assertBdeMayWriteAudience, type SpaceStanding } from './audience-policy';
import {
  BDE_SPACE_STANDINGS_SQL,
  ENTITY_GOVERNOR_SPACE_STANDINGS_SQL,
  HOLDS_BDE_AGENDA_RIGHT_OVER_SQL,
  HOLDS_BDE_FLAG_OVER_SQL,
} from './bde';
import { AssociationAudience } from './association-audience.entity';
import { SpacesService } from './spaces.service';
import { ACTIVITY_DUMP_SQL, settledFlag, untilWaiting } from '../common/lock-wait.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (name: string) => readFileSync(join(__dirname, '..', 'migrations', name), 'utf8');

const { MANAGE_ASSO, MANAGE_MEMBERS, POST_AS_ASSO, VALIDATE_EVENTS } = AssociationPermissionFlag;

const A = {
  bdeIcm: '00000000-0000-4000-8000-0000000000d1', // BDE of (ICM, saint-etienne)
  bdeIsmin: '00000000-0000-4000-8000-0000000000d2', // BDE of every OTHER saint-etienne space
  clubIcm: '00000000-0000-4000-8000-0000000000e1', // reaches (ICM, saint-etienne) only
  clubIsmin: '00000000-0000-4000-8000-0000000000e2', // reaches (ISMIN, saint-etienne) only
  school: '00000000-0000-4000-8000-0000000000e3', // an INSTITUTION reaching (ICM, saint-etienne)
  schoolIsmin: '00000000-0000-4000-8000-0000000000e4', // an INSTITUTION reaching (ISMIN, s-e) only
  clubWide: '00000000-0000-4000-8000-0000000000e5', // reaches the WHOLE of saint-etienne
} as const;

/** The governing parents (WP-D2): each club under one BDE; the BDEs and institutions under nobody. */
const PARENT: Partial<Record<keyof typeof A, keyof typeof A>> = {
  clubIcm: 'bdeIcm',
  clubIsmin: 'bdeIsmin',
  clubWide: 'bdeIcm',
};

/** The refusal's typed code, or null when the call passed. */
const codeOf = (fn: () => void): string | null => {
  try {
    fn();
    return null;
  } catch (e) {
    if (!(e instanceof HttpException)) throw e;
    return (e.getResponse() as { code: string }).code;
  }
};

maybe('one campus with two BDEs, against PostgreSQL', () => {
  const schema = `takeover_it_${Math.random().toString(36).slice(2, 10)}`;
  let client: Client;

  const standings = async (userId: string): Promise<SpaceStanding[]> =>
    (await client.query(BDE_SPACE_STANDINGS_SQL, [userId, MANAGE_ASSO])).rows as SpaceStanding[];
  const rulesOf = async (id: string) =>
    (
      await client.query(
        `SELECT formation, campus FROM association_audiences WHERE "associationId" = $1`,
        [id]
      )
    ).rows as { formation: string | null; campus: string | null }[];
  const governs = async (userId: string, id: string): Promise<boolean> =>
    (await client.query(HOLDS_BDE_FLAG_OVER_SQL, [userId, id, MANAGE_ASSO])).rows[0].holds === true;
  /**
   * The verdict `SpacesService.setAudiences` reaches for a BDE star, from the real SQL: its standings,
   * whether it governs the entity, the rules in force. The typed code, or null when it may write.
   */
  const writeAs = async (
    userId: string,
    id: string,
    submitted: { formation: string | null; campus: string | null }[]
  ): Promise<string | null> => {
    // One after the other: `client` is one connection, which runs one query at a time.
    const spaces = await standings(userId);
    const parentSpaces = (
      await client.query(ENTITY_GOVERNOR_SPACE_STANDINGS_SQL, [id, userId, MANAGE_ASSO])
    ).rows as SpaceStanding[];
    const governed = await governs(userId, id);
    const current = await rulesOf(id);
    return codeOf(() =>
      assertBdeMayWriteAudience('association', spaces, parentSpaces, governed, current, submitted)
    );
  };

  /** Runs `work` with the ICM BDE addressing only the space it governs, then puts its rule back. */
  const withoutIcmCampusRule = async (work: () => Promise<void>) => {
    await client.query('BEGIN');
    try {
      await client.query(
        `DELETE FROM association_audiences WHERE "associationId" = $1 AND formation IS NULL`,
        [A.bdeIcm]
      );
      await work();
    } finally {
      await client.query('ROLLBACK');
    }
  };

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}, public`);
    await client.query(`
      CREATE TABLE associations (id uuid PRIMARY KEY, name varchar NOT NULL,
        "isBDE" boolean NOT NULL DEFAULT false, type varchar NOT NULL DEFAULT 'association',
        "parentAssociationId" uuid, promo integer, archived boolean NOT NULL DEFAULT false);
      CREATE TABLE posts (id uuid PRIMARY KEY);
      CREATE TABLE association_members (id serial PRIMARY KEY, "associationId" uuid NOT NULL,
        "userId" varchar(255) NOT NULL, permissions integer NOT NULL DEFAULT 0);
    `);
    for (const [key, id] of Object.entries(A)) {
      await client.query(`INSERT INTO associations (id, name, type) VALUES ($1, $2, $3)`, [
        id,
        key,
        key.startsWith('school') ? 'institution' : 'association',
      ]);
    }
    for (const [child, parent] of Object.entries(PARENT)) {
      await client.query(`UPDATE associations SET "parentAssociationId" = $2 WHERE id = $1`, [
        A[child as keyof typeof A],
        A[parent],
      ]);
    }
    await client.query(migration('071_spaces.sql'));
    await client.query(migration('072_drop_is_bde.sql'));
    await client.query(`DELETE FROM association_audiences`);
    const rules: [string, string | null, string][] = [
      [A.bdeIcm, 'ICM', 'saint-etienne'],
      // The production shape: one BDE's WHOLE-CAMPUS rule reaches the other BDE's spaces.
      [A.bdeIcm, null, 'saint-etienne'],
      [A.bdeIsmin, 'ISMIN', 'saint-etienne'],
      [A.clubWide, null, 'saint-etienne'],
      [A.clubIcm, 'ICM', 'saint-etienne'],
      [A.clubIsmin, 'ISMIN', 'saint-etienne'],
      [A.school, 'ICM', 'saint-etienne'],
      [A.schoolIsmin, 'ISMIN', 'saint-etienne'],
    ];
    for (const [id, formation, campus] of rules) {
      await client.query(
        `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, $2, $3)`,
        [id, formation, campus]
      );
    }
    await client.query(
      `UPDATE spaces SET "bdeAssociationId" = $1 WHERE campus = 'saint-etienne' AND formation = 'ICM'`,
      [A.bdeIcm]
    );
    await client.query(
      `UPDATE spaces SET "bdeAssociationId" = $1 WHERE campus = 'saint-etienne' AND formation <> 'ICM'`,
      [A.bdeIsmin]
    );
    await client.query(
      `INSERT INTO association_members ("associationId", "userId", permissions) VALUES
        ($1, 'icmOfficer', $3), ($2, 'isminOfficer', $3)`,
      [A.bdeIcm, A.bdeIsmin, MANAGE_ASSO | MANAGE_MEMBERS | VALIDATE_EVENTS]
    );
    // WP-E: the per-slice agenda tables, the seeding trigger and migration 261's backfill of what was seeded.
    await client.query(eventSliceSetupSql());
  });

  afterAll(async () => {
    if (!client) return;
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  });

  it('the ICM BDE does not govern the ISMIN club, so it seats nobody there with any flag', async () => {
    expect(await governs('icmOfficer', A.clubIsmin)).toBe(false);
    expect(await governs('isminOfficer', A.clubIsmin)).toBe(true);
    // Not a member of the club either: its ceiling there is empty, so a self-grant is beyond it.
    const ceiling = grantCeiling({
      isGlobalAdmin: false,
      isSuperAdminOf: await governs('icmOfficer', A.clubIsmin),
      ownPermissions: 0,
    });
    expect(flagsBeyondCeiling(ceiling, 0, POST_AS_ASSO)).toBe(POST_AS_ASSO);
  });

  it("refuses the takeover: the ICM BDE rewriting the ISMIN club's audience into its own space", async () => {
    // It does not govern the club, so it writes nothing there - adding its own space included.
    expect(
      await writeAs('icmOfficer', A.clubIsmin, [
        { formation: 'ISMIN', campus: 'saint-etienne' },
        { formation: 'ICM', campus: 'saint-etienne' },
      ])
    ).toBe('AUDIENCE_OUTSIDE_BDE_CAMPUS');
  });

  it("gives a child its BDE's own audience back, beyond what the BDE governs (owner, 2026-12-17)", async () => {
    expect(
      await writeAs('icmOfficer', A.clubIcm, [{ formation: null, campus: 'saint-etienne' }])
    ).toBeNull();
    // The bound is the BDE's audience, not its campus: without that rule the same write is refused.
    await withoutIcmCampusRule(async () => {
      expect(
        await writeAs('icmOfficer', A.clubIcm, [{ formation: null, campus: 'saint-etienne' }])
      ).toBe('AUDIENCE_RULE_BEYOND_BDE_SPACES');
    });
  });

  it('never lets a BDE widen ITSELF through its own audience: that stays bounded by what it governs', async () => {
    expect(
      await writeAs('icmOfficer', A.bdeIcm, [
        { formation: 'ICM', campus: 'saint-etienne' },
        { formation: null, campus: 'saint-etienne' },
        { formation: 'ISMIN', campus: 'saint-etienne' },
      ])
    ).toBe('AUDIENCE_RULE_BEYOND_BDE_SPACES');
  });

  it('lets a BDE edit its own association within its spaces', async () => {
    expect(
      await writeAs('icmOfficer', A.clubIcm, [{ formation: 'ICM', campus: 'saint-etienne' }])
    ).toBeNull();
    // ... and not send it where the BDE neither governs nor addresses anyone.
    expect(
      await writeAs('icmOfficer', A.clubIcm, [
        { formation: 'ICM', campus: 'saint-etienne' },
        { formation: 'ICM', campus: 'gardanne' },
      ])
    ).toBe('AUDIENCE_RULE_BEYOND_BDE_SPACES');
  });

  /**
   * "Un BDE n'est géré par personne" (owner, 2026-11-03). The ICM BDE's whole-campus rule reaches
   * the ISMIN BDE's spaces, so the space rule alone made the ISMIN officer the uncapped super-admin
   * of the ICM BDE.
   */
  it('governs a BDE only from inside it, whatever spaces its audience reaches', async () => {
    expect(await governs('isminOfficer', A.bdeIcm)).toBe(false);
    expect(await governs('icmOfficer', A.bdeIcm)).toBe(true);
    expect(await governs('icmOfficer', A.bdeIsmin)).toBe(false);
    expect(await governs('isminOfficer', A.bdeIsmin)).toBe(true);
    // No uncapped tier, so a self-grant there is beyond the ISMIN officer's (empty) ceiling.
    const ceiling = grantCeiling({
      isGlobalAdmin: false,
      isSuperAdminOf: await governs('isminOfficer', A.bdeIcm),
      ownPermissions: 0,
    });
    expect(flagsBeyondCeiling(ceiling, 0, MANAGE_ASSO)).toBe(MANAGE_ASSO);
    // Nor may it touch that BDE's audience.
    expect(
      await writeAs('isminOfficer', A.bdeIcm, [{ formation: 'ICM', campus: 'saint-etienne' }])
    ).toBe('AUDIENCE_OUTSIDE_BDE_CAMPUS');
    // The agenda is not management: the ICM BDE's events target the ISMIN spaces too.
    const agenda = await client.query(HOLDS_BDE_AGENDA_RIGHT_OVER_SQL, ['isminOfficer', A.bdeIcm]);
    expect(agenda.rows[0].holds).toBe(true);
  });

  /**
   * THE P1 RESIDUAL WP-D2 CLOSES: clubWide's whole-campus rule reaches BOTH BDEs' spaces, so the
   * reach-based predicate made both officers its uncapped super-admins. Its parent is the ICM BDE.
   */
  it('a whole-campus rule on a shared campus makes only the PARENT govern (WP-D2)', async () => {
    expect(await governs('icmOfficer', A.clubWide)).toBe(true);
    expect(await governs('isminOfficer', A.clubWide)).toBe(false);
    // ... nor does the ISMIN BDE gain it by the platform admin widening the audience further.
    expect(
      await writeAs('isminOfficer', A.clubWide, [
        { formation: null, campus: 'saint-etienne' },
        { formation: 'ISMIN', campus: 'saint-etienne' },
      ])
    ).toBe('AUDIENCE_OUTSIDE_BDE_CAMPUS');
  });

  it('a parent writes inside ITS OWN spaces, not those of another BDE its officer also manages', async () => {
    await withoutIcmCampusRule(async () => {
      // The ICM officer is ALSO an officer of the ISMIN BDE: it reads across both, but clubIcm's
      // parent is the ICM BDE, so the ISMIN space stays outside what it may add (G8, D1).
      await client.query(
        `INSERT INTO association_members ("associationId", "userId", permissions) VALUES ($1, 'icmOfficer', $2)`,
        [A.bdeIsmin, MANAGE_ASSO]
      );
      expect(
        await writeAs('icmOfficer', A.clubIcm, [
          { formation: 'ICM', campus: 'saint-etienne' },
          { formation: 'ISMIN', campus: 'saint-etienne' },
        ])
      ).toBe('AUDIENCE_RULE_BEYOND_BDE_SPACES');
    });
  });

  describe('"Lire tout, modifier dans ses espaces" (owner, 2026-11-03)', () => {
    /** The real read path, its association and rule reads answered by this PostgreSQL. */
    const spacesService = () => {
      jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
      const associations = {
        findOne: ({ where }: { where: { id: string } }) =>
          client
            .query(`SELECT id, type FROM associations WHERE id = $1`, [where.id])
            .then((r) => r.rows[0] ?? null),
      };
      const audiences = {
        find: ({ where }: { where: { associationId: string } }) =>
          client
            .query(
              `SELECT formation, campus FROM association_audiences WHERE "associationId" = $1`,
              [where.associationId]
            )
            .then((r) => r.rows),
      };
      const dataSource = {
        query: (sql: string, params: unknown[]) => client.query(sql, params).then((r) => r.rows),
      };
      const unused = undefined as never;
      return new SpacesService(
        unused,
        associations as never,
        audiences as never,
        dataSource as never,
        unused
      );
    };

    it('reads a whole-campus rule its BDE addresses as editable, and another BDE club read-only', async () => {
      const rules = await spacesService().getAudiencesFor(A.clubWide, {
        userId: 'icmOfficer',
        isGlobalAdmin: false,
      });
      expect(rules).toEqual([{ formation: null, campus: 'saint-etienne', editable: true }]);
      // ... and the ISMIN club, which it does not govern, is read all the same.
      const other = await spacesService().getAudiencesFor(A.clubIsmin, {
        userId: 'icmOfficer',
        isGlobalAdmin: false,
      });
      expect(other).toEqual([{ formation: 'ISMIN', campus: 'saint-etienne', editable: false }]);
    });

    it('edits inside its spaces, the wider rule kept as it is', async () => {
      expect(
        await writeAs('icmOfficer', A.clubWide, [
          { formation: null, campus: 'saint-etienne' },
          { formation: 'ICM', campus: 'gardanne' },
        ])
      ).toBe('AUDIENCE_RULE_BEYOND_BDE_SPACES');
      expect(
        await writeAs('icmOfficer', A.clubWide, [
          { formation: null, campus: 'saint-etienne' },
          { formation: 'ICM', campus: 'saint-etienne' },
        ])
      ).toBeNull();
    });

    it("narrows or removes a whole-campus rule its BDE addresses, and not one beyond the BDE's audience", async () => {
      const narrowed = [{ formation: 'ICM', campus: 'saint-etienne' }];
      expect(await writeAs('icmOfficer', A.clubWide, narrowed)).toBeNull();
      expect(await writeAs('icmOfficer', A.clubWide, [])).toBeNull();
      await withoutIcmCampusRule(async () => {
        const refused = 'AUDIENCE_RULE_BEYOND_BDE_SPACES';
        expect(await writeAs('icmOfficer', A.clubWide, narrowed)).toBe(refused);
        expect(await writeAs('icmOfficer', A.clubWide, [])).toBe(refused);
      });
    });

    it('judges a write on the rules it REPLACES: one that waited behind another write is judged on what that one stored', async () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const session = async () => {
        const c = new Client({ connectionString: URL });
        await c.connect();
        await c.query(`SET search_path TO ${schema}, public`);
        return c;
      };
      /**
       * The real write, its transaction and everything read inside it on ONE session of this test.
       * `hold`: the transaction's work is done and its COMMIT waits for `release()` - a write held
       * open at the one point where another may overlap it. `worked` resolves when it got there.
       */
      const writerOn = (on: Client, hold = false) => {
        const manager = {
          query: (sql: string, params: unknown[]) => on.query(sql, params).then((r) => r.rows),
          find: (
            _entity: typeof AssociationAudience,
            { where }: { where: { associationId: string } }
          ) =>
            on
              .query(
                `SELECT formation, campus FROM association_audiences WHERE "associationId" = $1`,
                [where.associationId]
              )
              .then((r) => r.rows),
          delete: (
            _entity: typeof AssociationAudience,
            { associationId }: { associationId: string }
          ) =>
            on.query(`DELETE FROM association_audiences WHERE "associationId" = $1`, [
              associationId,
            ]),
          insert: async (
            _entity: typeof AssociationAudience,
            rows: { associationId: string; formation: string | null; campus: string | null }[]
          ) => {
            for (const r of rows) {
              await on.query(
                `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, $2, $3)`,
                [r.associationId, r.formation, r.campus]
              );
            }
          },
        };
        let release!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        let reached!: () => void;
        const worked = new Promise<void>((resolve) => (reached = resolve));
        const built = spacesService() as unknown as {
          dataSource: { transaction: unknown };
          redis: unknown;
        };
        built.dataSource.transaction = async (
          isolation: string,
          work: (m: typeof manager) => Promise<unknown>
        ) => {
          // The isolation the service names, not this session's default.
          await on.query(`BEGIN ISOLATION LEVEL ${isolation}`);
          try {
            const done = await work(manager);
            reached();
            if (hold) await released;
            await on.query('COMMIT');
            return done;
          } catch (e) {
            await on.query('ROLLBACK');
            throw e;
          }
        };
        built.redis = { incr: async () => 1, deleteByPattern: async () => 0 };
        return { service: built as unknown as SpacesService, release, worked };
      };
      // Two sessions of this test's own: the platform admin's write, held open, and the star's.
      const [adminSession, starSession] = await Promise.all([session(), session()]);
      const starPid = (await starSession.query(`SELECT pg_backend_pid() AS pid`)).rows[0]
        .pid as number;
      const wide = { formation: null, campus: 'saint-etienne' } as const;
      const inside = { formation: 'ICM', campus: 'saint-etienne' } as const;
      const admin = writerOn(adminSession, true);
      const star = writerOn(starSession);
      const settledCode = (write: Promise<unknown>) =>
        write.then(
          () => ({ code: null as string | null }),
          (e: unknown) => {
            if (!(e instanceof HttpException)) throw e;
            return { code: (e.getResponse() as { code: string }).code as string | null };
          }
        );
      let waited: Awaited<ReturnType<typeof untilWaiting>>;
      let starOutcome: { code: string | null };
      let adminOutcome: { code: string | null };
      // Seen by both sessions, so committed: the ICM BDE addresses only the space it governs, which
      // puts the whole-campus rule beyond what it may add.
      await client.query(
        `DELETE FROM association_audiences WHERE "associationId" = $1 AND formation IS NULL`,
        [A.bdeIcm]
      );
      try {
        // The admin removes the whole-campus rule - the one rule of this club beyond the star's
        // spaces - THROUGH THE SERVICE, and its transaction has not committed yet: whatever the
        // star waits behind is what the admin's own write holds, nothing this test took by hand.
        const adminWrite = settledCode(
          admin.service.setAudiences(A.clubWide, [], { userId: 'admin', isGlobalAdmin: true })
        );
        await admin.worked;
        // The star's editor still shows that rule: it submits it back, with one of its own.
        const starWrite = settledCode(
          star.service.setAudiences(A.clubWide, [wide, inside], {
            userId: 'icmOfficer',
            isGlobalAdmin: false,
          })
        );
        try {
          waited = await untilWaiting({
            what: "the star's audience write behind the admin's",
            waiting: async () =>
              (
                await client.query(
                  `SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'`,
                  [starPid]
                )
              ).rows[0].n as number,
            settled: settledFlag(starWrite),
            onAbsent: 'return',
            dump: async () => (await client.query(ACTIVITY_DUMP_SQL)).rows,
          });
        } finally {
          admin.release();
          adminOutcome = await adminWrite;
          starOutcome = await starWrite;
        }
        expect(adminOutcome).toEqual({ code: null });
        expect(waited).toMatchObject({ outcome: 'waiting' });
        // Judged on what the admin stored - no rule: the whole-campus one is now an ADDITION beyond
        // the star's spaces, and nothing is written.
        expect(starOutcome).toEqual({ code: 'AUDIENCE_RULE_BEYOND_BDE_SPACES' });
        expect(await rulesOf(A.clubWide)).toEqual([]);
      } finally {
        await client.query(`DELETE FROM association_audiences WHERE "associationId" = $1`, [
          A.clubWide,
        ]);
        await client.query(
          `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, NULL, 'saint-etienne'), ($2, NULL, 'saint-etienne')`,
          [A.clubWide, A.bdeIcm]
        );
        await Promise.all([adminSession.end(), starSession.end()]);
      }
    });
  });

  describe('an institution has no governing BDE (owner, 2026-11-02)', () => {
    /**
     * The real route guard over a service whose membership reads are this PostgreSQL: the officer is
     * a member of neither entity, so only the BDE tier could admit it.
     */
    const guardFor = () => {
      jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
      const memberRepo = {
        query: (sql: string, params: unknown[]) => client.query(sql, params).then((r) => r.rows),
        findOne: ({ where }: { where: { associationId: string; userId: string } }) =>
          client
            .query(
              `SELECT * FROM association_members WHERE "associationId" = $1 AND "userId" = $2`,
              [where.associationId, where.userId]
            )
            .then((r) => r.rows[0] ?? null),
      };
      const unused = undefined as never;
      const service = new AssociationsService(
        unused, // assoRepo
        memberRepo as never, // memberRepo
        unused, // calendarRepo
        unused, // coOwnerRepo
        unused, // docRepo
        unused, // reviewerGrantRepo
        unused, // postRepo
        unused, // formRepo
        unused, // productRepo
        unused, // redis
        unused, // httpService
        unused, // notifications
        unused, // userTagService
        { enabled: () => false, tell: async () => 0 } as never // lydiaNotifier
      );
      // `PATCH :id { archived }` declares MANAGE_MEMBERS: the archive path.
      const reflector = { get: () => MANAGE_MEMBERS } as unknown as Reflector;
      return { guard: new GlobalAdminOrAssociationRoleGuard(reflector, service), service };
    };
    const archiveAs = (userId: string, id: string) =>
      ({
        switchToHttp: () => ({
          getRequest: () => ({ headers: { 'x-user-id': userId }, params: { id } }),
        }),
        getHandler: () => undefined,
      }) as unknown as ExecutionContext;

    it('refuses the ICM BDE archiving an institution its space reaches', async () => {
      const { guard, service } = guardFor();
      expect(await service.isAssociationSuperAdminOf('icmOfficer', A.school)).toBe(false);
      await expect(guard.canActivate(archiveAs('icmOfficer', A.school))).rejects.toBeInstanceOf(
        ForbiddenException
      );
    });

    it('still admits the same BDE on an association of its space', async () => {
      const { guard } = guardFor();
      await expect(guard.canActivate(archiveAs('icmOfficer', A.clubIcm))).resolves.toBe(true);
    });

    /**
     * E3 (owner, 2026-11-02): a BDE MAY delete an association or list that depends on it. The delete
     * route (`DELETE :id`) asks exactly `isAssociationSuperAdminOf`, then refuses an institution; the
     * child governs no space and has no child, so `assertMayReleaseDependents` lets it through.
     */
    it('opens the delete gate to the PARENT only: never to the other BDE of a shared campus (E3)', async () => {
      const { service } = guardFor();
      expect(await service.isAssociationSuperAdminOf('icmOfficer', A.clubIcm)).toBe(true);
      expect(await service.isAssociationSuperAdminOf('icmOfficer', A.clubWide)).toBe(true);
      // clubWide reaches the ISMIN BDE's spaces too: reach used to open its delete to that BDE.
      expect(await service.isAssociationSuperAdminOf('isminOfficer', A.clubWide)).toBe(false);
      expect(await service.isAssociationSuperAdminOf('isminOfficer', A.clubIcm)).toBe(false);
    });

    /**
     * "Aucun BDE n'a les droits de gestion sur une institution, mais c'est le BDE qui a tous les
     * droits sur l'agenda des formations dont il est le BDE" (owner, 2026-11-03): the agenda follows
     * the spaces an event targets, the management of the institution reaches no BDE.
     */
    it("lets a BDE validate an institution's event targeting its spaces, and still manage nothing of it", async () => {
      const { guard, service } = guardFor();
      expect(await service.mayValidateEventsOf('icmOfficer', A.school)).toBe(true);
      expect(await service.associationsUnderBdeAgendaRight('icmOfficer')).toContain(A.school);
      // The members and profile routes (`MANAGE_MEMBERS`, `PATCH :id`) stay shut to the same officer.
      expect(await service.isAssociationSuperAdminOf('icmOfficer', A.school)).toBe(false);
      expect(await service.mayAct('icmOfficer', A.school, MANAGE_MEMBERS)).toBe(false);
      await expect(guard.canActivate(archiveAs('icmOfficer', A.school))).rejects.toBeInstanceOf(
        ForbiddenException
      );
    });

    it("refuses a BDE an institution's event targeting only another BDE's spaces", async () => {
      const { service } = guardFor();
      expect(await service.mayValidateEventsOf('icmOfficer', A.schoolIsmin)).toBe(false);
      expect(await service.associationsUnderBdeAgendaRight('icmOfficer')).not.toContain(
        A.schoolIsmin
      );
      // The BDE of the spaces it DOES target validates it.
      expect(await service.mayValidateEventsOf('isminOfficer', A.schoolIsmin)).toBe(true);
    });
  });
});
