/// <reference types="jest" />

/**
 * MIGRATION 250 AGAINST A REAL POSTGRESQL: `dm_group_members.role` and `dm_group_members_role_enum` are
 * dropped, every other column and row of the table survives, a second run is a no-op, and an insert that
 * omits the column works, as the image that no longer maps it does.
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`: skipped without it, run by the
 * `test-chat-delivery-integration` job in `ci.yml`. Works in a throwaway schema.
 *
 *   CHAT_DELIVERY_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 250_drop_dm_group
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(join(__dirname, '250_drop_dm_group_members_role.sql'), 'utf8');

maybe('migration 250 drops dm_group_members.role and its enum, against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_250_${Date.now()}`;
  let ds: DataSource;

  const columns = async (): Promise<string[]> =>
    (
      (await ds.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'dm_group_members' ORDER BY column_name`,
        [schema]
      )) as { column_name: string }[]
    ).map((r) => r.column_name);

  const enumExists = async (): Promise<boolean> =>
    (
      (await ds.query(
        `SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
         WHERE n.nspname = $1 AND t.typname = 'dm_group_members_role_enum'`,
        [schema]
      )) as unknown[]
    ).length === 1;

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
    await ds.query(
      `CREATE TYPE dm_group_members_role_enum AS ENUM ('admin', 'member');
       CREATE TABLE dm_group_members (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         "groupId" uuid NOT NULL, "userId" varchar(255) NOT NULL,
         role dm_group_members_role_enum NOT NULL DEFAULT 'member',
         "awaitingAdmission" boolean NOT NULL DEFAULT false);
       INSERT INTO dm_group_members ("groupId", "userId")
         VALUES (gen_random_uuid(), 'ann'), (gen_random_uuid(), 'bob');`
    );
  });

  afterAll(async () => {
    await ds?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds?.destroy();
  });

  it('drops the column and the type, keeps the rows, and replays as a no-op', async () => {
    expect(await columns()).toContain('role');
    expect(await enumExists()).toBe(true);

    await ds.query(MIGRATION);
    // Applied TWICE: a replay of a file whose successor failed must do nothing.
    await ds.query(MIGRATION);

    expect(await columns()).toEqual(['awaitingAdmission', 'groupId', 'id', 'userId']);
    expect(await enumExists()).toBe(false);
    await ds.query(
      `INSERT INTO dm_group_members ("groupId", "userId") VALUES (gen_random_uuid(), 'cid')`
    );
    const users = (await ds.query(`SELECT "userId" FROM dm_group_members ORDER BY "userId"`)) as {
      userId: string;
    }[];
    expect(users.map((u) => u.userId)).toEqual(['ann', 'bob', 'cid']);
  });
});
