/**
 * THE PLATFORM ADMIN'S CREATE AND CATALOGUE (`/admin/spaces`, owner 2026-11-02), AGAINST A REAL
 * POSTGRESQL.
 *
 * What a mock cannot prove: that a placement's rules and its first admin land in the SAME
 * transaction as the row (a refused first admin leaves no row), that the derived slug walks to `-2`
 * through the unique index exactly as `POST /associations` does, that the slug preview names the
 * slug the create then takes, and that the keyset page `(name, id) > cursor` neither skips nor
 * repeats a row when names tie.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; locally, against a throwaway
 * PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- admin-create.integration
 *
 * Everything happens in a throwaway schema, dropped at the end. The `users` table is a three-column
 * stand-in, which is all the create reads of it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource, Repository } from 'typeorm';
import { AssociationsService } from './associations.service';
import { Association } from './entities/association.entity';
import { AssociationProduct } from './entities/association-product.entity';
import { AssociationMember, AssociationPermissionFlag } from './entities/association-member.entity';
import { AssociationAudience } from '../spaces/association-audience.entity';
import { Space } from '../spaces/space.entity';
import { ADMIN_ASSOCIATION_ERROR } from './admin-catalogue';
import { INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY, LAST_MEMBER_MANAGER } from './member-flag-ceiling';
import { AUDIENCE_ERROR } from '../spaces/audience-policy';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

/** The admin preset the client sends for an association (`adminPresetFor('association')`). */
const ADMIN_PRESET =
  AssociationPermissionFlag.POST_AS_ASSO |
  AssociationPermissionFlag.PROPOSE_EVENT |
  AssociationPermissionFlag.MANAGE_MEMBERS;

/** The granter of a member write the platform admin makes from the roster editor. */
const PLATFORM_ADMIN = { userId: 'platform-admin', isGlobalAdmin: true };

maybe('platform admin create and catalogue against PostgreSQL', () => {
  const schema = `admin_create_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: AssociationsService;
  let assos: Repository<Association>;
  let members: Repository<AssociationMember>;
  let audiences: Repository<AssociationAudience>;
  let warnSpy: jest.SpyInstance;

  /** The platform admin has NO campus: the explicit placement must not need one. */
  const adminCreate = (
    name: string,
    opts: {
      type?: 'association' | 'list' | 'institution';
      audiences?: {
        formation: 'ICM' | 'ISMIN' | null;
        campus: 'saint-etienne' | 'gardanne' | null;
      }[];
      firstAdmin?: { userId: string; permissions: number };
    } = {}
  ) =>
    service.create({ name, type: opts.type ?? 'association' } as never, 'platform-admin', true, {
      audiences: opts.audiences ?? [],
      firstAdmin: opts.firstAdmin,
    });

  beforeAll(async () => {
    for (const level of ['log', 'debug', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [Association, AssociationAudience, AssociationProduct, AssociationMember, Space],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    await ds.synchronize();
    // The dependency journal (WP-D1) is a migration-only table: a create under a parent writes it.
    await ds.query(
      readFileSync(join(__dirname, '..', 'migrations', '129_dependencies_schema.sql'), 'utf8')
    );
    await ds.query(
      `CREATE TABLE users (id text PRIMARY KEY, campus text, cursus text, posts text[] NOT NULL DEFAULT '{}')`
    );
    await ds.query(
      `INSERT INTO users (id, campus) VALUES ('platform-admin', NULL), ('officer', 'gardanne'), ('bde-star', 'gardanne')`
    );
    assos = ds.getRepository(Association);
    members = ds.getRepository(AssociationMember);
    audiences = ds.getRepository(AssociationAudience);
    const unused = {} as never;
    service = new AssociationsService(
      assos,
      members,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      { incr: () => Promise.resolve(1), deleteByPattern: () => Promise.resolve(0) } as never, // redis: the post-cache sweep after addMember
      unused,
      unused,
      unused,
      { enabled: () => false, tell: async () => 0 } as never // lydiaNotifier
    );
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (ds?.isInitialized) await ds.destroy();
    if (!admin) return;
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  it('creates with NO member at all by default - the platform admin does not become one', async () => {
    const created = await adminCreate('Sans Membre', {
      audiences: [{ formation: null, campus: 'gardanne' }],
    });

    expect(await members.count({ where: { associationId: created.id } })).toBe(0);
    expect(created.createdBy).toBe('platform-admin');
    // Manageable afterwards: adding the first member later works on the empty roster.
    await service.addMember(
      {
        associationId: created.id,
        userId: 'officer',
        role: 'Admin',
        permissions: ADMIN_PRESET,
      },
      PLATFORM_ADMIN
    );
    const roster = await members.find({ where: { associationId: created.id } });
    expect(roster.map((r) => [r.userId, r.sortOrder])).toEqual([['officer', 0]]);
  });

  it('creates with a first admin, in the same transaction, holding the preset sent', async () => {
    const created = await adminCreate('Avec Admin', {
      firstAdmin: { userId: 'officer', permissions: ADMIN_PRESET },
    });

    const roster = await members.find({ where: { associationId: created.id } });
    expect(roster).toHaveLength(1);
    // No title typed by code: the column's own default, as for any member added without one.
    expect(roster[0]).toMatchObject({
      userId: 'officer',
      role: 'Membre',
      permissions: ADMIN_PRESET,
    });
  });

  it('a first admin naming no account is a typed 400 and leaves no row behind', async () => {
    const before = await assos.count();
    await expect(
      adminCreate('Fantome', {
        firstAdmin: { userId: 'nobody', permissions: ADMIN_PRESET },
      })
    ).rejects.toMatchObject({
      response: { code: ADMIN_ASSOCIATION_ERROR.FIRST_ADMIN_UNKNOWN },
    });
    expect(await assos.count()).toBe(before);

    takeLogged('warn', '[create] first admin nobody names no account');
  });

  it("an institution's first admin manages its members, as an association's does (owner, 2026-12-02)", async () => {
    const school = await adminCreate('Mines Instit', {
      type: 'institution',
      firstAdmin: { userId: 'officer', permissions: ADMIN_PRESET },
    });
    const [first] = await members.find({ where: { associationId: school.id } });
    expect(first.permissions).toBe(ADMIN_PRESET);

    // Through the ONE member writer, the first admin (not a platform admin) seats a colleague with a
    // right it holds itself ...
    const officer = { userId: 'officer', isGlobalAdmin: false };
    await service.addMember(
      {
        associationId: school.id,
        userId: 'colleague',
        role: 'Direction',
        permissions: AssociationPermissionFlag.POST_AS_ASSO,
      },
      officer
    );
    // ... and is refused MODERATE: on an institution the BDE-only flags are the platform admin's.
    await expect(
      service.addMember(
        {
          associationId: school.id,
          userId: 'outsider',
          role: 'x',
          permissions: AssociationPermissionFlag.MODERATE,
        },
        officer
      )
    ).rejects.toMatchObject({
      status: 403,
      response: { code: INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY },
    });
    const roster = await members.find({ where: { associationId: school.id } });
    expect(roster.map((r) => r.userId).sort()).toEqual(['colleague', 'officer']);

    takeLogged(
      'warn',
      /^\[MEMBER-CEILING\] addMember refused: institution [0-9a-f-]{36} flags=MODERATE are the platform admin's$/
    );
  });

  it("an institution's manager updates and removes, and never touches a BDE-only flag (lead, 2026-12-02)", async () => {
    const school = await adminCreate('Mines Instit Roster', {
      type: 'institution',
      firstAdmin: { userId: 'officer', permissions: ADMIN_PRESET },
    });
    const officer = { userId: 'officer', isGlobalAdmin: false };
    // A removal settles the Lydia cashiers' departures, registered at boot in the real module.
    service.registerCashierDepartures({ settleDepartures: () => Promise.resolve() } as never);
    const add = (userId: string, permissions: number, granter = officer) =>
      service.addMember({ associationId: school.id, userId, role: 'x', permissions }, granter);
    const flagsOf = async (userId: string) =>
      (await members.findOneOrFail({ where: { associationId: school.id, userId } })).permissions;
    const { POST_AS_ASSO, PROPOSE_EVENT, MODERATE } = AssociationPermissionFlag;

    // Update and remove, through the real lock and the conditioned writes.
    await add('colleague', POST_AS_ASSO);
    await service.updateMemberRole(school.id, 'colleague', 'Direction', PROPOSE_EVENT, {
      granter: officer,
    });
    expect(await flagsOf('colleague')).toBe(PROPOSE_EVENT);
    await service.removeMember(school.id, 'colleague', { granter: officer });
    expect(await members.count({ where: { associationId: school.id, userId: 'colleague' } })).toBe(
      0
    );

    // A MODERATE holder seated by the platform admin: the manager neither revokes nor removes it,
    // and cannot grant it to anyone else.
    await add('moderator', MODERATE, PLATFORM_ADMIN);
    const typed = { response: { code: INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY } };
    await expect(
      service.updateMemberRole(school.id, 'moderator', undefined, 0, { granter: officer })
    ).rejects.toMatchObject(typed);
    await expect(
      service.removeMember(school.id, 'moderator', { granter: officer })
    ).rejects.toMatchObject(typed);
    await expect(add('newcomer', MODERATE)).rejects.toMatchObject(typed);
    expect(await flagsOf('moderator')).toBe(MODERATE);

    // The last manager: neither leaves nor drops the right until it hands it on.
    const lastManager = { response: { code: LAST_MEMBER_MANAGER } };
    await expect(service.leaveAssociation(school.id, 'officer')).rejects.toMatchObject(lastManager);
    await expect(
      service.updateMemberRole(school.id, 'officer', undefined, POST_AS_ASSO, { granter: officer })
    ).rejects.toMatchObject(lastManager);
    expect(await flagsOf('officer')).toBe(ADMIN_PRESET);

    takeLogged(
      'warn',
      /^\[MEMBER-CEILING\] (updateMemberRole|removeMember|addMember) refused: institution [0-9a-f-]{36} flags=MODERATE are the platform admin's$/,
      3
    );
  });

  it('a name already taken gets -2, and the preview named it before the create', async () => {
    await adminCreate('Doublon');
    expect(await service.previewDerivedSlug('Doublon')).toBe('doublon-2');

    const second = await adminCreate('Doublon');

    expect(second.slug).toBe('doublon-2');
    expect(await service.previewDerivedSlug('Doublon')).toBe('doublon-3');

    takeLogged(
      'warn',
      '[COTISATION] stem "doublon" refused for assoc=new: its tag names can coincide with another association\'s'
    );
  });

  it('the preview walks past a cotisation-stem collision exactly as the create does', async () => {
    await adminCreate('Stem');
    warnSpy.mockClear();
    const preview = await service.previewDerivedSlug('Stem 2026-2027');
    // ASKED, never learned by failing: a preview logs no refusal it did not make.
    expect(warnSpy).not.toHaveBeenCalled();

    const dated = await adminCreate('Stem 2026-2027');

    expect(preview).toBe('stem-2026-2027-2');
    expect(dated.slug).toBe(preview);

    takeLogged(
      'warn',
      '[COTISATION] stem "stem-2026-2027" refused for assoc=new: its tag names can coincide with another association\'s'
    );
  });

  it('writes exactly the spaces chosen - never the creator campus default', async () => {
    // Two formations of ONE campus, and not the creator's: an association addresses one campus.
    const created = await adminCreate('Placee', {
      audiences: [
        { formation: 'ICM', campus: 'gardanne' },
        { formation: 'ISMIN', campus: 'gardanne' },
      ],
    });
    const rules = await audiences.find({ where: { associationId: created.id } });
    expect(rules.map((r) => `${r.formation}|${r.campus}`).sort()).toEqual([
      'ICM|gardanne',
      'ISMIN|gardanne',
    ]);

    const nowhere = await adminCreate('Nulle Part');
    expect(await audiences.count({ where: { associationId: nowhere.id } })).toBe(0);
  });

  it('refuses a placement on two campuses for an association or a list, before any write; an institution may hold one', async () => {
    const twoCampuses = [
      { formation: null, campus: 'saint-etienne' } as const,
      { formation: 'ICM', campus: 'gardanne' } as const,
    ];
    const before = await assos.count();
    for (const type of ['association', 'list'] as const) {
      await expect(
        adminCreate(`Deux campus ${type}`, { type, audiences: twoCampuses })
      ).rejects.toMatchObject({ response: { code: AUDIENCE_ERROR.ONE_CAMPUS_ONLY } });
    }
    expect(await assos.count()).toBe(before);

    const school = await adminCreate('Ecole des deux campus', {
      type: 'institution',
      audiences: twoCampuses,
    });
    expect(await audiences.count({ where: { associationId: school.id } })).toBe(2);
  });

  it('refuses an everyone rule on an association, before any write', async () => {
    const before = await assos.count();
    await expect(
      adminCreate('Partout', { audiences: [{ formation: null, campus: null }] })
    ).rejects.toMatchObject({ response: { code: AUDIENCE_ERROR.EVERYONE_INSTITUTION_ONLY } });
    expect(await assos.count()).toBe(before);

    const school = await adminCreate('Ecole', {
      type: 'institution',
      audiences: [{ formation: null, campus: null }],
    });
    expect(await audiences.count({ where: { associationId: school.id } })).toBe(1);
  });

  it('refuses a placement from anyone but a platform admin - a BDE MANAGE_ASSO holder included', async () => {
    const bde = await adminCreate('BDE Gardanne', {
      audiences: [{ formation: null, campus: 'gardanne' }],
      firstAdmin: {
        userId: 'bde-star',
        permissions: ADMIN_PRESET | AssociationPermissionFlag.MANAGE_ASSO,
      },
    });
    await ds.query(
      `INSERT INTO spaces (formation, campus, "bdeAssociationId") VALUES ('ICM', 'gardanne', $1)`,
      [bde.id]
    );
    const before = await assos.count();

    await expect(
      service.create({ name: 'Par Le BDE', type: 'association' } as never, 'bde-star', false, {
        audiences: [{ formation: null, campus: 'gardanne' }],
      })
    ).rejects.toMatchObject({ response: { code: ADMIN_ASSOCIATION_ERROR.PLATFORM_ADMIN_ONLY } });
    expect(await assos.count()).toBe(before);

    // Unchanged: the BDE still creates through its own path, in its own campus.
    const own = await service.create({ name: 'Club Du BDE' } as never, 'bde-star', false);
    expect(own.slug).toBe('club-du-bde');

    takeLogged('warn', '[create] placement refused: bde-star is not a platform admin');
  });

  it('pages every entity of a kind by keyset, ties on the name included, with search and counts', async () => {
    for (let i = 0; i < 5; i++) await adminCreate('Liste Pareille', { type: 'list' });
    await adminCreate('Autre Liste', {
      type: 'list',
      firstAdmin: { userId: 'officer', permissions: ADMIN_PRESET },
    });

    const seen: string[] = [];
    let after: string | undefined;
    let pages = 0;
    do {
      const page = await service.adminCatalogue({ type: 'list', limit: 2, after });
      seen.push(...page.rows.map((r) => r.id));
      after = page.next ?? undefined;
      pages++;
    } while (after);

    const all = await assos.find({ where: { type: 'list' } });
    expect(seen).toHaveLength(all.length);
    expect(new Set(seen).size).toBe(all.length);
    expect(pages).toBe(Math.ceil(all.length / 2));

    const found = await service.adminCatalogue({ type: 'list', q: 'AUTRE' });
    expect(found.rows.map((r) => r.name)).toEqual(['Autre Liste']);
    expect(found.rows[0].memberCount).toBe(1);
    expect(found.next).toBeNull();

    // Accents and case fold on both sides: "ecole" finds the name written with its acute accent.
    await adminCreate(`${String.fromCharCode(0xc9)}cole Doctorale`, { type: 'list' });
    const folded = await service.adminCatalogue({ type: 'list', q: 'ecole' });
    expect(folded.rows.map((r) => r.slug)).toEqual(['ecole-doctorale']);

    const bySlug = await service.adminCatalogue({ type: 'list', q: 'liste-pareille-3' });
    expect(bySlug.rows.map((r) => r.slug)).toEqual(['liste-pareille-3']);

    takeLogged(
      'warn',
      '[COTISATION] stem "liste-pareille" refused for assoc=new: its tag names can coincide with another association\'s',
      4
    );
    takeLogged(
      'warn',
      '[COTISATION] stem "liste-pareille-2" refused for assoc=new: its tag names can coincide with another association\'s',
      3
    );
    takeLogged(
      'warn',
      '[COTISATION] stem "liste-pareille-3" refused for assoc=new: its tag names can coincide with another association\'s',
      2
    );
    takeLogged(
      'warn',
      '[COTISATION] stem "liste-pareille-4" refused for assoc=new: its tag names can coincide with another association\'s'
    );
  });

  it('a row carries its audience rules; a forged cursor is a typed 400', async () => {
    const page = await service.adminCatalogue({ type: 'association', q: 'placee' });
    expect(page.rows[0].audiences.map((r) => `${r.formation}|${r.campus}`).sort()).toEqual([
      'ICM|gardanne',
      'ISMIN|gardanne',
    ]);

    const forged = (value: unknown) =>
      Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
    for (const after of [
      'not-a-cursor',
      // Well-formed, but its id is no UUID: a 400, never the driver's 22P02 as a 500.
      forged(['a', 'x']),
      // A name PostgreSQL text cannot hold.
      forged([`a${String.fromCharCode(0)}b`, '00000000-0000-4000-8000-000000000000']),
    ]) {
      await expect(service.adminCatalogue({ type: 'association', after })).rejects.toMatchObject({
        response: { code: ADMIN_ASSOCIATION_ERROR.BAD_CURSOR },
      });
    }

    takeLogged('warn', '[ADMIN_CATALOGUE] cursor refused: not one this server wrote (12 chars)', 2);
    takeLogged('warn', '[ADMIN_CATALOGUE] cursor refused: not one this server wrote (68 chars)');
  });

  it('a BDE addressing two campuses: its child gets the creator campus, and a creator of neither is refused with nothing kept', async () => {
    await ds.query(`INSERT INTO users (id, campus, cursus) VALUES ('two-campus-star', NULL, '[]')`);
    const bde = await adminCreate('BDE Des Deux Campus', {
      firstAdmin: {
        userId: 'two-campus-star',
        permissions: ADMIN_PRESET | AssociationPermissionFlag.MANAGE_ASSO,
      },
    });
    await ds.query(
      `INSERT INTO spaces (formation, campus, "bdeAssociationId") VALUES
         ('ISMIN', 'gardanne', $1), ('ISMIN', 'saint-etienne', $1), ('PDIS', 'saint-etienne', $1)`,
      [bde.id]
    );
    // Written by hand: the audience door refuses two campuses on an association (decision 3).
    await ds.query(
      `INSERT INTO association_audiences ("associationId", formation, campus) VALUES
         ($1, 'ISMIN', 'gardanne'), ($1, 'ISMIN', 'saint-etienne'), ($1, 'PDIS', 'saint-etienne')`,
      [bde.id]
    );
    // No profile campus yet: the default cannot pick, and the creation leaves NOTHING behind.
    const before = await assos.count();
    await expect(
      service.create({ name: 'Club Indecis' } as never, 'two-campus-star', false)
    ).rejects.toMatchObject({ response: { code: AUDIENCE_ERROR.DEFAULT_CAMPUS_UNDECIDED } });
    expect(await assos.count()).toBe(before);
    expect(await assos.count({ where: { name: 'Club Indecis' } })).toBe(0);

    await ds.query(`UPDATE users SET campus = 'saint-etienne' WHERE id = 'two-campus-star'`);
    const club = await service.create({ name: 'Club Decide' } as never, 'two-campus-star', false);
    const rules = await audiences.find({ where: { associationId: club.id } });
    expect(rules.map((r) => `${r.formation}|${r.campus}`).sort()).toEqual([
      'ISMIN|saint-etienne',
      'PDIS|saint-etienne',
    ]);
  });
});
