/// <reference types="jest" />

/**
 * MIGRATION 063 AGAINST A REAL POSTGRESQL (sealed names, slice D; docs/wiki/protocols/sealed-names.md):
 * `dm_groups.name` is NULLed for GROUPS only - never a DM's `self::peer` key, never a legacy 1:1
 * flagged as a group whose name is exactly that key shape (counted and left alone), never a self row;
 * a chosen name that merely contains `::` is nulled.
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`, the one name every chat-delivery integration spec reads:
 * skipped without it, and run by the `test-chat-delivery-integration` job in `ci.yml`. Works in a
 * throwaway schema.
 *
 *   CHAT_DELIVERY_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 063_null_the_group
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(join(__dirname, '063_null_the_group_names_at_rest.sql'), 'utf8');

/** The columns of `dm_groups` the migration reads, as the estate holds them before 063. */
const DM_GROUPS_BEFORE_063 = `
  CREATE TABLE dm_groups (
    id varchar PRIMARY KEY,
    name varchar,
    "isGroup" boolean NOT NULL DEFAULT true,
    kind varchar(16) NOT NULL DEFAULT 'conversation'
  );`;

maybe('migration 063 nulls group names at rest, against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_063_${Date.now()}`;
  let ds: DataSource;

  const names = async (): Promise<Record<string, string | null>> => {
    const rows: { id: string; name: string | null }[] = await ds.query(
      'SELECT id, name FROM dm_groups'
    );
    return Object.fromEntries(rows.map((r) => [r.id, r.name]));
  };

  /** Runs the file and returns the NOTICE lines it printed. */
  const apply = async (): Promise<string[]> => {
    const runner = ds.createQueryRunner();
    // connect() answers the driver's own pg client, the one that emits NOTICE.
    const notices: string[] = [];
    const raw = (await runner.connect()) as unknown as {
      on: (e: string, f: (m: { message: string }) => void) => void;
      removeListener: (e: string, f: (m: { message: string }) => void) => void;
    };
    const onNotice = (m: { message: string }) => notices.push(m.message);
    raw.on('notice', onNotice);
    try {
      await runner.query(MIGRATION);
    } finally {
      raw.removeListener('notice', onNotice);
      await runner.release();
    }
    return notices;
  };

  beforeAll(async () => {
    const creator = new DataSource({ type: 'postgres', url: URL });
    await creator.initialize();
    await creator.query(`CREATE SCHEMA ${schema}`);
    await creator.destroy();
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      synchronize: false,
      installExtensions: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
  });

  afterAll(async () => {
    const dropper = new DataSource({ type: 'postgres', url: URL });
    await dropper.initialize();
    await dropper.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await dropper.destroy();
    await ds?.destroy();
  });

  beforeEach(async () => {
    await ds.query('DROP TABLE IF EXISTS dm_groups');
    await ds.query(DM_GROUPS_BEFORE_063);
    await ds.query(
      `INSERT INTO dm_groups (id, name, "isGroup", kind) VALUES
        ('g-named', 'Les amis', true, 'conversation'),
        ('g-empty', '', true, 'conversation'),
        ('g-null', NULL, true, 'conversation'),
        ('g-keyshaped', 'alice::bob', true, 'conversation'),
        ('g-colons', 'a::b::c', true, 'conversation'),
        ('g-amp', 'Alice & Bob', true, 'conversation'),
        ('dm', 'alice::bob', false, 'conversation'),
        ('dm-named', 'Bob', false, 'conversation'),
        ('self', NULL, false, 'self')`
    );
  });

  it('nulls a group name and nothing a DM, a self row or a key-shaped group needs', async () => {
    await apply();
    expect(await names()).toEqual({
      'g-named': null,
      'g-empty': null,
      'g-null': null,
      'g-colons': null,
      'g-amp': null,
      'g-keyshaped': 'alice::bob',
      dm: 'alice::bob',
      'dm-named': 'Bob',
      self: null,
    });
  });

  it('logs the counts before and after, and the key-shaped rows it leaves', async () => {
    const notices = await apply();
    expect(notices.join('\n')).toContain(
      '[063] before: 5 group row(s) hold a name, of which 1 look like a 1:1 key (left alone) and 1 are named like "A & B"'
    );
    expect(notices.join('\n')).toContain(
      '[063] after: 4 group row(s) nulled, 1 group row(s) still hold a name (expected 1)'
    );
  });

  it('is idempotent: the second run nulls nothing and the key stays', async () => {
    await apply();
    const second = await apply();
    expect(second.join('\n')).toContain('[063] after: 0 group row(s) nulled');
    expect((await names())['g-keyshaped']).toBe('alice::bob');
  });

  it('refuses and rolls back when a name reappears during the update (the guard RAISE)', async () => {
    await ds.query(`
      CREATE FUNCTION it_063_resurrect() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN
        UPDATE dm_groups SET name = 'sneaked back' WHERE id = 'g-null';
        RETURN NULL;
      END $f$;
      CREATE TRIGGER it_063_resurrect AFTER UPDATE ON dm_groups
        FOR EACH ROW WHEN (NEW.name IS NULL AND NEW.id <> 'g-null') EXECUTE FUNCTION it_063_resurrect();`);
    const before = await names();
    await expect(apply()).rejects.toThrow('[063]');
    expect(await names()).toEqual(before);
    await ds.query('DROP TRIGGER it_063_resurrect ON dm_groups; DROP FUNCTION it_063_resurrect()');
  });

  it('is a no-op on an estate with no dm_groups table', async () => {
    await ds.query('DROP TABLE dm_groups');
    const notices = await apply();
    expect(notices.join('\n')).toContain('dm_groups does not exist');
  });
});
