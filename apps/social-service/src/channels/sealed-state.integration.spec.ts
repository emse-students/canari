/**
 * THE SEALED STATE TABLE AGAINST A REAL POSTGRESQL - migration 219 (sealed-names, slice E1a).
 *
 * What a mock cannot see: the PARTIAL unique indexes (a NULL `channelId` defeats a plain unique
 * index, so the community's and the roles' records are keyed by a partial index of their own),
 * the CHECKs tying a salon record to its salon, and the migration's idempotence on a database
 * that already carries the table.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; CI's
 * `test-social-integration` sets it. Everything happens in a throwaway schema, dropped at the end.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { SealedStateRecord } from './entities/sealed-state-record.entity';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = readFileSync(
  join(__dirname, '..', 'migrations', '219_sealed_state_records.sql'),
  'utf8'
);

const WS = '00000000-0000-4000-8000-0000000002a1';
const SALON = '00000000-0000-4000-8000-0000000002b1';
const SALON_2 = '00000000-0000-4000-8000-0000000002b2';

maybe('sealed state records against PostgreSQL (migration 219)', () => {
  const schema = `seal_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

  /** One insert; `status` and the key columns are what each test varies. */
  const insert = (
    kind: string,
    channelId: string | null,
    status: string,
    counter: number | string = 1
  ) =>
    q(
      `INSERT INTO sealed_state_records
         ("kind", "workspaceId", "channelId", "counter", "sessionId", "minterUserId", "originHint",
          "nonce", "ciphertext", "signature", "status")
       VALUES ($1, $2, $3, $4, $5, 'carol', 'authored', '\\x00', '\\x01', '\\x02', $6)`,
      [kind, WS, channelId, counter, `s-${Math.random().toString(36).slice(2, 10)}`, status]
    );

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [SealedStateRecord],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema}`, application_name: schema, max: 6 },
    });
    await ds.initialize();
    // The table as production holds it BEFORE 219 (none), then the migration - twice, as a deploy may.
    await q(`CREATE EXTENSION IF NOT EXISTS pgcrypto`);
    await q(migration);
    await q(migration);
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
    if (!admin) return;
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  beforeEach(() => q(`DELETE FROM sealed_state_records`));

  it('keeps at most one current and one pending row per community record', async () => {
    await insert('community', null, 'current');
    await insert('community', null, 'pending');
    await expect(insert('community', null, 'current')).rejects.toThrow(
      /UQ_sealed_state_record_community/
    );
    await expect(insert('community', null, 'pending')).rejects.toThrow(
      /UQ_sealed_state_record_community/
    );
    // The roles record is another record of the same community: its own pair.
    await insert('roles', null, 'current');
  });

  it('keeps at most one current and one pending row per salon, and salons are independent', async () => {
    await insert('salon', SALON, 'current');
    await insert('salon', SALON, 'pending');
    await expect(insert('salon', SALON, 'current')).rejects.toThrow(/UQ_sealed_state_record_salon/);
    await insert('salon', SALON_2, 'current');
  });

  it('lets exactly one of two concurrent first inserts win, a NULL channel included', async () => {
    // A plain unique index treats two NULLs as distinct, so both would land. MUTATION: a plain
    // unique ("workspaceId", "kind", "status") fails this.
    const community = await Promise.allSettled([
      insert('community', null, 'current'),
      insert('community', null, 'current'),
    ]);
    expect(community.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

    const salon = await Promise.allSettled([
      insert('salon', SALON, 'current'),
      insert('salon', SALON, 'current'),
    ]);
    expect(salon.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('ties a salon record to its salon, and a community record to none', async () => {
    await expect(insert('salon', null, 'current')).rejects.toThrow(/CK_sealed_state_scope/);
    await expect(insert('community', SALON, 'current')).rejects.toThrow(/CK_sealed_state_scope/);
    await expect(insert('roles', SALON, 'current')).rejects.toThrow(/CK_sealed_state_scope/);
  });

  it('bounds the counter to a uint32, and refuses an unknown kind or status', async () => {
    await expect(insert('community', null, 'current', 0)).rejects.toThrow(
      /CK_sealed_state_counter/
    );
    await expect(insert('community', null, 'current', '4294967296')).rejects.toThrow(
      /CK_sealed_state_counter/
    );
    await insert('community', null, 'current', '4294967295');
    await expect(insert('other', null, 'current')).rejects.toThrow(/CK_sealed_state_kind/);
    await expect(insert('community', null, 'stale')).rejects.toThrow(/CK_sealed_state_status/);
  });
});
