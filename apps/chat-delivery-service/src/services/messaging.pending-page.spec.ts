/// <reference types="jest" />

import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { MessagingService } from './messaging.service';
import { QueuedMessage } from '../entities/queued-message.entity';
import { GroupMember } from '../entities/group-member.entity';
import { Group } from '../entities/group.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { OneTimeKeyPackage } from '../entities/one-time-key-package.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { PushToken } from '../entities/push-token.entity';
import { MlsCommitLog } from '../entities/mls-commit-log.entity';
import { MlsGroupInfo } from '../entities/mls-group-info.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import {
  PENDING_FETCH_CHUNK_ROWS,
  PENDING_PAGE_MAX_BYTES,
  PULL_MAX_EMPTY_TURNS,
} from '../retention.constants';

/**
 * A PAGE IS A UNIT OF TRANSFER, SO IT MUST BE BOUNDED IN BYTES.
 *
 * Measured on production 2026-08-13: a device whose frames carried media was asked for 500 rows,
 * which is 12 MB. The client abandoned the request on its own per-page deadline having received
 * nothing, so it ACKed nothing, so the queue never shrank - and the next attempt met the same
 * 12 MB. A closed loop, and the backlog only grew (959 -> 965 -> 976 rows over three hourly
 * reports, never once down).
 *
 * The row limit was never the wrong idea, it was the wrong UNIT. These tests pin the byte budget,
 * the one row that must always be sent whatever its size, and the chunked read that keeps the
 * service itself from loading 44 MB to answer a request it will trim to 1 MB.
 */
describe('MessagingService.fetchMessages - the page is bounded in bytes', () => {
  let service: MessagingService;

  /** Every chunk the service asked for, as the keyset row it resumed after (by name) and its `take`, in order. */
  let asked: Array<{ after: string | null; take: number }>;
  /** The whole queue this fake table holds, oldest first. */
  let table: Array<Partial<QueuedMessage>>;

  const BASE = Date.UTC(2026, 0, 1, 0, 0, 0);

  /** A row's name as a UUID the cursor can carry: the hex of its characters, order-preserving. */
  const uid = (name: string) =>
    `00000000-0000-4000-8000-${Buffer.from(name).toString('hex').padStart(12, '0')}`;
  const nameOf = (id: string) => Buffer.from(id.slice(24).replace(/^(00)+/, ''), 'hex').toString();
  /** What the database would spell for a row: the instant at microseconds, plus its id. */
  const positionOf = (r: Partial<QueuedMessage>) => ({
    instant: (r.createdAt as Date).toISOString().slice(0, 23).replace('Z', '') + '000',
    id: r.id as string,
  });
  const names = (page: Array<{ id: string }>) => page.map((m) => nameOf(m.id));

  /**
   * One queued row. `atMs` is its `createdAt` offset from the base instant, and it matters: the
   * page must never end inside a group of rows sharing one `createdAt`, so tests that do not mean
   * to exercise that case must give every row its own instant.
   */
  const row = (name: string, bytes: number, atMs: number): Partial<QueuedMessage> => ({
    id: uid(name),
    // `proto` is base64 text and the service sizes a row by its length, so a string of N
    // characters is a row of N bytes for the purpose being tested.
    proto: 'x'.repeat(bytes),
    createdAt: new Date(BASE + atMs),
  });

  /**
   * When set, the fake orders like PostgreSQL does: by the ORDER BY it was given and NOTHING else,
   * so rows that tie on every given key come back in an order that differs from one query to the
   * next (here: reversed on every other read) - which is what an OFFSET over a non-total order is
   * allowed to do. Off for the tests that do not mean to exercise it, which hand the table in order.
   */
  let honourOrder: boolean;
  let reads: number;
  /** Every `andWhere` condition the service issued, so a test can assert what the SQL compares. */
  let conditions: string[];

  const queryBuilder = () => {
    const state = {
      take: 0,
      hideAddressed: false,
      order: [] as string[],
      keyset: null as { instant: string; id: string } | null,
    };
    const qb = {
      leftJoinAndSelect: () => qb,
      addSelect: () => qb,
      where: () => qb,
      // The conditions this fake honours: the filter that withholds addressed rows, and the KEYSET
      // (the pair strictly after which the chunk reads, evaluated the way the database would).
      andWhere: (condition: string, params?: { pullInstant?: string; pullId?: string }) => {
        conditions.push(condition);
        if (/q\.addressed = false/.test(condition)) state.hideAddressed = true;
        if (/q\."createdAt", q\."id"\) >/.test(condition)) {
          state.keyset = { instant: params?.pullInstant ?? '', id: params?.pullId ?? '' };
        }
        return qb;
      },
      orderBy: (key: string) => {
        state.order = [key];
        return qb;
      },
      addOrderBy: (key: string) => {
        state.order.push(key);
        return qb;
      },
      limit: (n: number) => {
        state.take = n;
        return qb;
      },
      // There is NO `offset` on this fake: the service must never page by one.
      getRawAndEntities: async () => {
        asked.push({ after: state.keyset ? nameOf(state.keyset.id) : null, take: state.take });
        let rows = state.hideAddressed ? table.filter((r) => !r.addressed) : table;
        if (honourOrder) {
          const flip = reads++ % 2 === 1;
          const key = (r: Partial<QueuedMessage>, k: string) =>
            k === 'q.createdAt' ? +(r.createdAt as Date) : k === 'q.id' ? String(r.id) : '';
          rows = [...rows].sort((a, b) => {
            for (const k of state.order) {
              const x = key(a, k);
              const y = key(b, k);
              if (x !== y) return x < y ? -1 : 1;
            }
            // A tie on every declared key: the database owes no order, and gives a different one.
            return (table.indexOf(a) - table.indexOf(b)) * (flip ? -1 : 1);
          });
        }
        const { keyset } = state;
        if (keyset) {
          rows = rows.filter((r) => {
            const p = positionOf(r);
            return p.instant > keyset.instant || (p.instant === keyset.instant && p.id > keyset.id);
          });
        }
        const entities = rows.slice(0, state.take);
        return {
          entities,
          raw: entities.map((r) => ({ q_id: r.id, pull_instant: positionOf(r).instant })),
        };
      },
    };
    return qb;
  };

  const queuedMessageRepo = {
    createQueryBuilder: jest.fn(() => queryBuilder()),
    count: jest.fn(async () => table.filter((r) => r.addressed).length),
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    delete: jest.fn().mockResolvedValue({ affected: 0 }),
    create: jest.fn().mockImplementation((e: unknown) => e),
    save: jest.fn().mockImplementation(async (e: unknown) => e),
  };

  const emptyRepo = () => ({
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    save: jest.fn().mockImplementation(async (e: unknown) => e),
    delete: jest.fn().mockResolvedValue({ affected: 0 }),
    create: jest.fn().mockImplementation((e: unknown) => e),
  });

  /** Rows carry no `groupId`, so the orphan purge lets every one of them through untouched. */
  const fetch = (limit: number) => service.fetchMessages('u1', 'd1', 'u1', limit, undefined);

  beforeEach(async () => {
    jest.clearAllMocks();
    asked = [];
    table = [];
    honourOrder = false;
    reads = 0;
    conditions = [];
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MessagingService,
        { provide: getRepositoryToken(QueuedMessage), useValue: queuedMessageRepo },
        { provide: getRepositoryToken(GroupMember), useValue: emptyRepo() },
        { provide: getRepositoryToken(Group), useValue: emptyRepo() },
        { provide: getRepositoryToken(KeyPackage), useValue: emptyRepo() },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: emptyRepo() },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: emptyRepo() },
        { provide: getRepositoryToken(PushToken), useValue: emptyRepo() },
        { provide: getRepositoryToken(MlsCommitLog), useValue: emptyRepo() },
        { provide: getRepositoryToken(MlsGroupInfo), useValue: emptyRepo() },
        { provide: getRepositoryToken(RevokedDevice), useValue: emptyRepo() },
        {
          provide: 'REDIS_CLIENT',
          useValue: {
            xadd: jest.fn(),
            expire: jest.fn(),
            xrange: jest.fn().mockResolvedValue([]),
            smembers: jest.fn().mockResolvedValue([]),
            exists: jest.fn().mockResolvedValue(0),
            publish: jest.fn(),
            del: jest.fn(),
            keys: jest.fn().mockResolvedValue([]),
          },
        },
      ],
    }).compile();
    service = module.get(MessagingService);
  });

  it('stops at the byte budget even when the row limit is nowhere near reached', async () => {
    // 40 rows of 100 kB = 4 MB asked for as 500 rows: the defect exactly, at a tenth of its size.
    const big = 100 * 1024;
    table = Array.from({ length: 40 }, (_, i) => row(`m${i}`, big, i));

    const page = await fetch(500);

    // Ten rows fit in 1 MB; the eleventh would cross it.
    expect(page).toHaveLength(Math.floor(PENDING_PAGE_MAX_BYTES / big));
    const bytes = page.reduce((n, m) => n + (m.proto?.length ?? 0), 0);
    expect(bytes).toBeLessThanOrEqual(PENDING_PAGE_MAX_BYTES);
  });

  /**
   * Review of #2270: an ADDRESSED row is a history answer the server routed to sessions that declared
   * they apply rule 5. A session that did not declare it - an older tab - must not pull it either.
   * Withheld IN THE QUERY, so the page and its cursor are untouched and the row stays queued for the
   * session that can read it.
   */
  it('withholds an addressed row from a fetch that did not declare the capability', async () => {
    table = [row('a', 10, 0), { ...row('b', 10, 1), addressed: true }, row('c', 10, 2)];

    const older = await service.fetchMessages('u1', 'd1', 'u1', 500, undefined);
    const current = await service.fetchMessages(
      'u1',
      'd1',
      'u1',
      500,
      undefined,
      'addressed-history-1'
    );

    expect(names(older)).toEqual(['a', 'c']);
    expect(names(current)).toEqual(['a', 'b', 'c']);
    expect(queuedMessageRepo.delete).not.toHaveBeenCalled();
  });

  it('reports the withheld rows once for a device, not on every pull of an older session', async () => {
    table = [row('a', 10, 0), { ...row('b', 10, 1), addressed: true }];
    const logSpy = jest.spyOn(service['logger'], 'log').mockImplementation(() => undefined);
    const warnSpy = jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
    const withheldLines = () =>
      logSpy.mock.calls.filter(([m]) => String(m).includes('WITHHELD')).length;

    await service.fetchMessages('u1', 'd1', 'u1', 500, undefined);
    await service.fetchMessages('u1', 'd1', 'u1', 500, undefined);
    expect(withheldLines()).toBe(1);

    // A second row waiting is a change: told again, once.
    table.push({ ...row('c', 10, 2), addressed: true });
    await service.fetchMessages('u1', 'd1', 'u1', 500, undefined);
    await service.fetchMessages('u1', 'd1', 'u1', 500, undefined);
    expect(withheldLines()).toBe(2);

    expect(warnSpy.mock.calls.filter(([m]) => String(m).includes('WITHHELD'))).toHaveLength(0);
    logSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('always sends at least one row, however big that row is', async () => {
    // A frame larger than the whole budget must remain deliverable. Trimming it to nothing would
    // block its device's queue for ever - the failure being fixed, not a smaller version of it.
    table = [row('huge', PENDING_PAGE_MAX_BYTES * 3, 0), row('next', 10, 1)];

    const page = await fetch(500);

    expect(names(page)).toEqual(['huge']);
  });

  it('reads the table in small chunks, so answering never loads the whole backlog', async () => {
    // Without this the service reads `limit` rows before trimming: 500 rows at 88 kB is 44 MB
    // pulled out of Postgres to return 1 MB, once per request, per device.
    table = Array.from({ length: 400 }, (_, i) => row(`m${i}`, 100 * 1024, i));

    await fetch(500);

    expect(asked.every((a) => a.take <= PENDING_FETCH_CHUNK_ROWS)).toBe(true);
    // 1 MB of 100 kB rows is reached inside the first chunk, so exactly one read happens.
    expect(asked).toEqual([{ after: null, take: PENDING_FETCH_CHUNK_ROWS }]);
  });

  it('keeps paging across chunks while the rows are small, up to the row limit', async () => {
    // Small frames must still fill a page: the byte budget is a ceiling, never a new, lower
    // row limit. 120 rows of 100 bytes is 12 kB - nothing here should stop before the limit.
    table = Array.from({ length: 500 }, (_, i) => row(`m${i}`, 100, i));

    const page = await fetch(120);

    expect(page).toHaveLength(120);
    // Chunks are a fixed size: the read cannot be clamped to what is left of the row limit, because
    // the page may have to reach PAST that limit to finish a group of rows sharing one instant.
    // Each chunk resumes after the last row of the one before it - never by an OFFSET.
    expect(asked).toEqual([
      { after: null, take: 50 },
      { after: 'm49', take: 50 },
      { after: 'm99', take: 50 },
    ]);
  });

  it('compares the after cursor at the millisecond resolution it was handed out in', async () => {
    // The cursor is a JSON date (milliseconds) but `queued_message.createdAt` defaults to `now()`
    // (microseconds) for welcome, commit and fan-out rows. `createdAt > :after` is then TRUE for the
    // very row the cursor was cut from, so the last row of every capped page came back at the head
    // of the next: a device that had acknowledged it meanwhile saw a delivered row listed again
    // (the "arrived twice" accusation). The real-database proof is in
    // queued-payload.integration.spec.ts; this pins the SQL the service issues.
    table = [row('a', 10, 0), row('b', 10, 1)];

    await service.fetchMessages('u1', 'd1', 'u1', 500, '2026-01-01T00:00:00.000Z');

    const cursor = conditions.filter((c) => c.includes(':after'));
    expect(cursor).toEqual(["date_trunc('milliseconds', q.createdAt) > :after"]);
  });

  it('never ends a page inside a group of rows sharing one createdAt', async () => {
    // The client resumes with `createdAt > <last row seen>`, which is STRICT - so a page split
    // inside such a group drops the rest of it from every later page and the frame is never
    // delivered at all. `@CreateDateColumn` writes millisecond precision from the application, so
    // this is measured rather than theoretical: one colliding pair sat in the live queue the day
    // the byte cap shipped, and byte-capping is what makes truncation the normal case.
    const big = 100 * 1024;
    // Ten rows fill the megabyte; rows 9, 10 and 11 share an instant, so the cut cannot fall
    // between them and all three must travel together.
    table = Array.from({ length: 20 }, (_, i) => row(`m${i}`, big, i < 9 ? i : 9));

    const page = await fetch(500);

    expect(names(page)).toEqual([
      'm0',
      'm1',
      'm2',
      'm3',
      'm4',
      'm5',
      'm6',
      'm7',
      'm8',
      'm9',
      'm10',
      'm11',
      'm12',
      'm13',
      'm14',
      'm15',
      'm16',
      'm17',
      'm18',
      'm19',
    ]);
  });

  it('lets the row limit be exceeded too, rather than splitting such a group', async () => {
    // Same rule, the other cap: a page of exactly `limit` rows is not worth losing a frame for.
    table = [
      ...Array.from({ length: 4 }, (_, i) => row(`m${i}`, 10, i)),
      row('tie1', 10, 99),
      row('tie2', 10, 99),
      row('after', 10, 100),
    ];

    const page = await fetch(5);

    expect(names(page)).toEqual(['m0', 'm1', 'm2', 'm3', 'tie1', 'tie2']);
  });

  it('hands every row exactly once when a createdAt tie spans a chunk boundary - the id breaks it', async () => {
    // One transaction writes a whole fan-out under one `now()`, so a device's queue can hold more
    // rows sharing one `createdAt` than a chunk reads. The chunks page with OFFSET, and an OFFSET
    // over an order with ties may hand one row twice and skip another, because the database owes
    // the tied rows no order and need not repeat it. `q.id` after `createdAt` makes it total;
    // without it this fake, ordering only by what it was told, duplicates and drops rows here.
    honourOrder = true;
    const tied = PENDING_FETCH_CHUNK_ROWS * 2 + 7;
    // Ids that sort in a different order than they were inserted, so insertion order is no help.
    table = Array.from({ length: tied }, (_, i) =>
      row(`r${String((i * 37) % tied).padStart(3, '0')}`, 10, 5)
    );

    const page = await fetch(1000);

    const ids = names(page);
    expect(asked.length).toBeGreaterThan(2);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(table.map((r) => nameOf(r.id as string)).sort());
  });

  it('serves a shared record with its payload, and WITHHOLDS one whose payload is gone', async () => {
    // Never an empty frame: the device would ACK it, and the record - the only evidence of the
    // loss - would go with it.
    table = [
      {
        ...row('shared', 0, 0),
        proto: undefined,
        payloadId: 'p-1',
        payload: { proto: 'U0hBUkVE' },
      },
      { ...row('orphan', 0, 1), proto: undefined, payloadId: 'p-gone', payload: null },
      row('inline', 10, 2),
    ] as Array<Partial<QueuedMessage>>;
    const errorSpy = jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);

    const page = await fetch(500);

    expect(page.map((m) => [nameOf(m.id), m.proto])).toEqual([
      ['shared', 'U0hBUkVE'],
      ['inline', 'x'.repeat(10)],
    ]);
    expect(errorSpy.mock.calls.map(([m]) => String(m)).join('\n')).toContain(
      `${uid('orphan')}->p-gone`
    );
    expect(queuedMessageRepo.delete).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  describe('the keyset cursor', () => {
    const pull = (limit: number, cursor?: string, after?: string) =>
      service.pullMessages('u1', 'd1', 'u1', limit, after, undefined, cursor);
    /** The first page of the keyset form, as a current client asks it. */
    const start = (limit: number) => pull(limit, 'start');

    /** Pages a whole queue by the token alone, the way the client does; returns the pages' names. */
    const walk = async (limit: number): Promise<string[][]> => {
      const pages: string[][] = [];
      let cursor = 'start';
      for (let guard = 0; guard < 500; guard++) {
        const page = await pull(limit, cursor);
        pages.push(names(page.rows));
        if (page.end || !page.next) return pages;
        cursor = page.next;
      }
      throw new Error('the walk did not terminate');
    };

    it('may end a page INSIDE a group of rows sharing one createdAt, and resumes after the last row', async () => {
      // The date form cannot: it must carry the whole group. The token names a ROW, so it can.
      table = [
        row('a', 10, 0),
        row('t1', 10, 5),
        row('t2', 10, 5),
        row('t3', 10, 5),
        row('z', 10, 9),
      ];

      const first = await start(2);
      expect(names(first.rows)).toEqual(['a', 't1']);
      expect(first.end).toBe(false);

      const second = await pull(2, first.next as string);
      expect(names(second.rows)).toEqual(['t2', 't3']);

      const third = await pull(2, second.next as string);
      expect(names(third.rows)).toEqual(['z']);
      expect(third.end).toBe(true);
    });

    it('lists every row exactly once at any limit, with ties, across several chunks', async () => {
      honourOrder = true;
      const tied = PENDING_FETCH_CHUNK_ROWS * 2 + 7;
      table = [
        ...Array.from({ length: tied }, (_, i) =>
          row(`r${String((i * 37) % tied).padStart(3, '0')}`, 10, 5)
        ),
        row('s000', 10, 6),
        row('s001', 10, 6),
      ];

      for (const limit of [1, 2, 7, 50, 51, 500]) {
        const pages = await walk(limit);
        const all = pages.flat();
        expect(new Set(all).size).toBe(all.length);
        expect([...all].sort()).toEqual(table.map((r) => nameOf(r.id as string)).sort());
      }
    });

    it('does not move when rows are acknowledged between two pages', async () => {
      table = Array.from({ length: 8 }, (_, i) => row(`m${i}`, 10, i));

      const first = await start(3);
      // The device ACKs what it got (and one it never saw: a deletion elsewhere in the queue).
      table = table.filter((r) => !['m0', 'm1', 'm2', 'm5'].includes(nameOf(r.id as string)));
      const second = await pull(3, first.next as string);

      // An OFFSET of 3 over the shrunk table would have skipped m3, m4 and m6.
      expect(names(second.rows)).toEqual(['m3', 'm4', 'm6']);
    });

    it('lists a row inserted after the cursor, and never one behind it twice', async () => {
      table = [row('a', 10, 0), row('b', 10, 1)];
      const first = await start(1);
      table.push(row('c', 10, 2));
      const rest = await pull(10, first.next as string);

      expect(names(first.rows)).toEqual(['a']);
      expect(names(rest.rows)).toEqual(['b', 'c']);
    });

    it('proves the end only by a read that came up short, and says nothing at a cap', async () => {
      table = Array.from({ length: 4 }, (_, i) => row(`m${i}`, 10, i));

      const capped = await start(2);
      expect(capped.end).toBe(false);
      expect(capped.next).not.toBeNull();

      const all = await start(500);
      expect(all.end).toBe(true);
      expect(all.rows).toHaveLength(4);

      table = [];
      const empty = await start(500);
      expect(empty).toEqual({ rows: [], next: null, end: true });
    });

    it('continues past a chunk made only of withheld rows', async () => {
      // 50 rows whose payload is gone, then a good one: the next chunk must start after the
      // withheld ones (they are rows of the table), and the page still reaches the good row.
      const gone = Array.from({ length: PENDING_FETCH_CHUNK_ROWS }, (_, i) => ({
        ...row(`g${String(i).padStart(2, '0')}`, 0, i),
        proto: undefined,
        payloadId: 'p-gone',
        payload: null,
      })) as Array<Partial<QueuedMessage>>;
      table = [...gone, row('good', 10, 99)];
      const errorSpy = jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);

      const page = await start(500);

      expect(names(page.rows)).toEqual(['good']);
      expect(page.end).toBe(true);
      errorSpy.mockRestore();
    });

    it('never answers a page of nothing but dropped rows while more follows: an empty body is an end', async () => {
      // Two rows of a group that no longer exists, then a good one. A limit of 2 cuts the page after
      // the dropped pair; answering THAT (empty, with a cursor ahead) is what let a stripped header
      // read as an end. The read goes on to the good row instead.
      const gone = (n: string, at: number) => ({ ...row(n, 10, at), groupId: 'g-gone' });
      table = [gone('g1', 0), gone('g2', 1), row('good', 10, 2)];
      const warnSpy = jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
      // The orphan purge has its own specs: here it only has to say which groups cannot receive.
      const purge = jest
        .spyOn(
          service as unknown as { purgeOrphanGroups: (ids: string[]) => Promise<unknown> },
          'purgeOrphanGroups'
        )
        .mockImplementation(async (ids: string[]) => ({
          deliverable: new Set(ids.filter((id) => id !== 'g-gone')),
          tombstoned: new Set<string>(),
        }));

      const page = await start(2);

      expect(names(page.rows)).toEqual(['good']);
      expect(page.end).toBe(true);
      expect(purge).toHaveBeenCalledTimes(2);
      warnSpy.mockRestore();
      purge.mockRestore();
    });

    it('bounds the work of one request: past the turn cap it answers empty WITH the cursor and end: false', async () => {
      // Pages of nothing but dropped rows (limit 2 cuts every two), more than the cap allows in one
      // request, then a good row. A request must not read them all: the client gives up on ten
      // silent seconds. The answer is empty, carries the cursor, and says more follows.
      const gone = (n: number) => ({
        ...row(`g${String(n).padStart(3, '0')}`, 10, n),
        groupId: 'g-gone',
      });
      table = [
        ...Array.from({ length: 2 * (PULL_MAX_EMPTY_TURNS + 3) }, (_, i) => gone(i)),
        row('good', 10, 999),
      ];
      const warnSpy = jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
      const purge = jest
        .spyOn(
          service as unknown as { purgeOrphanGroups: (ids: string[]) => Promise<unknown> },
          'purgeOrphanGroups'
        )
        .mockImplementation(async (ids: string[]) => ({
          deliverable: new Set(ids.filter((id) => id !== 'g-gone')),
          tombstoned: new Set<string>(),
        }));

      const first = await start(2);

      expect(first.rows).toEqual([]);
      expect(first.end).toBe(false);
      expect(first.next).not.toBeNull();
      // One request read exactly the cap's worth of pages.
      expect(purge).toHaveBeenCalledTimes(PULL_MAX_EMPTY_TURNS);
      // And following the cursor, as a client does, reaches the good row.
      let page = first;
      for (let guard = 0; guard < 20 && page.rows.length === 0 && !page.end; guard++) {
        page = await pull(2, page.next as string);
      }
      expect(names(page.rows)).toEqual(['good']);
      warnSpy.mockRestore();
      purge.mockRestore();
    });

    it('never pages by OFFSET: the chunk reads resume after the last row they read', async () => {
      table = Array.from({ length: 120 }, (_, i) => row(`m${i}`, 10, i));

      await start(500);

      expect(asked.map((a) => a.after)).toEqual([null, 'm49', 'm99']);
    });

    it('wins over the date form when both are sent', async () => {
      table = [row('a', 10, 0), row('b', 10, 1), row('c', 10, 2)];
      const first = await start(1);

      const page = await pull(500, first.next as string, '2026-01-01T00:00:00.001Z');

      expect(names(page.rows)).toEqual(['b', 'c']);
      expect(conditions.some((c) => c.includes(':after'))).toBe(false);
    });

    it('refuses a token it did not mint, as a client error and before any read', async () => {
      table = [row('a', 10, 0)];

      await expect(pull(500, 'k1.garbage')).rejects.toThrow(BadRequestException);

      expect(asked).toEqual([]);
    });

    it('leaves the date form as it was for an installed app: a page never ends inside a tie', async () => {
      table = [row('a', 10, 0), row('t1', 10, 5), row('t2', 10, 5), row('z', 10, 9)];

      const page = await pull(2, undefined, '2025-12-31T23:59:59.000Z');

      // Cut at 'a' + 't1' by the row limit, but t2 shares t1's instant: it travels too.
      expect(names(page.rows)).toEqual(['a', 't1', 't2']);
    });
  });

  it('returns what the queue holds and stops, when that is less than a page', async () => {
    table = [row('a', 10, 0), row('b', 10, 1)];

    const page = await fetch(500);

    expect(names(page)).toEqual(['a', 'b']);
    // The short chunk proves the end of the queue; there is no second read to make.
    expect(asked).toEqual([{ after: null, take: PENDING_FETCH_CHUNK_ROWS }]);
  });

  it('returns nothing, and asks once, for a device with an empty queue', async () => {
    const page = await fetch(500);

    expect(page).toEqual([]);
    expect(asked).toHaveLength(1);
  });
});
