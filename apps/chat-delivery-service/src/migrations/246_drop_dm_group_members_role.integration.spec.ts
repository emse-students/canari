/// <reference types="jest" />

/**
 * MIGRATION 246 AGAINST A REAL POSTGRESQL: `dm_group_members.role` and its enum type are dropped,
 * every other column and row survives, a second run is a no-op (the deploy ledger replays a file whose
 * successor failed), and an insert that omits the column keeps working, as an image that no longer
 * maps it does.
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`: skipped without it, run by the
 * `test-chat-delivery-integration` job in `ci.yml`. Works in a throwaway schema.
 *
 *   CHAT_DELIVERY_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 246_drop_dm_group
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(join(__dirname, '246_drop_dm_group_members_role.sql'), 'utf8');

maybe('migration 246 drops dm_group_members.role, against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_246_${Date.now()}`;
  let ds: DataSource;

  const columns = async (): Promise<string[]> =>
    (
      (await ds.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'dm_group_members' ORDER BY column_name`,
        [schema]
      )) as { column_name: string }[]
    ).map((r) => r.column_name);

  const roleTypes = async (): Promise<number> =>
    (
      (await ds.query(
        `SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
         WHERE n.nspname = $1 AND t.typname = 'dm_group_members_role_enum'`,
        [schema]
      )) as unknown[]
    ).length;

  beforeAll(async () => {
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      synchronize: false,
      installExtensions: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    await ds.query(`CREATE SCHEMA ${schema}`);
    await ds.query(`CREATE TYPE dm_group_members_role_enum AS ENUM ('admin', 'member')`);
    await ds.query(
      `CREATE TABLE dm_group_members (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         "groupId" uuid NOT NULL, "userId" varchar NOT NULL,
         role dm_group_members_role_enum NOT NULL DEFAULT 'member')`
    );
    await ds.query(
      `INSERT INTO dm_group_members ("groupId", "userId", role)
       VALUES (gen_random_uuid(), 'u1', 'admin')`
    );
  });

  afterAll(async () => {
    await ds?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds?.destroy();
  });

  it('drops the column and the type, keeps the rows, and replays as a no-op', async () => {
    expect(await columns()).toContain('role');
    expect(await roleTypes()).toBe(1);

    await ds.query(MIGRATION);
    // Applied TWICE: a replay of a file whose successor failed must do nothing.
    await ds.query(MIGRATION);

    expect(await columns()).toEqual(['groupId', 'id', 'userId']);
    expect(await roleTypes()).toBe(0);
    await ds.query(
      `INSERT INTO dm_group_members ("groupId", "userId") VALUES (gen_random_uuid(), 'u2')`
    );
    const rows = (await ds.query(`SELECT "userId" FROM dm_group_members ORDER BY "userId"`)) as {
      userId: string;
    }[];
    expect(rows).toEqual([{ userId: 'u1' }, { userId: 'u2' }]);
  });
});
