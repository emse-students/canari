/**
 * THE PULL'S KEYSET CURSOR AGAINST A REAL POSTGRESQL: a queue of microsecond-spaced rows, rows
 * sharing one instant, rows acknowledged and rows inserted between two pages, at every page size -
 * each row is listed EXACTLY ONCE and none is lost. And the installed apps' date form still works
 * beside it, and migration 225 builds the index the keyset reads.
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL` (see `utils/queued-payload.integration.spec.ts`): skipped
 * without it, run by CI's `test-chat-delivery-integration` job, which refuses a skip. It builds its
 * own throwaway database and schema.
 *
 *   CHAT_DELIVERY_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- pull-keyset
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { QueuedMessage } from '../entities/queued-message.entity';
import { QueuedPayload } from '../entities/queued-payload.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { OneTimeKeyPackage } from '../entities/one-time-key-package.entity';
import { GroupMember } from '../entities/group-member.entity';
import { UserDismissedGroup } from '../entities/user-dismissed-group.entity';
import { Group } from '../entities/group.entity';
import { PinVerifier } from '../entities/pin-verifier.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { PushToken } from '../entities/push-token.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { GroupInvite } from '../entities/group-invite.entity';
import { MlsCommitLog } from '../entities/mls-commit-log.entity';
import { MlsGroupInfo } from '../entities/mls-group-info.entity';
import { DeviceSignatureKey } from '../entities/device-signature-key.entity';
import { NotificationPreference } from '../entities/notification-preference.entity';
import { GroupMembershipInterval } from '../entities/group-membership-interval.entity';
import { SeatEviction } from '../entities/seat-eviction.entity';
import { JoinAskPush } from '../entities/join-ask-push.entity';
import { RevokedDeviceGroup } from '../entities/revoked-device-group.entity';
import { SentFrameReceipt } from '../entities/sent-frame-receipt.entity';
import { UninvitedEntry } from '../entities/uninvited-entry.entity';
import { GroupLastMessage } from '../entities/group-last-message.entity';
import { DeviceRoutesOwed } from '../entities/device-routes-owed.entity';
import { MessagingService } from './messaging.service';
import { isolatedSource, dropIsolatedDatabase } from '../testing/isolatedDatabase';
import { PENDING_FETCH_CHUNK_ROWS } from '../retention.constants';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(
  join(__dirname, '..', 'migrations', '225_queued_message_pull_keyset_index.sql'),
  'utf8'
);

/**
 * The migration's statements one by one, as psql sends them (no `--single-transaction`:
 * `CREATE INDEX CONCURRENTLY` refuses a transaction block). Splits on a `;` ending a line, outside
 * a `$` body.
 */
function statements(sql: string): string[] {
  const out: string[] = [];
  let current = '';
  let inBody = false;
  for (const line of sql.split('\n')) {
    if (/^\s*--/.test(line) && !inBody) continue;
    current += `${line}\n`;
    if ((line.match(/\$\$/g) ?? []).length % 2 === 1) inBody = !inBody;
    if (!inBody && /;\s*$/.test(line)) {
      out.push(current.trim());
      current = '';
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

/** Applies the migration over ONE session, statement by statement, as the deploy's psql does. */
async function applyMigration(ds: DataSource): Promise<void> {
  const runner = ds.createQueryRunner();
  await runner.connect();
  try {
    for (const statement of statements(MIGRATION)) await runner.query(statement);
  } finally {
    await runner.release();
  }
}

const ENTITIES = [
  QueuedMessage,
  QueuedPayload,
  KeyPackage,
  OneTimeKeyPackage,
  GroupMember,
  UserDismissedGroup,
  Group,
  PinVerifier,
  DeviceGroupMembership,
  PushToken,
  RevokedDevice,
  GroupInvite,
  MlsCommitLog,
  MlsGroupInfo,
  DeviceSignatureKey,
  NotificationPreference,
  GroupMembershipInterval,
  SeatEviction,
  JoinAskPush,
  RevokedDeviceGroup,
  SentFrameReceipt,
  UninvitedEntry,
  GroupLastMessage,
  DeviceRoutesOwed,
];

maybe('migration 225 (the pull keyset index) against PostgreSQL', () => {
  const schema = `pull_keyset_mig_${Date.now()}`;
  let ds: DataSource;

  beforeAll(async () => {
    ds = await isolatedSource(URL as string, schema);
    // The queue as the estates hold it before 225.
    await ds.query(
      `CREATE TABLE queued_message (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         "recipientId" varchar(255) NOT NULL, "deviceId" varchar NOT NULL, proto varchar,
         "createdAt" timestamp NOT NULL DEFAULT now())`
    );
    await ds.query(`CREATE INDEX ON queued_message ("recipientId", "deviceId")`);
    await ds.query(
      `INSERT INTO queued_message ("recipientId", "deviceId", proto)
         SELECT 'u', 'd', 'p' || g FROM generate_series(1, 300) g`
    );
    // A CONCURRENT build that failed, as the lock timeout can fail it: an INVALID index left under
    // the migration's own name (here a unique build over rows sharing a device).
    const leftover = await ds
      .query(
        `CREATE UNIQUE INDEX CONCURRENTLY "IDX_queued_message_pull_keyset" ON queued_message ("deviceId")`
      )
      .then(
        () => 'built',
        (e: unknown) => String(e)
      );
    if (!/duplicate key|could not create unique index/i.test(leftover)) {
      throw new Error(`the unique build was meant to fail and leave an INVALID index: ${leftover}`);
    }
    // Applied TWICE: the deploy ledger replays a file whose successor failed.
    await applyMigration(ds);
    await applyMigration(ds);
    await ds.query(`ANALYZE queued_message`);
  }, 60_000);

  afterAll(async () => {
    await ds?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds?.destroy();
    await dropIsolatedDatabase(URL as string, schema);
  }, 60_000);

  it('replaces an INVALID leftover with one VALID index over (recipientId, deviceId, createdAt, id), rows untouched', async () => {
    const [index] = await ds.query(
      `SELECT i.indisvalid AS valid, pg_get_indexdef(i.indexrelid) AS def
         FROM pg_index i WHERE i.indexrelid = to_regclass('"IDX_queued_message_pull_keyset"')`
    );
    expect(index.valid).toBe(true);
    expect(index.def).toContain('("recipientId", "deviceId", "createdAt", id)');
    expect(Number((await ds.query(`SELECT count(*) AS n FROM queued_message`))[0].n)).toBe(300);
  });

  it('serves the keyset filter AND its order from that index, with no sort node', async () => {
    // Sequential scans off: the question is whether the index CAN serve the query, which a 300-row
    // table would otherwise answer with a scan whatever the index holds.
    const runner = ds.createQueryRunner();
    await runner.connect();
    try {
      await runner.query(`SET enable_seqscan = off`);
      const plan = (await runner.query(
        `EXPLAIN SELECT id FROM queued_message
           WHERE "recipientId" = 'u' AND "deviceId" = 'd'
             AND ("createdAt", "id") > (CAST('2026-01-01T00:00:00.000000' AS timestamp),
                                        CAST('00000000-0000-4000-8000-000000000000' AS uuid))
           ORDER BY "createdAt" ASC, "id" ASC LIMIT 50`
      )) as Array<{ 'QUERY PLAN': string }>;
      const text = plan.map((r) => r['QUERY PLAN']).join('\n');
      expect(text).toContain('IDX_queued_message_pull_keyset');
      expect(text).not.toMatch(/\bSort\b/);
    } finally {
      await runner.release();
    }
  });
});

maybe('the pull keyset cursor against PostgreSQL', () => {
  jest.setTimeout(120_000);
  const schema = `pull_keyset_it_${Date.now()}`;
  let ds: DataSource;
  let service: MessagingService;

  const USER = 'u-pull';
  const DEVICE = 'web-pull';
  const OTHER = 'web-other';
  const BASE = '2026-10-22 10:00:00';

  /**
   * Inserts one row at `BASE + micros` microseconds. Raw SQL: the entity's `Date` could not spell
   * the microseconds under test.
   */
  const insert = async (name: string, micros: number, device = DEVICE, proto = `p-${name}`) => {
    const [{ id }] = await ds.query(
      `INSERT INTO queued_message ("recipientId", "deviceId", proto, "createdAt")
         VALUES ($1, $2, $3, $4::timestamp + ($5 || ' microseconds')::interval) RETURNING id`,
      [USER, device, proto, BASE, String(micros)]
    );
    names.set(id, name);
    return id as string;
  };
  const names = new Map<string, string>();
  const nameOf = (rows: Array<{ id: string }>) => rows.map((r) => names.get(r.id) as string);

  /** Pages the whole queue by the token alone, as the client does. */
  const walk = async (limit: number, between?: (pageNo: number) => Promise<void>) => {
    const pages: string[][] = [];
    let cursor = 'start';
    for (let pageNo = 0; pageNo < 2000; pageNo++) {
      const page = await service.pullMessages(
        USER,
        DEVICE,
        USER,
        limit,
        undefined,
        undefined,
        cursor
      );
      pages.push(nameOf(page.rows));
      if (page.end || !page.next) return pages;
      cursor = page.next;
      await between?.(pageNo);
    }
    throw new Error('the walk did not terminate');
  };

  const expectEachOnce = (pages: string[][], expected: string[]) => {
    const all = pages.flat();
    expect(all).toEqual(expected);
    expect(new Set(all).size).toBe(all.length);
  };

  beforeAll(async () => {
    ds = await isolatedSource(URL as string, schema, ENTITIES);
    await applyMigration(ds);
    const repo = <T extends object>(e: new () => T) => ds.getRepository(e);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    service = new MessagingService(
      repo(QueuedMessage),
      repo(GroupMember),
      repo(Group),
      repo(KeyPackage),
      repo(OneTimeKeyPackage),
      repo(DeviceGroupMembership),
      repo(PushToken),
      repo(MlsCommitLog),
      repo(MlsGroupInfo),
      repo(RevokedDevice),
      {} as never
    );
  }, 60_000);

  afterAll(async () => {
    jest.restoreAllMocks();
    await ds?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds?.destroy();
    await dropIsolatedDatabase(URL as string, schema);
  }, 60_000);

  beforeEach(async () => {
    await ds.query(`TRUNCATE queued_message, queued_payload`);
    names.clear();
  });

  it('lists a queue of microsecond-spaced rows exactly once, at every page size', async () => {
    // 7 microseconds apart: every row has the SAME millisecond as its neighbours, so a cursor that
    // rounds to the millisecond (the old one) either relists or skips within each run.
    const expected: string[] = [];
    for (let i = 0; i < 130; i++) {
      const name = `m${String(i).padStart(3, '0')}`;
      await insert(name, i * 7);
      expected.push(name);
    }

    expect(expected).toHaveLength(130);
    for (const limit of [1, 2, 3, 7, 49, 50, 51, 130, 500]) {
      expectEachOnce(await walk(limit), expected);
    }
  });

  it('lists rows sharing one instant exactly once, a group larger than two chunks, any page size', async () => {
    const expected: string[] = [];
    for (let i = 0; i < PENDING_FETCH_CHUNK_ROWS * 2 + 7; i++) {
      const name = `t${String(i).padStart(3, '0')}`;
      await insert(name, 5000);
      expected.push(name);
    }
    await insert('z', 9000);
    // The order inside a tie is the id's, whatever the insertion order was.
    const ordered = (await ds.query(`SELECT id FROM queued_message ORDER BY "createdAt", id`)).map(
      (r: { id: string }) => names.get(r.id) as string
    );

    for (const limit of [1, 3, 49, 50, 51, 137, 500]) {
      expectEachOnce(await walk(limit), ordered);
    }
    expect(new Set(ordered)).toEqual(new Set([...expected, 'z']));
  });

  it('is not moved by rows acknowledged between two pages (an OFFSET skips them)', async () => {
    const expected: string[] = [];
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) {
      const name = `a${String(i).padStart(2, '0')}`;
      ids.push(await insert(name, i * 3));
      expected.push(name);
    }

    // After the first page, the device ACKs everything it was given (as the client does) AND the
    // retention deletes an unrelated row further ahead.
    const pages = await walk(10, async (pageNo) => {
      if (pageNo === 0) {
        await ds.query(`DELETE FROM queued_message WHERE id = ANY($1)`, [ids.slice(0, 10)]);
        await ds.query(`DELETE FROM queued_message WHERE id = $1`, [ids[25]]);
      }
    });

    expect(pages.flat()).toEqual([...expected.slice(0, 25), ...expected.slice(26)]);
  });

  it("lists a row inserted ahead of the cursor, and a row behind it is the NEXT pull's, not lost", async () => {
    await insert('b0', 100);
    await insert('b1', 200);
    await insert('b2', 300);
    let late = '';
    const pages = await walk(1, async (pageNo) => {
      if (pageNo === 0) {
        // Ahead of the cursor (after b0's position): this walk lists it, in order.
        await insert('ahead', 250);
        // Behind it (a slower transaction whose `now()` is older): not this walk's - and kept.
        late = await insert('behind', 50);
      }
    });

    expectEachOnce(pages, ['b0', 'b1', 'ahead', 'b2']);
    // The next pull starts from the beginning of the queue and finds it: nothing was lost.
    const next = await walk(500);
    expect(next.flat()).toEqual(['behind', 'b0', 'b1', 'ahead', 'b2']);
    expect(names.get(late)).toBe('behind');
  });

  it('caps a page by bytes with the cursor naming the last row, and the end marker only at the end', async () => {
    const big = 'x'.repeat(100 * 1024);
    const expected: string[] = [];
    for (let i = 0; i < 25; i++) {
      const name = `big${String(i).padStart(2, '0')}`;
      await insert(name, i, DEVICE, big);
      expected.push(name);
    }

    const first = await service.pullMessages(
      USER,
      DEVICE,
      USER,
      500,
      undefined,
      undefined,
      'start'
    );
    expect(first.end).toBe(false);
    expect(first.rows.length).toBeLessThan(25);
    expect(first.next).not.toBeNull();

    expectEachOnce(await walk(500), expected);
  });

  it("serves only this device's rows", async () => {
    await insert('mine', 1);
    await insert('theirs', 2, OTHER);

    expect((await walk(500)).flat()).toEqual(['mine']);
  });

  it('refuses a token it did not mint, and leaves the table alone', async () => {
    await insert('m', 1);

    await expect(
      service.pullMessages(USER, DEVICE, USER, 500, undefined, undefined, 'k1.not-a-token')
    ).rejects.toThrow(BadRequestException);
    expect(Number((await ds.query(`SELECT count(*) AS n FROM queued_message`))[0].n)).toBe(1);
  });

  describe("the installed apps' date form, side by side", () => {
    it("still pages a queue by the last row's createdAt as a JSON date, relisting and losing nothing", async () => {
      // Rows a millisecond or more apart (the date form cannot name a row inside one millisecond:
      // that is the shape it was written for), with microsecond fractions the date cannot carry.
      const expected: string[] = [];
      for (let i = 0; i < 60; i++) {
        const name = `d${String(i).padStart(2, '0')}`;
        await insert(name, i * 2000 + 456);
        expected.push(name);
      }

      const seen: string[] = [];
      let after: string | undefined;
      for (let guard = 0; guard < 100; guard++) {
        const rows = await service.fetchMessages(USER, DEVICE, USER, 7, after);
        if (rows.length === 0) break;
        seen.push(...nameOf(rows));
        after = new Date(rows[rows.length - 1].createdAt).toISOString();
      }

      expect(seen).toEqual(expected);
    });

    it('keeps its tie rule: a page never ends inside a group sharing one instant', async () => {
      await insert('a', 0);
      await insert('t1', 5000);
      await insert('t2', 5000);
      await insert('t3', 5000);
      await insert('z', 9000);

      const rows = await service.fetchMessages(USER, DEVICE, USER, 2);

      // The limit of 2 would cut after 'a' + one tie row; the whole group travels.
      const served = nameOf(rows);
      expect(served[0]).toBe('a');
      expect(served.slice(1).sort()).toEqual(['t1', 't2', 't3']);
    });
  });
});
