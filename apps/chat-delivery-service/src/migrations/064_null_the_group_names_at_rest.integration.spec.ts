/// <reference types="jest" />

/**
 * MIGRATION 064 AGAINST A REAL POSTGRESQL (sealed names, slice D; docs/wiki/protocols/sealed-names.md):
 * `dm_groups.name` is NULLed for GROUPS only - never a DM's `self::peer` key, never a legacy 1:1
 * flagged as a group whose name is exactly that key shape (counted and left alone), never a self row;
 * a chosen name that merely contains `::` is nulled.
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`, the one name every chat-delivery integration spec reads:
 * skipped without it, and run by the `test-chat-delivery-integration` job in `ci.yml`. Works in a
 * throwaway schema.
 *
 *   CHAT_DELIVERY_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 064_null_the_group
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(join(__dirname, '064_null_the_group_names_at_rest.sql'), 'utf8');

/**
 * `dm_groups` as the estate holds it before 064: the CREATE TABLE statement of the service's generated
 * baseline (`src/baseline/baseline.sql`, which stands for migrations 001-063), read verbatim so a column
 * drift cannot hide behind a hand-written table. Only two things are rewritten, both asserted: the schema
 * qualifier (the spec works in a throwaway schema) and the uuid `id` (its default needs the
 * uuid-ossp extension and the fixtures use readable ids).
 */
function dmGroupsBefore064(): string {
  const baseline = readFileSync(join(__dirname, '..', 'baseline', 'baseline.sql'), 'utf8');
  const match = /CREATE TABLE public\.dm_groups \([\s\S]*?\n\);/.exec(baseline);
  if (!match) throw new Error('dm_groups is not in the chat-delivery baseline: the spec is stale');
  const idLine = '    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,';
  if (!match[0].includes(idLine))
    throw new Error('the dm_groups id column changed: update the spec');
  return match[0]
    .replace('public.dm_groups', 'dm_groups')
    .replace(idLine, '    id varchar NOT NULL,');
}

maybe('migration 064 nulls group names at rest, against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_064_${Date.now()}`;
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
    await ds.query(dmGroupsBefore064());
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
      '[064] before: 5 group row(s) hold a name, of which 1 look like a 1:1 key (left alone) and 1 are named like "A & B"'
    );
    expect(notices.join('\n')).toContain(
      '[064] after: 4 group row(s) nulled, 1 group row(s) still hold a name (expected 1)'
    );
  });

  it('is idempotent: the second run nulls nothing and the key stays', async () => {
    await apply();
    const second = await apply();
    expect(second.join('\n')).toContain('[064] after: 0 group row(s) nulled');
    expect((await names())['g-keyshaped']).toBe('alice::bob');
  });

  it('refuses and rolls back when a name reappears during the update (the guard RAISE)', async () => {
    await ds.query(`
      CREATE FUNCTION it_064_resurrect() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN
        UPDATE dm_groups SET name = 'sneaked back' WHERE id = 'g-null';
        RETURN NULL;
      END $f$;
      CREATE TRIGGER it_064_resurrect AFTER UPDATE ON dm_groups
        FOR EACH ROW WHEN (NEW.name IS NULL AND NEW.id <> 'g-null') EXECUTE FUNCTION it_064_resurrect();`);
    const before = await names();
    await expect(apply()).rejects.toThrow('[064]');
    expect(await names()).toEqual(before);
    await ds.query('DROP TRIGGER it_064_resurrect ON dm_groups; DROP FUNCTION it_064_resurrect()');
  });

  it('is a no-op on an estate with no dm_groups table', async () => {
    await ds.query('DROP TABLE dm_groups');
    const notices = await apply();
    expect(notices.join('\n')).toContain('dm_groups does not exist');
  });
});
