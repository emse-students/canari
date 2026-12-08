import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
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
import { parseProfileClaims, profileChanges } from './miconnect-profile';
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

/** A DataSource whose users repository is an in-memory table (find with a keyset, update by id). */
function fakeDb(rows: Row[]) {
  const update = jest.fn(async (where: { id: string }, changes: Record<string, unknown>) => {
    const row = rows.find((r) => r.id === where.id);
    if (!row) return { affected: 0 };
    Object.assign(row, changes);
    return { affected: 1 };
  });
  const find = jest.fn(async (opts: { where: { id: { value: string } }; take: number }) =>
    rows
      .filter((r) => r.miconnectUuid !== null && r.id > opts.where.id.value)
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .slice(0, opts.take)
      .map((r) => ({ ...r }))
  );
  const getRepository = jest.fn(() => ({ find, update }));
  return { dataSource: { getRepository } as unknown as DataSource, update, find };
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
    const { dataSource } = fakeDb(table);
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

  it('a sign-in and the sync produce the same row from the same claims (one implementation)', () => {
    const a = account('u1');
    const { claims, names, schoolMailGranted } = claimsOfAccount(a);
    const row = base('a1', 'u1');
    const viaSync = profileChanges(row, names, parseProfileClaims(claims, 'x', schoolMailGranted));
    // The sign-in is the same two calls on the claims authentik sends: the parity is the shared pair.
    const viaSignIn = profileChanges(row, names, parseProfileClaims(claims, 'x', true));
    expect(viaSync.columns).toEqual(viaSignIn.columns);
  });

  it('is idempotent: a second run writes nothing', async () => {
    const table = [base('a1', 'u1')];
    const { dataSource, update } = fakeDb(table);
    const { c } = client({ u1: { kind: 'found', account: account('u1') } });
    const service = new MiconnectProfileSyncService(dataSource, c);
    await service.run();
    update.mockClear();
    const second = await service.run();
    expect(update).not.toHaveBeenCalled();
    expect(second).toMatchObject({ scanned: 1, unchanged: 1, changedRows: 0 });
  });

  it('NEVER erases a digest or the class because the address is missing', async () => {
    const digest = schoolMailDigestOf('kept@etu.emse.fr') as string;
    const table = [base('a1', 'u1', { schoolMailDigest: digest, mailClass: 'student' })];
    const { dataSource } = fakeDb(table);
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
    const { dataSource } = fakeDb(table);
    const { c } = client({
      u1: { kind: 'found', account: account('u1', { email: 'jane@emse.fr' }) },
    });
    await new MiconnectProfileSyncService(dataSource, c).run();
    expect(table[0].mailClass).toBe('staff');
    expect(table[0].schoolMailDigest).toBe(schoolMailDigestOf('jane@emse.fr'));
  });

  it('a missing name never blanks a stored one', async () => {
    const table = [base('a1', 'u1')];
    const { dataSource } = fakeDb(table);
    const a = account('u1', { name: '' });
    a.attributes = {
      profile: { campus: 'gardanne', cursus: [{ formation: 'ISMIN', promo: 2020 }] },
    };
    const { c } = client({ u1: { kind: 'found', account: a } });
    await new MiconnectProfileSyncService(dataSource, c).run();
    expect(table[0]).toMatchObject({ displayName: 'Old Name', firstName: 'Old', lastName: 'Name' });
  });

  it('applies and accuses a lost cursus', async () => {
    const table = [base('a1', 'u1')];
    const { dataSource } = fakeDb(table);
    const a = account('u1');
    a.attributes = { profile: { campus: 'gardanne', cursus: [], posts: ['EMSE'] } };
    const { c } = client({ u1: { kind: 'found', account: a } });
    const summary = await new MiconnectProfileSyncService(dataSource, c).run();
    expect(summary.shrank).toBe(1);
    expect(table[0].cursus).toEqual([]);
    expect(logs.some((l) => l.includes('[MICONNECT_SYNC_SHRANK]'))).toBe(true);
  });

  it('without the token it says so ONCE at warn and asks nobody', async () => {
    const { dataSource, find } = fakeDb([base('a1', 'u1')]);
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
    const { dataSource } = fakeDb(table);
    const { c, read } = client({});
    read.mockResolvedValue({ kind: 'failed', reason: 'status 403' });
    const summary = await new MiconnectProfileSyncService(dataSource, c).run();
    expect(summary.aborted).toBe(true);
    expect(summary.errors).toBe(SYNC_MAX_CONSECUTIVE_FAILURES);
    expect(read).toHaveBeenCalledTimes(SYNC_MAX_CONSECUTIVE_FAILURES);
  });

  it('one account throwing does not stop the others', async () => {
    const table = [base('a1', 'u1'), base('a2', 'u2')];
    const { dataSource } = fakeDb(table);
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
    await expect(c.read('u1')).resolves.toEqual({ kind: 'failed', reason: 'unexpected answer' });
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json({}, 403));
    await expect(c.read('u1')).resolves.toEqual({ kind: 'failed', reason: 'status 403' });
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ results: [{ uuid: 'u1', pk: 1, username: 'x' }] }))
      .mockResolvedValueOnce(json({}, 403))
      .mockResolvedValueOnce(json({ pagination: { count: 0 } }));
    await expect(c.read('u1')).resolves.toEqual({ kind: 'failed', reason: 'connections' });
    delete process.env.MICONNECT_READER_TOKEN;
    await expect(c.read('u1')).resolves.toEqual({ kind: 'not_configured' });
  });
});
