import { Logger } from '@nestjs/common';
import { generateKeyPairSync, verify } from 'node:crypto';
import type { DataSource, EntityManager } from 'typeorm';
import {
  ALUMNI_MERGE_SITES,
  ALUMNI_MERGE_SITE_PATH,
  AlumniMergeSiteJobsService,
  isJobless,
} from './alumni-merge-site-jobs.service';
import { ALUMNI_MERGE_TOKEN_TYPE } from '../auth/handoff/handoff-token';

jest.mock('axios');

/**
 * THE SIBLING-SITE JOBS OF A COMPLETED ALUMNI MERGE (D52-D54): one durable job per site, a signed call
 * each, a typed 409 blocks without retry, a 404 waits for the site (UNREADY, no line per try),
 * anything else retries with backoff, every settling write checks it found the job as claimed, and the
 * daily report accuses a job pending over a day, names each unready site once, and names each closed
 * merge with no job - the same merges the admin page warns about. The table is scripted; the SQL's
 * shape is the claim the account erasure's integration spec runs against a real PostgreSQL.
 */
describe('AlumniMergeSiteJobsService', () => {
  const axios = jest.requireMock('axios') as { post: jest.Mock };
  const saved = { key: process.env.HANDOFF_SIGNING_KEY, url: process.env.FRONTEND_URL };
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  let log: Record<'log' | 'warn' | 'error' | 'debug', jest.SpyInstance>;

  beforeEach(() => {
    process.env.HANDOFF_SIGNING_KEY = privateKey
      .export({ format: 'der', type: 'pkcs8' })
      .toString('base64');
    process.env.FRONTEND_URL = 'https://canari.example';
    log = {
      log: jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined),
      warn: jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
      error: jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined),
      debug: jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined),
    };
    axios.post = jest.fn();
  });
  afterEach(() => {
    process.env.HANDOFF_SIGNING_KEY = saved.key;
    process.env.FRONTEND_URL = saved.url;
    jest.restoreAllMocks();
  });

  const JOB = {
    id: 'job-1',
    mergeId: 'merge-1',
    site: 'migallery',
    kind: 'transfer',
    duplicateSubject: 'sub-dup',
    targetSubject: 'sub-target',
    attempts: 0,
  };

  /**
   * A service over a scripted table: `claims` are what each claim returns, in order; `waiting` what
   * the report's per-site count of unready jobs returns; `closed` the closed merges and `jobs` the
   * job rows the page and the report read; `gone` makes every settling write find no row (the job
   * changed or left under the call), and `now` is what re-reading the row then finds.
   */
  function make(
    claims: unknown[][] = [],
    report: unknown[] = [],
    opts: {
      waiting?: unknown[];
      gone?: boolean;
      now?: unknown[];
      closed?: Array<{ id: string }>;
      jobs?: Array<{ mergeId: string }>;
    } = {}
  ) {
    const queries: Array<[string, unknown[] | undefined]> = [];
    let claim = 0;
    const dataSource = {
      query: jest.fn(async (sql: string, params?: unknown[]): Promise<unknown> => {
        queries.push([sql, params]);
        if (sql.includes('FROM alumni_merges') && sql.includes('"cancelledAt" IS NULL')) {
          const closed = opts.closed ?? [];
          return params?.length ? closed.slice(0, params[0] as number) : closed;
        }
        if (sql.includes('"mergeId" = ANY($1)')) {
          const ids = params?.[0] as string[];
          return (opts.jobs ?? []).filter((j) => ids.includes(j.mergeId));
        }
        if (sql.includes('FOR UPDATE SKIP LOCKED')) return [claims[claim++] ?? [], 0];
        if (sql.includes('AS pending')) return [{ pending: 1, unready: 0, blocked: 0 }];
        if (sql.includes('GROUP BY site')) return opts.waiting ?? [];
        if (sql.includes('"createdAt" < now()')) return report;
        if (sql.includes('RETURNING id')) return opts.gone ? [[], 0] : [[{ id: params?.[0] }], 1];
        if (sql.startsWith('SELECT kind, "completedAt"')) return opts.now ?? [];
        return [[], 1];
      }),
    };
    const service = new AlumniMergeSiteJobsService(dataSource as unknown as DataSource);
    return { service, queries };
  }

  it('owes one job per MiConnect site of the contract: Sky, MiGallery, Le Cercle - not Portail-etu', async () => {
    expect([...ALUMNI_MERGE_SITES].sort()).toEqual(['le-cercle', 'migallery', 'sky']);
    const { service } = make();
    const manager = { query: jest.fn(async () => []) };
    await service.writeJobs(
      manager as unknown as EntityManager,
      'merge-1',
      'sub-dup',
      'sub-target'
    );
    expect(manager.query).toHaveBeenCalledTimes(3);
    for (const [sql, params] of manager.query.mock.calls as unknown as [string, unknown[]][]) {
      expect(sql).toContain('ON CONFLICT ("mergeId", site) DO NOTHING');
      expect(params).toEqual(['merge-1', expect.any(String), 'transfer', 'sub-dup', 'sub-target']);
    }
  });

  it('writes erase jobs, naming no target, for a merge whose target was erased before the close', async () => {
    const { service } = make();
    const manager = { query: jest.fn(async () => []) };
    await service.writeJobs(manager as unknown as EntityManager, 'merge-1', 'sub-dup', null);
    for (const [, params] of manager.query.mock.calls as unknown as [string, unknown[]][]) {
      expect(params).toEqual(['merge-1', expect.any(String), 'erase', 'sub-dup', null]);
    }
  });

  it("calls the site with a 60 s canari-merge+jwt naming both subjects, and completes on the site's outcome", async () => {
    const { service, queries } = make([[JOB]]);
    axios.post.mockResolvedValue({ status: 200, data: { outcome: 'transferred' } });
    await service.drain();

    const [url, , config] = axios.post.mock.calls[0] as [
      string,
      unknown,
      { headers: { authorization: string } },
    ];
    expect(url).toBe(`https://gallery.mitv.fr${ALUMNI_MERGE_SITE_PATH}`);
    const token = config.headers.authorization.replace(/^Bearer /, '');
    const [header, claims, signature] = token.split('.');
    const h = JSON.parse(Buffer.from(header, 'base64url').toString());
    const c = JSON.parse(Buffer.from(claims, 'base64url').toString());
    expect(h).toEqual(expect.objectContaining({ alg: 'ES256', typ: ALUMNI_MERGE_TOKEN_TYPE }));
    expect(c).toEqual(
      expect.objectContaining({
        aud: 'migallery',
        mode: 'transfer',
        dup: 'sub-dup',
        target: 'sub-target',
        jti: 'job-1',
      })
    );
    expect(c.exp - c.iat).toBe(60);
    expect(
      verify(
        'sha256',
        Buffer.from(`${header}.${claims}`),
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url')
      )
    ).toBe(true);
    const done = queries.find(([sql]) => sql.includes('"completedAt" = now()'));
    // Settled on the job AS CLAIMED: still owed, and of the kind it was claimed with.
    expect(done?.[0]).toContain('AND kind = $2 RETURNING id');
    expect(done?.[1]).toEqual(['job-1', 'transfer', 'transferred']);
    expect(log.error).not.toHaveBeenCalled();
  });

  it('an erase (the target was erased) names no target, and its row is deleted once done', async () => {
    const { service, queries } = make([
      [{ ...JOB, mergeId: null, kind: 'erase', targetSubject: null }],
    ]);
    axios.post.mockResolvedValue({ status: 200, data: { outcome: 'absent' } });
    await service.drain();
    const config = axios.post.mock.calls[0][2] as { headers: { authorization: string } };
    const claims = JSON.parse(
      Buffer.from(config.headers.authorization.split('.')[1], 'base64url').toString()
    );
    expect(claims).toEqual(
      expect.objectContaining({ mode: 'erase', dup: 'sub-dup', jti: 'job-1' })
    );
    expect(claims).not.toHaveProperty('target');
    const done = queries.find(([sql]) => sql.startsWith('DELETE FROM alumni_merge_site_jobs'));
    expect(done?.[1]).toEqual(['job-1', 'erase']);
    expect(log.log).toHaveBeenCalledWith(expect.stringContaining('done merge=erased job=job-1'));
  });

  it('a transfer turned into an erase under the call is the EXPECTED race: info, and one WARN when it landed', async () => {
    const { service } = make([[JOB]], [], {
      gone: true,
      now: [{ kind: 'erase', completedAt: null }],
    });
    axios.post.mockResolvedValue({ status: 200, data: { outcome: 'transferred' } });
    await service.drain();
    expect(log.log).toHaveBeenCalledWith(
      expect.stringContaining('became an erase during the call')
    );
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('site=migallery job=job-1 transferred')
    );
    expect(log.error).not.toHaveBeenCalled();
    expect(log.log).not.toHaveBeenCalledWith(expect.stringContaining('[ALUMNI_MERGE_SITE] done'));
  });

  it('the same race with nothing moved on the site (absent) leaves no warning', async () => {
    const { service } = make([[JOB]], [], {
      gone: true,
      now: [{ kind: 'erase', completedAt: null }],
    });
    axios.post.mockResolvedValue({ status: 200, data: { outcome: 'absent' } });
    await service.drain();
    expect(log.log).toHaveBeenCalledWith(
      expect.stringContaining('became an erase during the call')
    );
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  it('a job GONE under its lease is a broken invariant, said at ERROR, and records nothing', async () => {
    const { service } = make([[JOB]], [], { gone: true, now: [] });
    axios.post.mockResolvedValue({ status: 200, data: { outcome: 'transferred' } });
    await service.drain();
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('its row is gone'));
    expect(log.log).not.toHaveBeenCalledWith(expect.stringContaining('[ALUMNI_MERGE_SITE] done'));
  });

  it.each([
    [
      'an erase answered transferred',
      { kind: 'erase', mergeId: null, targetSubject: null },
      'transferred',
    ],
    ['an erase answered merged', { kind: 'erase', mergeId: null, targetSubject: null }, 'merged'],
    ['a transfer answered erased', {}, 'erased'],
  ] as const)(
    'an outcome its kind may not answer is a broken contract at ERROR, never done: %s',
    async (_name, over, outcome) => {
      const { service, queries } = make([[{ ...JOB, ...over }]]);
      axios.post.mockResolvedValue({ status: 200, data: { outcome } });
      await service.drain();
      expect(queries.some(([sql]) => sql.includes('"completedAt" = now()'))).toBe(false);
      expect(queries.some(([sql]) => sql.startsWith('DELETE FROM'))).toBe(false);
      const retried = queries.find(([sql]) => sql.includes('attempts = $3'));
      expect(retried?.[1]?.[3]).toContain('SITE_ANSWER_MALFORMED');
      expect(log.error).toHaveBeenCalledWith(expect.stringContaining(`names ${outcome}`));
    }
  );

  it('a typed 409 BLOCKS the job: no retry, an error line', async () => {
    const { service, queries } = make([[JOB]]);
    axios.post.mockRejectedValue({
      response: { status: 409, data: { code: 'ALUMNI_MERGE_TARGET_CLOSED' } },
    });
    await service.drain();
    const blocked = queries.find(([sql]) => sql.includes('"blockedAt" = now()'));
    expect(blocked?.[1]).toEqual(['job-1', 'transfer', 'HTTP 409 ALUMNI_MERGE_TARGET_CLOSED']);
    expect(queries.some(([sql]) => sql.includes('attempts = $3'))).toBe(false);
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('BLOCKED merge=merge-1'));
  });

  it('a transport failure retries with backoff', async () => {
    const { service, queries } = make([[JOB]]);
    axios.post.mockRejectedValue(
      Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
    );
    await service.drain();
    const retried = queries.find(([sql]) => sql.includes('attempts = $3'));
    expect(retried?.[1]).toEqual(['job-1', 'transfer', 1, 'ECONNREFUSED', 30]);
    expect(queries.some(([sql]) => sql.includes('"blockedAt" = now()'))).toBe(false);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('retried in 30s'));
  });

  it('a 2xx naming no outcome is retried at ERROR, never completed', async () => {
    const { service, queries } = make([[JOB]]);
    axios.post.mockResolvedValue({ status: 200, data: {} });
    await service.drain();
    expect(queries.some(([sql]) => sql.includes('"completedAt" = now()'))).toBe(false);
    expect(queries.find(([sql]) => sql.includes('attempts = $3'))?.[1]?.[3]).toContain(
      'SITE_ANSWER_MALFORMED'
    );
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('names no outcome'));
  });

  it('a 404 (the site has not shipped its endpoint) is UNREADY: asked again daily, no WARN, no attempt counted', async () => {
    const { service, queries } = make([[JOB]]);
    axios.post.mockRejectedValue({ response: { status: 404, data: {} } });
    await service.drain();
    expect(queries.some(([sql]) => sql.includes('"blockedAt" = now()'))).toBe(false);
    expect(queries.some(([sql]) => sql.includes('attempts = $3'))).toBe(false);
    const unready = queries.find(([sql]) => sql.includes('"unreadySince" = COALESCE'));
    expect(unready?.[0]).toContain('make_interval(hours => $4)');
    expect(unready?.[1]).toEqual(['job-1', 'transfer', 'HTTP 404 route_missing', 24]);
    expect(log.debug).toHaveBeenCalledWith(
      expect.stringContaining('answers 404: it does not serve the route yet')
    );
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  it('a 503 naming not_configured is UNREADY too: the site serves the path, its trust is not set', async () => {
    const { service, queries } = make([[JOB]]);
    axios.post.mockRejectedValue({
      response: { status: 503, data: { outcome: 'not_configured' } },
    });
    await service.drain();
    const unready = queries.find(([sql]) => sql.includes('"unreadySince" = COALESCE'));
    expect(unready?.[1]).toEqual(['job-1', 'transfer', 'HTTP 503 not_configured', 24]);
    expect(log.debug).toHaveBeenCalledWith(
      expect.stringContaining("its trust in Canari's keys is unset")
    );
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('a 503 naming anything else (keys_unavailable) is an ordinary failure, retried with backoff', async () => {
    const { service, queries } = make([[JOB]]);
    axios.post.mockRejectedValue({
      response: { status: 503, data: { outcome: 'keys_unavailable' } },
    });
    await service.drain();
    expect(queries.some(([sql]) => sql.includes('"unreadySince" = COALESCE'))).toBe(false);
    expect(queries.find(([sql]) => sql.includes('secs => $5'))?.[1]?.[2]).toBe(1);
  });

  it('a 401 is a typed refusal: an ERROR naming the site and the class on EVERY attempt, asked again hourly', async () => {
    const { service, queries } = make([[JOB], [{ ...JOB, attempts: 1 }]]);
    axios.post.mockRejectedValue({
      response: { status: 401, data: { outcome: 'wrong_audience' } },
    });
    await service.drain();
    const refused = queries.filter(([sql]) => sql.includes('hours => $5'));
    expect(refused.map(([, params]) => params)).toEqual([
      ['job-1', 'transfer', 1, 'HTTP 401 wrong_audience', 1],
      ['job-1', 'transfer', 2, 'HTTP 401 wrong_audience', 1],
    ]);
    const lines = log.error.mock.calls.map(([line]) => String(line));
    expect(lines.filter((l) => l.includes('REFUSED merge=merge-1 site=migallery'))).toHaveLength(2);
    expect(lines.every((l) => !l.includes('BLOCKED'))).toBe(true);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('a 401 whose body names no class is still a refusal, said unclassified - never prose', async () => {
    const { service } = make([[JOB]]);
    axios.post.mockRejectedValue({ response: { status: 401, data: { message: 'Unauthorized!' } } });
    await service.drain();
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('class=unclassified'));
  });

  it('the daily report names each unready site ONCE per answer at warning, saying what it answered, never as overdue', async () => {
    const { service, queries } = make([], [], {
      waiting: [
        {
          site: 'sky',
          lastError: 'HTTP 404 route_missing',
          jobs: 3,
          since: new Date('2026-11-20T00:00:00Z'),
        },
        {
          site: 'migallery',
          lastError: 'HTTP 503 not_configured',
          jobs: 1,
          since: new Date('2026-11-21T00:00:00Z'),
        },
      ],
    });
    expect(await service.report()).toEqual({
      pending: 1,
      unready: 0,
      blocked: 0,
      overdue: 0,
      jobless: 0,
    });
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('site=sky answers 404: it does not serve the route yet')
    );
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringMatching(/site=migallery answers 503 not_configured: .*trust .*unset: 1 job/)
    );

    // The overdue query leaves an unready job out: it is waiting, not failing.
    const overdue = queries.find(([sql]) => sql.includes('"createdAt" < now()'));
    expect(overdue?.[0]).toContain('"unreadySince" IS NULL');
    expect(log.error).not.toHaveBeenCalled();
  });

  it("the daily report names a blocked job at error WITH its site's code (Le Cercle's closed target)", async () => {
    const { service } = make(
      [],
      [
        {
          id: 'job-9',
          mergeId: 'merge-9',
          site: 'le-cercle',
          kind: 'transfer',
          attempts: 0,
          lastError: 'HTTP 409 ALUMNI_MERGE_TARGET_CLOSED',
          createdAt: new Date('2026-11-26T00:00:00Z'),
          blockedAt: new Date('2026-11-26T00:01:00Z'),
        },
      ]
    );
    await service.report();
    expect(log.error).toHaveBeenCalledWith(
      expect.stringMatching(
        /BLOCKED merge=merge-9 site=le-cercle kind=transfer .*lastError=HTTP 409 ALUMNI_MERGE_TARGET_CLOSED/
      )
    );
  });

  describe('a closed merge with no job toward the sites (the page warning, the report line)', () => {
    const closedRow = (id: string) => ({
      id,
      duplicateUsername: `dup-${id}`,
      targetUuid: `target-${id}`,
      targetUserId: `user-${id}`,
      mode: 'auto',
      reason: null,
      completedAt: new Date('2026-11-26T18:30:57Z'),
      completedBy: null,
    });
    const doneJob = (mergeId: string) => ({
      mergeId,
      site: 'sky',
      attempts: 1,
      lastError: null,
      blockedAt: null,
      unreadySince: null,
      outcome: 'absent',
      completedAt: new Date(),
    });

    it('the report accuses exactly the merges the page warns about', async () => {
      const { service } = make([], [], {
        closed: ['aaaaaaaa-1', 'bbbbbbbb-2', 'cccccccc-3'].map(closedRow),
        jobs: [doneJob('aaaaaaaa-1')],
      });
      // The page: its display bound, then the warning on each merge `isJobless` names.
      const warned = (await service.closedMerges(20)).filter(isJobless).map((m) => m.id);
      expect(warned).toEqual(['bbbbbbbb-2', 'cccccccc-3']);
      expect((await service.closedMerges(20))[0]).toEqual(
        expect.objectContaining({ targetUserId: expect.stringMatching(/^user-/) })
      );

      expect(await service.report()).toEqual(expect.objectContaining({ jobless: 2 }));
      const accused = log.error.mock.calls
        .map(([line]) => /NO JOBS merge=(\w+)/.exec(String(line))?.[1])
        .filter(Boolean);
      expect(accused).toEqual(warned.map((id) => id.slice(0, 8)));
      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('jobless=2'));
    });

    it('a merge with any job, done or not, is not jobless', () => {
      expect(isJobless({ sites: [] })).toBe(true);
      for (const state of ['pending', 'unready', 'blocked', 'done'] as const) {
        expect(
          isJobless({
            sites: [{ site: 'sky', state, outcome: null, attempts: 0, lastError: null }],
          })
        ).toBe(false);
      }
    });

    it('with every closed merge holding its jobs, the summary stays at log: jobless=0 is no error', async () => {
      const { service } = make([], [], {
        closed: [closedRow('aaaaaaaa-1')],
        jobs: [doneJob('aaaaaaaa-1')],
      });
      expect(await service.report()).toEqual(expect.objectContaining({ jobless: 0 }));
      expect(log.log).toHaveBeenCalledWith(expect.stringContaining('jobless=0'));
      expect(log.error).not.toHaveBeenCalled();
    });
  });

  it('the daily report names a job pending over 24 h, by merge and site, at error', async () => {
    const { service } = make(
      [],
      [
        {
          mergeId: 'merge-1',
          site: 'sky',
          attempts: 7,
          lastError: 'HTTP 503',
          createdAt: new Date('2026-11-20T00:00:00Z'),
          blockedAt: null,
        },
      ]
    );
    expect(await service.report()).toEqual({
      pending: 1,
      unready: 0,
      blocked: 0,
      overdue: 1,
      jobless: 0,
    });
    expect(log.error).toHaveBeenCalledWith(
      expect.stringContaining('OVERDUE merge=merge-1 site=sky')
    );
  });
});
