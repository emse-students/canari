/**
 * NO TWO ACTIVE ENTITIES MAY BE INDISTINGUISHABLE, AGAINST A REAL POSTGRESQL (owner, 2026-12-24).
 *
 * What a mock cannot prove: the SQL fold of a name (case, accents, inner whitespace), the reach
 * signature read as a SET of rules, that overlapping reaches are allowed, the year exemption between
 * two lists, and that a refused create, rename, unarchive or audience write leaves nothing behind.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- association-name-space.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
import { eventSliceTablesDdl } from '../spaces/event-slices.it-fixture';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource, Repository } from 'typeorm';
import { AssociationsService } from './associations.service';
import { Association } from './entities/association.entity';
import { AssociationProduct } from './entities/association-product.entity';
import { AssociationMember } from './entities/association-member.entity';
import { AssociationAudience } from '../spaces/association-audience.entity';
import { Space } from '../spaces/space.entity';
import { SpacesService } from '../spaces/spaces.service';
import { NAME_TAKEN_IN_SPACE } from './association-name-space';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

type Rule = {
  formation: 'ICM' | 'ISMIN' | 'FISA' | null;
  campus: 'saint-etienne' | 'gardanne' | null;
};
const ISMIN_GARDANNE: Rule = { formation: 'ISMIN', campus: 'gardanne' };
const ICM_ST_ETIENNE: Rule = { formation: 'ICM', campus: 'saint-etienne' };
const FISA_ST_ETIENNE: Rule = { formation: 'FISA', campus: 'saint-etienne' };
const WHOLE_GARDANNE: Rule = { formation: null, campus: 'gardanne' };
const WHOLE_ST_ETIENNE: Rule = { formation: null, campus: 'saint-etienne' };
const EVERYONE: Rule = { formation: null, campus: null };

const ADMIN = { userId: 'platform-admin', isGlobalAdmin: true };

maybe('no two active entities are indistinguishable, against PostgreSQL', () => {
  const schema = `name_space_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: AssociationsService;
  let spacesService: SpacesService;
  let assos: Repository<Association>;
  let audiences: Repository<AssociationAudience>;

  /** The warnings a same-named write provokes (slug stems, refusals) are expected, and taken. */
  const takeExpected = () =>
    takeLogged('warn', /^\[(NAME_SPACE|COTISATION|AUDIENCE)\]/, { min: 0, max: 99 });

  const make = async (
    name: string,
    rules: Rule[],
    opts: { type?: 'association' | 'list' | 'institution'; promo?: number } = {}
  ) => {
    try {
      return await service.create(
        { name, type: opts.type ?? 'association', promo: opts.promo } as never,
        ADMIN.userId,
        true,
        { audiences: rules }
      );
    } finally {
      takeExpected();
    }
  };

  /** The typed code a write was refused with (null when it went through). */
  const code = async (p: Promise<unknown>) => {
    const result = await p.then(
      () => null,
      (e: { response?: { code?: string } }) => e.response?.code ?? 'untyped'
    );
    takeExpected();
    return result;
  };

  beforeAll(async () => {
    for (const level of ['log', 'debug', 'error', 'warn'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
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
    await ds.query(
      readFileSync(join(__dirname, '..', 'migrations', '129_dependencies_schema.sql'), 'utf8')
    );
    await ds.query(`CREATE TABLE users (id text PRIMARY KEY, campus text, cursus text)`);
    // An audience edit lists the live events it could move between slices (WP-E).
    await ds.query(eventSliceTablesDdl());
    assos = ds.getRepository(Association);
    audiences = ds.getRepository(AssociationAudience);
    const unused = {} as never;
    const redis = { incr: () => Promise.resolve(1), deleteByPattern: () => Promise.resolve(0) };
    service = new AssociationsService(
      assos,
      ds.getRepository(AssociationMember),
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      redis as never,
      unused,
      unused,
      unused,
      { enabled: () => false, tell: async () => 0 } as never
    );
    spacesService = new SpacesService(
      ds.getRepository(Space),
      assos,
      audiences,
      ds,
      redis as never
    );
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (ds?.isInitialized) await ds.destroy();
    if (!admin) return;
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  it('lets the same name live on two campuses: the ISMIN BDA of Gardanne is "BDA" too', async () => {
    await make('BDA', [WHOLE_ST_ETIENNE]);
    await expect(make('BDA', [WHOLE_GARDANNE])).resolves.toMatchObject({ name: 'BDA' });
  });

  it('refuses the same name with the same audience, folded: case, accents, inner spaces', async () => {
    await make('Bureau des Eleves', [ICM_ST_ETIENNE]);
    expect(await code(make('  bureau   DES \u00c9l\u00e8ves', [ICM_ST_ETIENNE]))).toBe(
      NAME_TAKEN_IN_SPACE
    );
  });

  it('leaves no row behind when the create is refused', async () => {
    await make('Fantome', [ICM_ST_ETIENNE]);
    const before = await assos.count();
    expect(await code(make('Fantome', [ICM_ST_ETIENNE]))).toBe(NAME_TAKEN_IN_SPACE);
    expect(await assos.count()).toBe(before);
  });

  it('allows OVERLAPPING reaches: the BDE of all Saint-Etienne and the BDE FISA share a name', async () => {
    await make('BDE Overlap', [WHOLE_ST_ETIENNE]);
    await expect(make('BDE Overlap', [FISA_ST_ETIENNE])).resolves.toBeDefined();
    await expect(make('BDE Overlap', [WHOLE_GARDANNE])).resolves.toBeDefined();
    // The same reach as an existing one is indistinguishable.
    expect(await code(make('BDE Overlap', [FISA_ST_ETIENNE]))).toBe(NAME_TAKEN_IN_SPACE);
  });

  it('reads a rule set as a SET: order does not matter, one more rule differs', async () => {
    await make('Set Rule', [FISA_ST_ETIENNE, ICM_ST_ETIENNE]);
    expect(await code(make('Set Rule', [ICM_ST_ETIENNE, FISA_ST_ETIENNE]))).toBe(
      NAME_TAKEN_IN_SPACE
    );
    await expect(make('Set Rule', [FISA_ST_ETIENNE])).resolves.toBeDefined();
  });

  it('never judges an entity that reaches nobody: two of one name with no audience are fine', async () => {
    await make('Sans Public', []);
    await expect(make('Sans Public', [])).resolves.toBeDefined();
  });

  it('reads the everyone rule of an institution as its own signature', async () => {
    await make('Ecole', [EVERYONE], { type: 'institution' });
    expect(await code(make('Ecole', [EVERYONE], { type: 'institution' }))).toBe(
      NAME_TAKEN_IN_SPACE
    );
    await expect(make('Ecole', [WHOLE_GARDANNE])).resolves.toBeDefined();
  });

  it('lets a homonym of an ARCHIVED entity be created, and refuses to unarchive it afterwards', async () => {
    const old = await make('Ancienne', [ISMIN_GARDANNE]);
    await service.update(old.id, { archived: true } as never);
    await make('Ancienne', [ISMIN_GARDANNE]);
    expect(await code(service.update(old.id, { archived: false } as never))).toBe(
      NAME_TAKEN_IN_SPACE
    );
    expect((await assos.findOneByOrFail({ id: old.id })).archived).toBe(true);
  });

  it('refuses a rename onto a taken name with the same audience, allows it with another', async () => {
    await make('Pris', [ISMIN_GARDANNE]);
    const here = await make('Libre', [ISMIN_GARDANNE]);
    const away = await make('Loin', [ICM_ST_ETIENNE]);
    expect(await code(service.update(here.id, { name: 'pris' } as never))).toBe(
      NAME_TAKEN_IN_SPACE
    );
    expect((await assos.findOneByOrFail({ id: here.id })).name).toBe('Libre');
    expect(await code(service.update(away.id, { name: 'Pris' } as never))).toBeNull();
  });

  it('applies the owner renames of 2026-12-24 without a refusal', async () => {
    await make('BDA - Bureau des Arts', [WHOLE_ST_ETIENNE]);
    const bda = await make('BDA - ISMIN', [WHOLE_GARDANNE]);
    const bds = await make('BDS - ISMIN', [WHOLE_GARDANNE]);
    const bdeG = await make('BDE - ISMIN', [WHOLE_GARDANNE]);
    const gala = await make('Gala - ISMIN', [WHOLE_GARDANNE]);
    await make('Gala', [WHOLE_ST_ETIENNE]);
    await make('BDE - Bureau des \u00c9l\u00e8ves', [WHOLE_ST_ETIENNE]);
    const fisa = await make('BDE FISA - Bureau des \u00c9l\u00e8ves', [FISA_ST_ETIENNE]);
    const renames: [string, string][] = [
      [bda.id, 'BDA - Bureau des Arts'],
      [bds.id, 'BDS - Bureau des Sports'],
      [bdeG.id, 'BDE - Bureau des \u00c9l\u00e8ves'],
      [gala.id, 'Gala'],
      [fisa.id, 'BDE - Bureau des \u00c9l\u00e8ves'],
    ];
    for (const [id, name] of renames) {
      expect(await code(service.update(id, { name } as never))).toBeNull();
    }
  });

  it('lets two lists of different years share a name and an audience (Iron Mines), not the same year', async () => {
    await make('Iron Mines', [WHOLE_ST_ETIENNE], { type: 'list', promo: 2013 });
    await expect(
      make('Iron Mines', [WHOLE_ST_ETIENNE], { type: 'list', promo: 2018 })
    ).resolves.toBeDefined();
    expect(await code(make('Iron Mines', [WHOLE_ST_ETIENNE], { type: 'list', promo: 2018 }))).toBe(
      NAME_TAKEN_IN_SPACE
    );
  });

  it('judges a promo change on the year it moves to', async () => {
    await make('Promo Move', [WHOLE_GARDANNE], { type: 'list', promo: 2020 });
    const other = await make('Promo Move', [WHOLE_GARDANNE], { type: 'list', promo: 2021 });
    expect(await code(service.update(other.id, { promo: 2020 } as never))).toBe(
      NAME_TAKEN_IN_SPACE
    );
  });

  it('refuses an audience change that makes it indistinguishable, and keeps the old rules', async () => {
    await make('Audience', [WHOLE_ST_ETIENNE]);
    const mine = await make('Audience', [ISMIN_GARDANNE]);
    expect(await code(spacesService.setAudiences(mine.id, [WHOLE_ST_ETIENNE], ADMIN))).toBe(
      NAME_TAKEN_IN_SPACE
    );
    const kept = await audiences.find({ where: { associationId: mine.id } });
    expect(kept.map((r) => `${r.formation}|${r.campus}`)).toEqual(['ISMIN|gardanne']);
  });

  it('lets an entity that ALREADY collides be narrowed, but not moved onto a new collision', async () => {
    await make('Legacy', [ISMIN_GARDANNE]);
    // Built before the rule: a collision written straight into the tables.
    const legacy = await assos.save(
      assos.create({ name: 'Legacy', slug: 'legacy-old', type: 'association', createdBy: 'x' })
    );
    await audiences.insert({ associationId: legacy.id, formation: 'ISMIN', campus: 'gardanne' });
    // Writing the same collision again is not charged to this write.
    await expect(
      spacesService.setAudiences(legacy.id, [ISMIN_GARDANNE], ADMIN)
    ).resolves.toHaveLength(1);
    // Narrowing elsewhere cures it.
    await spacesService.setAudiences(legacy.id, [ICM_ST_ETIENNE], ADMIN);
    // Coming back onto the old homonym's audience is a NEW collision now.
    expect(await code(spacesService.setAudiences(legacy.id, [ISMIN_GARDANNE], ADMIN))).toBe(
      NAME_TAKEN_IN_SPACE
    );
  });

  it('two concurrent creates of one name end with one refused (the name lock orders them)', async () => {
    const results = await Promise.all([
      code(make('Concurrent', [ISMIN_GARDANNE])),
      code(make('Concurrent', [ISMIN_GARDANNE])),
    ]);
    expect(results.filter((r) => r === null)).toHaveLength(1);
    expect(results.filter((r) => r === NAME_TAKEN_IN_SPACE)).toHaveLength(1);
  });
});
