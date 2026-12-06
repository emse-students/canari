/**
 * A PLATFORM CONFIG WRITE UPDATES THE COLUMNS IT NAMES, NEVER SAVES THE ROW IT READ, AGAINST A REAL
 * POSTGRESQL.
 *
 * Two administrators editing different settings of the one config row must both be kept. A TypeORM
 * `save` of the row read earlier writes back every column another administrator changed since that
 * read; one column `UPDATE` does not. The case lets a second write commit between the first write's
 * read and its own write - the second runs from inside the first's own `findOneOrFail`, so the
 * interleaving is deterministic (never a sleep).
 *
 * GATED ON `CORE_IT_DATABASE_URL`, like the other integration files; the `boot-nest-apps` job in
 * `ci.yml` sets it. It needs no existing schema: the table is created from its entity in a throwaway
 * schema, dropped at the end.
 *
 *   CORE_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- platform-config-write.integration
 */
import { Logger } from '@nestjs/common';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { PlatformConfig } from './entities/platform-config.entity';
import { PlatformConfigChange } from './entities/platform-config-change.entity';
import { CORE_ERASURE_STATEMENTS, DELETED_ACCOUNT } from '../account-erasure/erasure-policy';
import { PlatformService } from './platform.service';

const URL = process.env.CORE_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const ADMIN_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const ADMIN_B = 'bbbbbbbb-2222-4222-8222-222222222222';

maybe('a platform config write against PostgreSQL', () => {
  const schema = `platform_write_it_${Math.random().toString(36).slice(2, 10)}`;
  let ds: DataSource;
  let repo: Repository<PlatformConfig>;
  let service: PlatformService;

  /**
   * Runs `hook` once, right after the service's next read of the config row has answered. The spy
   * is gone before `hook` runs, so the hook's own calls are real. Answers whether it ran.
   */
  const afterRead = (hook: () => Promise<unknown>): (() => boolean) => {
    let ran = false;
    const read = repo.findOneOrFail.bind(repo);
    const spy = jest.spyOn(repo, 'findOneOrFail').mockImplementation((async (
      ...args: Parameters<typeof read>
    ) => {
      const answer = await read(...args);
      spy.mockRestore();
      ran = true;
      await hook();
      return answer;
    }) as never);
    return () => ran;
  };

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'debug', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    const admin = new DataSource({ type: 'postgres', url: URL });
    await admin.initialize();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.destroy();
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [PlatformConfig, PlatformConfigChange],
      synchronize: true,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    repo = ds.getRepository(PlatformConfig);
    service = new PlatformService(repo, ds);
    await service.onModuleInit();
  }, 60_000);

  afterAll(async () => {
    jest.restoreAllMocks();
    await ds?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds?.destroy();
  }, 60_000);

  it('two administrators editing different settings keep both', async () => {
    const before = await repo.findOneOrFail({ where: { id: 1 } });
    const ran = afterRead(() => service.updateConfig({ callsMode: 'audio' }, ADMIN_B));
    const answered = await service.updateConfig(
      { maintenanceEnabled: !before.maintenanceEnabled },
      ADMIN_A
    );
    expect(ran()).toBe(true);
    const row = await repo.findOneOrFail({ where: { id: 1 } });
    expect(row.callsMode).toBe('audio');
    expect(row.maintenanceEnabled).toBe(!before.maintenanceEnabled);
    // What the write answers is the row as stored, the other administrator's edit included.
    expect(answered.callsMode).toBe('audio');
  });

  describe('the journal of setting changes', () => {
    const journal = () =>
      ds.query(
        `SELECT "actorId", field, "oldValue", "newValue" FROM platform_config_changes ORDER BY field`
      ) as Promise<
        { actorId: string; field: string; oldValue: string | null; newValue: string | null }[]
      >;

    beforeEach(async () => {
      await ds.query('DELETE FROM platform_config_changes');
      await repo.update({ id: 1 }, { callsMode: 'off', mailMode: 'off', pushMode: 'full' });
    });

    it('writes a row per changed field with the change, and serves it newest first', async () => {
      await service.updateConfig({ pushMode: 'wake', mailMode: 'on' }, ADMIN_A);
      expect(await journal()).toEqual([
        { actorId: ADMIN_A, field: 'mailMode', oldValue: 'off', newValue: 'on' },
        { actorId: ADMIN_A, field: 'pushMode', oldValue: 'full', newValue: 'wake' },
      ]);
      const page = await service.listConfigChanges({ limit: 1 });
      expect(page.rows).toHaveLength(1);
      expect(page.next).not.toBeNull();
      const rest = await service.listConfigChanges({ limit: 1, cursor: page.next as string });
      expect(rest.rows).toHaveLength(1);
      expect(rest.rows[0].id).not.toBe(page.rows[0].id);
      expect(rest.next).toBeNull();
    });

    it('a PATCH that changes nothing writes no row', async () => {
      await service.updateConfig({ pushMode: 'full', mailMode: 'off' }, ADMIN_A);
      expect(await journal()).toEqual([]);
    });

    it('rolls back with the change: a journal row that cannot be written leaves the setting alone', async () => {
      await ds.query(`
        CREATE FUNCTION journal_refuses() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'journal refused'; END $$ LANGUAGE plpgsql`);
      await ds.query(`
        CREATE TRIGGER journal_refuses BEFORE INSERT ON platform_config_changes
        FOR EACH ROW EXECUTE FUNCTION journal_refuses()`);
      try {
        await expect(service.updateConfig({ callsMode: 'audio' }, ADMIN_A)).rejects.toThrow(
          /journal refused/
        );
      } finally {
        await ds.query('DROP TRIGGER journal_refuses ON platform_config_changes');
        await ds.query('DROP FUNCTION journal_refuses()');
      }
      expect((await repo.findOneOrFail({ where: { id: 1 } })).callsMode).toBe('off');
      expect(await journal()).toEqual([]);
    });

    it('an account erasure blanks the actor and keeps the row', async () => {
      await service.updateConfig({ mailMode: 'on' }, ADMIN_A);
      await service.updateConfig({ callsMode: 'audio' }, ADMIN_B);
      const statement = CORE_ERASURE_STATEMENTS.find(
        (s) => s.label === 'platform_config_changes_actor'
      );
      expect(statement).toBeDefined();
      await ds.query(statement!.sql, [ADMIN_A, DELETED_ACCOUNT]);
      expect(await journal()).toEqual([
        { actorId: ADMIN_B, field: 'callsMode', oldValue: 'off', newValue: 'audio' },
        { actorId: DELETED_ACCOUNT, field: 'mailMode', oldValue: 'off', newValue: 'on' },
      ]);
    });

    it('two parallel PATCHes of one field journal a consistent from/to chain (the row lock)', async () => {
      // Deterministic, no timer: transaction 1 is held, after its locked read and its UPDATE, at a
      // promise gate before its journal insert. Transaction 2 starts only once 1 sits there, and
      // the gate opens only once 2 has ASKED for its locked read. Under the lock, 2's read waits
      // for 1's commit and sees `wake`; without it, 2 reads the old `full` and journals nothing
      // (full -> full), leaving one row for two moves of the setting.
      const real = ds.transaction.bind(ds) as (
        work: (m: EntityManager) => Promise<unknown>
      ) => Promise<unknown>;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let tx1AtGate!: () => void;
      const reachedGate = new Promise<void>((resolve) => (tx1AtGate = resolve));
      let tx2Asked!: () => void;
      const asked = new Promise<void>((resolve) => (tx2Asked = resolve));
      let call = 0;
      const spy = jest.spyOn(ds, 'transaction').mockImplementation(((
        work: (m: EntityManager) => Promise<unknown>
      ) => {
        const mine = ++call;
        return real((manager) =>
          work({
            findOneOrFail: (...args: unknown[]) => {
              if (mine === 2) tx2Asked();
              return (manager.findOneOrFail as (...a: unknown[]) => unknown)(...args);
            },
            update: (...args: unknown[]) =>
              (manager.update as (...a: unknown[]) => unknown)(...args),
            insert: async (...args: unknown[]) => {
              if (mine === 1) {
                tx1AtGate();
                await gate;
              }
              return (manager.insert as (...a: unknown[]) => unknown)(...args);
            },
          } as unknown as EntityManager)
        );
      }) as never);
      try {
        const first = service.updateConfig({ pushMode: 'wake' }, ADMIN_A);
        await reachedGate;
        const second = service.updateConfig({ pushMode: 'full' }, ADMIN_B);
        await asked;
        release();
        await Promise.all([first, second]);
      } finally {
        spy.mockRestore();
      }
      const rows = (await ds.query(
        `SELECT "actorId", "oldValue", "newValue" FROM platform_config_changes ORDER BY "at", id`
      )) as { actorId: string; oldValue: string | null; newValue: string | null }[];
      expect(rows).toEqual([
        { actorId: ADMIN_A, oldValue: 'full', newValue: 'wake' },
        { actorId: ADMIN_B, oldValue: 'wake', newValue: 'full' },
      ]);
    });
  });
});
