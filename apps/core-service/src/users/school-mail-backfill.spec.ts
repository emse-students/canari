import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import {
  BACKFILL_MAX_CONSECUTIVE_FAILURES,
  SchoolMailBackfillService,
} from './school-mail-backfill.service';
import { SchoolMailLookupClient, type SchoolMailLookup } from './school-mail-lookup.client';
import { schoolMailDigestOf } from './school-mail-digest';

const KEY = 'k'.repeat(40);
type Row = { id: string; miconnectUuid: string | null; mailClass: string; digest: string | null };

/** A DataSource over an in-memory table that honours the two predicates the service writes. */
function fakeDb(rows: Row[]) {
  const query = jest.fn(async (sql: string, params: unknown[]) => {
    if (sql.startsWith('SELECT')) {
      const [classes, after, limit] = params as [string[], string, number];
      return rows
        .filter((r) => classes.includes(r.mailClass) && r.digest === null && r.id > after)
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, limit)
        .map(({ id, miconnectUuid }) => ({ id, miconnectUuid }));
    }
    const [digest, id, classes] = params as [string, string, string[]];
    const row = rows.find((r) => r.id === id);
    const guarded = sql.includes(`"schoolMailDigest" IS NULL`);
    if (row && (!guarded || row.digest === null) && classes.includes(row.mailClass)) {
      row.digest = digest;
      return [[], 1];
    }
    return [[], 0];
  });
  return { dataSource: { query } as unknown as DataSource, query };
}

function client(answers: Record<string, SchoolMailLookup>, configured = true) {
  const c = new SchoolMailLookupClient();
  jest.spyOn(c, 'config').mockReturnValue(configured ? { baseUrl: 'http://x', token: 't' } : null);
  const addressOf = jest
    .spyOn(c, 'addressOf')
    .mockImplementation(async (uuid) => answers[uuid] ?? { kind: 'not_found' });
  return { c, addressOf };
}

describe('SchoolMailBackfillService', () => {
  let logs: string[];
  beforeEach(() => {
    process.env.SCHOOL_MAIL_DIGEST_KEY = KEY;
    logs = [];
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((m: unknown, ..._rest: unknown[]) => {
        logs.push(String(m));
      });
    }
  });
  afterEach(() => {
    delete process.env.SCHOOL_MAIL_DIGEST_KEY;
    jest.restoreAllMocks();
  });

  const rows = (): Row[] => [
    { id: 'a1', miconnectUuid: 'u1', mailClass: 'student', digest: null },
    { id: 'a2', miconnectUuid: 'u2', mailClass: 'staff', digest: null },
    { id: 'a3', miconnectUuid: 'u3', mailClass: 'student', digest: null }, // alumni address
    { id: 'a4', miconnectUuid: 'u4', mailClass: 'student', digest: null }, // gone at MiConnect
    { id: 'a5', miconnectUuid: 'u5', mailClass: 'none', digest: null }, // never asked
    { id: 'a6', miconnectUuid: 'u6', mailClass: 'student', digest: 'already' }, // never asked
    { id: 'a7', miconnectUuid: null, mailClass: 'student', digest: null }, // no link
  ];
  const answers = {
    u1: { kind: 'found', email: '  Jane.Doe@ETU.emse.fr ' },
    u2: { kind: 'found', email: 'staff@emse.fr' },
    u3: { kind: 'found', email: 'someone@alumni.example' },
    u4: { kind: 'not_found' },
  } as Record<string, SchoolMailLookup>;

  it('writes the SAME digest a sign-in would (normalised), skips non-school and unlinked, counts all', async () => {
    const table = rows();
    const { dataSource } = fakeDb(table);
    const { c, addressOf } = client(answers);
    const summary = await new SchoolMailBackfillService(dataSource, c).run();
    expect(summary).toEqual({
      scanned: 4 + 1, // a1-a4 and the unlinked a7; a5 (none) and a6 (digest held) never selected
      written: 2,
      noSchoolAddress: 1,
      notFoundInMiconnect: 1,
      noLink: 1,
      errors: 0,
      aborted: false,
    });
    expect(table[0].digest).toBe(schoolMailDigestOf('jane.doe@etu.emse.fr'));
    expect(table[1].digest).toBe(schoolMailDigestOf('staff@emse.fr'));
    expect(table[2].digest).toBeNull();
    expect(table[4].digest).toBeNull();
    expect(table[5].digest).toBe('already');
    expect(addressOf).toHaveBeenCalledTimes(4);
    // The class column is never written, and no address ever reaches a log.
    expect(JSON.stringify(logs)).not.toMatch(/doe|@emse|alumni\.example/i);
    expect(table.map((r) => r.mailClass)).toEqual(rows().map((r) => r.mailClass));
  });

  it('is idempotent: a second run writes nothing', async () => {
    const table = rows();
    const { dataSource } = fakeDb(table);
    const { c, addressOf } = client(answers);
    const service = new SchoolMailBackfillService(dataSource, c);
    await service.run();
    addressOf.mockClear();
    const second = await service.run();
    // Only the three accounts that stay without a digest are re-read; none is written.
    expect(second.written).toBe(0);
    expect(table.filter((r) => r.digest !== null)).toHaveLength(3);
  });

  it('a digest written by a sign-in meanwhile is never overwritten', async () => {
    const table: Row[] = [{ id: 'b1', miconnectUuid: 'u1', mailClass: 'student', digest: null }];
    const { dataSource } = fakeDb(table);
    const { c } = client(answers);
    c.addressOf = async () => {
      table[0].digest = 'from-sign-in';
      return answers.u1;
    };
    const summary = await new SchoolMailBackfillService(dataSource, c).run();
    expect(summary.written).toBe(0);
    expect(table[0].digest).toBe('from-sign-in');
  });

  it('without the token it says so ONCE at warn and asks nobody', async () => {
    const { dataSource, query } = fakeDb(rows());
    const { c, addressOf } = client(answers, false);
    const service = new SchoolMailBackfillService(dataSource, c);
    await service.run();
    await service.run();
    expect(query).not.toHaveBeenCalled();
    expect(addressOf).not.toHaveBeenCalled();
    expect(logs.filter((l) => l.includes('MICONNECT_READER_TOKEN'))).toHaveLength(1);
  });

  it('without the digest key it does nothing either', async () => {
    delete process.env.SCHOOL_MAIL_DIGEST_KEY;
    const { dataSource, query } = fakeDb(rows());
    const { c } = client(answers);
    await new SchoolMailBackfillService(dataSource, c).run();
    expect(query).not.toHaveBeenCalled();
  });

  it('stops after consecutive failed reads and says it; errors are counted', async () => {
    const table = rows();
    const { dataSource } = fakeDb(table);
    const { c, addressOf } = client({});
    addressOf.mockResolvedValue({ kind: 'failed', reason: 'status 403' });
    const summary = await new SchoolMailBackfillService(dataSource, c).run();
    expect(summary.aborted).toBe(true);
    expect(summary.errors).toBe(BACKFILL_MAX_CONSECUTIVE_FAILURES);
    expect(addressOf).toHaveBeenCalledTimes(BACKFILL_MAX_CONSECUTIVE_FAILURES);
    expect(table.every((r) => r.digest === null || r.digest === 'already')).toBe(true);
  });

  it('one account throwing does not stop the others', async () => {
    const table = rows();
    const { dataSource } = fakeDb(table);
    const { c, addressOf } = client(answers);
    addressOf.mockImplementationOnce(async () => {
      throw new Error('boom');
    });
    const summary = await new SchoolMailBackfillService(dataSource, c).run();
    expect(summary.errors).toBe(1);
    expect(summary.written).toBe(1);
  });
});

describe('SchoolMailLookupClient', () => {
  const OLD = { ...process.env };
  afterEach(() => {
    process.env = { ...OLD };
    jest.restoreAllMocks();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    process.env.AUTHENTIK_BASE_URL = 'http://mc.invalid/';
    process.env.MICONNECT_READER_TOKEN = 'tok';
  });
  const answer = (status: number, body?: unknown) =>
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(body === undefined ? null : JSON.stringify(body), { status })
      );

  it('reads the address of exactly the account asked, read-only, with the reader token', async () => {
    const f = answer(200, { results: [{ uuid: 'u1', email: 'a@etu.emse.fr' }] });
    await expect(new SchoolMailLookupClient().addressOf('u1')).resolves.toEqual({
      kind: 'found',
      email: 'a@etu.emse.fr',
    });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://mc.invalid/api/v3/core/users/?uuid=u1&include_groups=false');
    expect(init.method).toBe('GET');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('classifies: none, an ignored filter, a status, a missing config', async () => {
    const c = new SchoolMailLookupClient();
    answer(200, { results: [] });
    await expect(c.addressOf('u1')).resolves.toEqual({ kind: 'not_found' });
    answer(200, { results: [{ uuid: 'other', email: 'x@emse.fr' }] });
    await expect(c.addressOf('u1')).resolves.toEqual({
      kind: 'failed',
      reason: 'unexpected answer',
    });
    answer(403);
    await expect(c.addressOf('u1')).resolves.toEqual({ kind: 'failed', reason: 'status 403' });
    delete process.env.MICONNECT_READER_TOKEN;
    await expect(c.addressOf('u1')).resolves.toEqual({ kind: 'not_configured' });
  });
});
