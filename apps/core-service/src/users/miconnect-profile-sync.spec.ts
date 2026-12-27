import { Logger } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import { User } from './entities/user.entity';
import { UsersService } from './users.service';
import type { UserBlocksService } from './user-blocks.service';
import {
  MiconnectProfileSyncService,
  SYNC_MAX_CONSECUTIVE_FAILURES,
} from './miconnect-profile-sync.service';
import {
  MiconnectAccountClient,
  type MiconnectAccount,
  type MiconnectAccountRead,
} from './miconnect-account.client';
import { claimsOfAccount } from './miconnect-account-claims';
import { parseProfileClaims } from './miconnect-profile';
import { TEST_GRID, testGridQuery } from './grid.fixture';
import { schoolMailDigestOf } from './school-mail-digest';

const KEY = 'k'.repeat(40);

type Row = Record<string, unknown> & { id: string; miconnectUuid: string | null };

const base = (id: string, uuid: string | null, extra: Partial<Row> = {}): Row => ({
  id,
  miconnectUuid: uuid,
  displayName: 'Old Name',
  firstName: 'Old',
  lastName: 'Name',
  campus: 'gardanne',
  cursus: [{ formation: 'ISMIN', promo: 2020 }],
  posts: [],
  alumniLinked: false,
  mailClass: 'student',
  schoolMailDigest: null,
  promo: 2020,
  formation: 'ISMIN',
  ...extra,
});

/**
 * An in-memory users table behind the repository calls BOTH the sign-in (`findOne`, `update`) and the
 * sync (`find`, a guarded `createQueryBuilder` update, `count`) make. The guarded update is honoured
 * the way PostgreSQL would: every `was_<column>` parameter must equal what the row holds NOW.
 */
function fakeRepo(rows: Row[]) {
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const update = jest.fn(async (where: { id: string }, changes: Record<string, unknown>) => {
    const row = rows.find((r) => r.id === where.id);
    if (!row) return { affected: 0 };
    Object.assign(row, changes);
    return { affected: 1 };
  });
  const find = jest.fn(
    async (opts: { select?: string[]; where: { id: { value: string } }; take: number }) =>
      rows
        .filter((r) => r.miconnectUuid !== null && r.id > opts.where.id.value)
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, opts.take)
        .map((r) => ({ ...r }))
  );
  const findOne = jest.fn(async (opts: { where: { id: string } }) => {
    const row = rows.find((r) => r.id === opts.where.id);
    return row ? { ...row } : null;
  });
  const count = jest.fn(
    async (opts: { where: { id: string } }) => rows.filter((r) => r.id === opts.where.id).length
  );
  const createQueryBuilder = jest.fn(() => {
    let changes: Record<string, unknown> = {};
    const params: Record<string, unknown> = {};
    const qb = {
      update: () => qb,
      set: (c: Record<string, unknown>) => {
        changes = c;
        return qb;
      },
      where: (_sql: string, p: Record<string, unknown>) => {
        Object.assign(params, p);
        return qb;
      },
      andWhere: (_sql: string, p: Record<string, unknown>) => {
        Object.assign(params, p);
        return qb;
      },
      execute: async () => {
        const row = rows.find((r) => r.id === params.id);
        if (!row) return { affected: 0 };
        for (const [k, v] of Object.entries(params)) {
          if (!k.startsWith('was_')) continue;
          const column = k.slice(4);
          // The cursus guard is a jsonb cast of a JSON string.
          const was = column === 'cursus' ? JSON.parse(v as string) : v;
          if (!same(row[column], was)) return { affected: 0 };
        }
        Object.assign(row, changes);
        return { affected: 1 };
      },
    };
    return qb;
  });
  const repo = { find, findOne, update, count, createQueryBuilder };
  const getRepository = jest.fn(() => repo);
  return {
    dataSource: { getRepository, query: testGridQuery } as unknown as DataSource,
    repo: repo as unknown as Repository<User>,
    update,
    find,
    createQueryBuilder,
  };
}

const account = (uuid: string, extra: Partial<MiconnectAccount> = {}): MiconnectAccount => ({
  uuid,
  pk: 1,
  username: 'jdoe',
  name: 'Jane Doe',
  email: '  Jane.Doe@ETU.emse.fr ',
  attributes: {
    profile: {
      campus: 'saint-etienne',
      cursus: [{ formation: 'ICM', promo: 2024 }],
      posts: ['EMSE'],
      firstName: 'Jane',
      lastName: 'Doe',
    },
  },
  alumniLinked: true,
  casIdentifier: 'jdoe',
  ...extra,
});

function client(reads: Record<string, MiconnectAccountRead>, configured = true) {
  const c = new MiconnectAccountClient();
  jest.spyOn(c, 'config').mockReturnValue(configured ? { baseUrl: 'http://x', token: 't' } : null);
  const read = jest
    .spyOn(c, 'read')
    .mockImplementation(async (uuid) => reads[uuid] ?? { kind: 'not_found' });
  return { c, read };
}

describe('MiconnectProfileSyncService', () => {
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

  it('overwrites every field MiConnect holds, counts them, and logs no address or name', async () => {
    const table = [base('a1', 'u1'), base('a2', 'u2')];
    const { dataSource } = fakeRepo(table);
    const { c } = client({
      u1: { kind: 'found', account: account('u1') },
      u2: { kind: 'not_found' },
    });
    const summary = await new MiconnectProfileSyncService(dataSource, c).run();
    expect(table[0]).toMatchObject({
      displayName: 'Jane Doe',
      firstName: 'Jane',
      lastName: 'Doe',
      campus: 'saint-etienne',
      cursus: [{ formation: 'ICM', promo: 2024 }],
      posts: ['EMSE'],
      alumniLinked: true,
      mailClass: 'student',
      promo: 2024,
      formation: 'ICM',
      schoolMailDigest: schoolMailDigestOf('jane.doe@etu.emse.fr'),
    });
    expect(summary).toMatchObject({
      scanned: 2,
      changedRows: 1,
      unchanged: 0,
      notFoundInMiconnect: 1,
      errors: 0,
    });
    expect(summary.changedFields).toMatchObject({ campus: 1, cursus: 1, schoolMailDigest: 1 });
    // The account MiConnect no longer finds is left exactly as it was.
    expect(table[1]).toEqual(base('a2', 'u2'));
    expect(JSON.stringify(logs)).not.toMatch(/jane|doe|@emse|@etu/i);
  });

  it('a sign-in and the sync leave the SAME stored row from the same MiConnect account', async () => {
    const a = account('u1');
    const { claims, names, schoolMailGranted } = claimsOfAccount(a);
    // Sign-in: UsersService.findOrCreateFromOidc on the claims authentik would send.
    const signInTable = [base('a1', 'u1')];
    const signIn = new UsersService(
      fakeRepo(signInTable).repo,
      {} as DataSource,
      {} as UserBlocksService
    );
    await signIn.findOrCreateFromOidc(
      'a1',
      names.displayName,
      names.firstName,
      names.lastName,
      parseProfileClaims(claims, TEST_GRID, 'x', schoolMailGranted)
    );
    // Sync: the same account, the same starting row.
    const syncTable = [base('a1', 'u1')];
    const { dataSource } = fakeRepo(syncTable);
    const { c } = client({ u1: { kind: 'found', account: a } });
    await new MiconnectProfileSyncService(dataSource, c).run();
    expect(syncTable[0]).toEqual(signInTable[0]);
    expect(syncTable[0].schoolMailDigest).toBe(schoolMailDigestOf('jane.doe@etu.emse.fr'));
  });

  it('is idempotent: a second run writes nothing', async () => {
    const table = [base('a1', 'u1')];
    const { dataSource, createQueryBuilder } = fakeRepo(table);
    const { c } = client({ u1: { kind: 'found', account: account('u1') } });
    const service = new MiconnectProfileSyncService(dataSource, c);
    await service.run();
    createQueryBuilder.mockClear();
    const second = await service.run();
    expect(createQueryBuilder).not.toHaveBeenCalled();
    expect(second).toMatchObject({ scanned: 1, unchanged: 1, changedRows: 0 });
  });

  it('NO BLANKING from absence: an account MiConnect holds no profile for keeps campus, cursus, posts, promo, formation', async () => {
    const table = [base('a1', 'u1', { posts: ['EMSE'] })];
    const { dataSource } = fakeRepo(table);
    // Alumni-only record: no `attributes.profile` at all.
    const { c } = client({
      u1: { kind: 'found', account: account('u1', { attributes: {}, alumniLinked: true }) },
    });
    const summary = await new MiconnectProfileSyncService(dataSource, c).run();
    expect(table[0]).toMatchObject({
      campus: 'gardanne',
      cursus: [{ formation: 'ISMIN', promo: 2020 }],
      posts: ['EMSE'],
      promo: 2020,
      formation: 'ISMIN',
      // A POSITIVE differing value still overwrites.
      alumniLinked: true,
    });
    // What a wholesale replace would have taken is counted and accused, never written.
    expect(summary.shrank).toBe(1);
    expect(logs.some((l) => l.includes('[MICONNECT_SYNC_SHRANK]'))).toBe(true);
  });

  it('a concurrent sign-in between the read and the write is not overwritten (raced, retried next run)', async () => {
    const table = [base('a1', 'u1')];
    const { dataSource } = fakeRepo(table);
    const { c, read } = client({});
    read.mockImplementation(async () => {
      // The sign-in lands after the page was loaded and before the sync writes.
      table[0].campus = 'provence';
      return { kind: 'found', account: account('u1') };
    });
    const service = new MiconnectProfileSyncService(dataSource, c);
    const first = await service.run();
    expect(first).toMatchObject({ raced: 1, changedRows: 0 });
    expect(table[0].campus).toBe('provence');
    expect(table[0].cursus).toEqual([{ formation: 'ISMIN', promo: 2020 }]);
    // The next run reads the new row and converges.
    read.mockImplementation(async () => ({ kind: 'found', account: account('u1') }));
    const second = await service.run();
    expect(second).toMatchObject({ raced: 0, changedRows: 1 });
    expect(table[0].campus).toBe('saint-etienne');
  });

  it('a row erased between the read and the write is counted and not re-created', async () => {
    const table = [base('a1', 'u1')];
    const { dataSource } = fakeRepo(table);
    const { c, read } = client({});
    read.mockImplementation(async () => {
      table.splice(0, 1);
      return { kind: 'found', account: account('u1') };
    });
    const summary = await new MiconnectProfileSyncService(dataSource, c).run();
    expect(summary).toMatchObject({ rowGone: 1, changedRows: 0, errors: 0 });
    expect(table).toHaveLength(0);
  });

  it('without the digest key it says so ONCE, still syncs the profile and writes no digest', async () => {
    delete process.env.SCHOOL_MAIL_DIGEST_KEY;
    const table = [base('a1', 'u1')];
    const { dataSource } = fakeRepo(table);
    const { c } = client({ u1: { kind: 'found', account: account('u1') } });
    const service = new MiconnectProfileSyncService(dataSource, c);
    await service.run();
    await service.run();
    expect(
      logs.filter((l) => l.startsWith('[MICONNECT_SYNC]') && l.includes('SCHOOL_MAIL_DIGEST_KEY'))
    ).toHaveLength(1);
    expect(table[0].campus).toBe('saint-etienne');
    expect(table[0].schoolMailDigest).toBeNull();
  });

  it('a deterministic answer about one account is skipped; only transport failures abort the run', async () => {
    const table = ['a1', 'a2', 'a3', 'a4', 'a5'].map((id, i) => base(id, `u${i + 1}`));
    const { dataSource } = fakeRepo(table);
    const answer: MiconnectAccountRead = {
      kind: 'failed',
      reason: 'unexpected answer',
      cause: 'answer',
    };
    const { c } = client({
      u1: answer,
      u2: answer,
      u3: answer,
      u4: answer,
      u5: { kind: 'found', account: account('u5') },
    });
    const summary = await new MiconnectProfileSyncService(dataSource, c).run();
    expect(summary).toMatchObject({ scanned: 5, errors: 4, aborted: false, changedRows: 1 });
    expect(table[4].campus).toBe('saint-etienne');
  });

  it('NEVER erases a digest or the class because the address is missing', async () => {
    const digest = schoolMailDigestOf('kept@etu.emse.fr') as string;
    const table = [base('a1', 'u1', { schoolMailDigest: digest, mailClass: 'student' })];
    const { dataSource } = fakeRepo(table);
    // No CAS link and a foreign address: MiConnect states no school address at all.
    const { c } = client({
      u1: {
        kind: 'found',
        account: account('u1', { casIdentifier: null, email: 'x@gmail.example' }),
      },
    });
    await new MiconnectProfileSyncService(dataSource, c).run();
    expect(table[0].schoolMailDigest).toBe(digest);
    expect(table[0].mailClass).toBe('student');
    // The rest of the profile was still synced.
    expect(table[0].campus).toBe('saint-etienne');
  });

  it('changes the class only from a positive address', async () => {
    const table = [base('a1', 'u1', { mailClass: 'student' })];
    const { dataSource } = fakeRepo(table);
    const { c } = client({
      u1: { kind: 'found', account: account('u1', { email: 'jane@emse.fr' }) },
    });
    await new MiconnectProfileSyncService(dataSource, c).run();
    expect(table[0].mailClass).toBe('staff');
    expect(table[0].schoolMailDigest).toBe(schoolMailDigestOf('jane@emse.fr'));
  });

  it('a missing name never blanks a stored one', async () => {
    const table = [base('a1', 'u1')];
    const { dataSource } = fakeRepo(table);
    const a = account('u1', { name: '' });
    a.attributes = {
      profile: { campus: 'gardanne', cursus: [{ formation: 'ISMIN', promo: 2020 }] },
    };
    const { c } = client({ u1: { kind: 'found', account: a } });
    await new MiconnectProfileSyncService(dataSource, c).run();
    expect(table[0]).toMatchObject({ displayName: 'Old Name', firstName: 'Old', lastName: 'Name' });
  });

  it('keeps a cursus MiConnect no longer holds, and accuses it', async () => {
    const table = [base('a1', 'u1')];
    const { dataSource } = fakeRepo(table);
    const a = account('u1');
    a.attributes = { profile: { campus: 'gardanne', cursus: [], posts: ['EMSE'] } };
    const { c } = client({ u1: { kind: 'found', account: a } });
    const summary = await new MiconnectProfileSyncService(dataSource, c).run();
    expect(summary.shrank).toBe(1);
    expect(table[0].cursus).toEqual([{ formation: 'ISMIN', promo: 2020 }]);
    expect(logs.some((l) => l.includes('[MICONNECT_SYNC_SHRANK]'))).toBe(true);
  });

  it('without the token it says so ONCE at warn and asks nobody', async () => {
    const { dataSource, find } = fakeRepo([base('a1', 'u1')]);
    const { c, read } = client({}, false);
    const service = new MiconnectProfileSyncService(dataSource, c);
    await service.run();
    await service.run();
    expect(find).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(logs.filter((l) => l.includes('MICONNECT_READER_TOKEN'))).toHaveLength(1);
  });

  it('stops after consecutive failed reads and says it', async () => {
    const table = [base('a1', 'u1'), base('a2', 'u2'), base('a3', 'u3'), base('a4', 'u4')];
    const { dataSource } = fakeRepo(table);
    const { c, read } = client({});
    read.mockResolvedValue({ kind: 'failed', reason: 'status 403', cause: 'transport' });
    const summary = await new MiconnectProfileSyncService(dataSource, c).run();
    expect(summary.aborted).toBe(true);
    expect(summary.errors).toBe(SYNC_MAX_CONSECUTIVE_FAILURES);
    expect(read).toHaveBeenCalledTimes(SYNC_MAX_CONSECUTIVE_FAILURES);
  });

  it('one account throwing does not stop the others', async () => {
    const table = [base('a1', 'u1'), base('a2', 'u2')];
    const { dataSource } = fakeRepo(table);
    const { c, read } = client({ u2: { kind: 'found', account: account('u2') } });
    read.mockImplementationOnce(async () => {
      throw new Error('boom');
    });
    const summary = await new MiconnectProfileSyncService(dataSource, c).run();
    expect(summary.errors).toBe(1);
    expect(summary.changedRows).toBe(1);
  });
});

describe('claimsOfAccount', () => {
  it('sends school_mail only for a CAS-created account (the mapping rule)', () => {
    expect(claimsOfAccount(account('u1')).schoolMailGranted).toBe(true);
    expect(claimsOfAccount(account('u1', { casIdentifier: null })).schoolMailGranted).toBe(false);
    expect(claimsOfAccount(account('u1', { casIdentifier: 'other' })).schoolMailGranted).toBe(
      false
    );
    expect(claimsOfAccount(account('u1', { email: 'a@alumni.example' })).schoolMailGranted).toBe(
      false
    );
  });
});

describe('MiconnectAccountClient', () => {
  const OLD = { ...process.env };
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    process.env.AUTHENTIK_BASE_URL = 'http://mc.invalid/';
    process.env.MICONNECT_READER_TOKEN = 'tok';
  });
  afterEach(() => {
    process.env = { ...OLD };
    jest.restoreAllMocks();
  });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it('reads the account and both connections, read-only, with the reader token', async () => {
    const f = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        json({
          results: [
            {
              uuid: 'u1',
              pk: 7,
              username: 'jdoe',
              name: 'J',
              email: 'a@etu.emse.fr',
              attributes: {},
            },
          ],
        })
      )
      .mockResolvedValueOnce(json({ pagination: { count: 1 }, results: [{ identifier: 'jdoe' }] }))
      .mockResolvedValueOnce(json({ pagination: { count: 0 }, results: [] }));
    const read = await new MiconnectAccountClient().read('u1');
    expect(read).toMatchObject({
      kind: 'found',
      account: { pk: 7, casIdentifier: 'jdoe', alumniLinked: false },
    });
    expect((f.mock.calls[0] as [string])[0]).toBe(
      'http://mc.invalid/api/v3/core/users/?uuid=u1&include_groups=false'
    );
    expect((f.mock.calls[1] as [string])[0]).toContain('user=7&source__slug=cas-emse');
    const init = f.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe('GET');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('classifies: none, an ignored filter, a status, missing connections, a missing config', async () => {
    const c = new MiconnectAccountClient();
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json({ results: [] }));
    await expect(c.read('u1')).resolves.toEqual({ kind: 'not_found' });
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ results: [{ uuid: 'other', pk: 1, username: 'x' }] }));
    await expect(c.read('u1')).resolves.toEqual({
      kind: 'failed',
      reason: 'unexpected answer',
      cause: 'answer',
    });
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json({}, 403));
    await expect(c.read('u1')).resolves.toEqual({
      kind: 'failed',
      reason: 'status 403',
      cause: 'transport',
    });
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ results: [{ uuid: 'u1', pk: 1, username: 'x' }] }))
      .mockResolvedValueOnce(json({}, 403))
      .mockResolvedValueOnce(json({ pagination: { count: 0 } }));
    await expect(c.read('u1')).resolves.toEqual({
      kind: 'failed',
      reason: 'connections',
      cause: 'transport',
    });
    delete process.env.MICONNECT_READER_TOKEN;
    await expect(c.read('u1')).resolves.toEqual({ kind: 'not_configured' });
  });
});
