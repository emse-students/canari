import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { AccountErasureService } from './account-erasure.service';
import {
  CORE_ERASURE_STATEMENTS,
  ERASURE_TARGETS,
  classifyFailure,
  describeFailure,
  subjectDigest,
} from './erasure-policy';

jest.mock('axios');

/**
 * THE ACCOUNT ERASURE IS A QUEUE, NOT A CALL. What used to be three `.catch(warn)` calls followed by
 * an unconditional row delete is now one transaction that deactivates the account and RECORDS the
 * erasure, then a worker that drives each record to completion. These pin the request and the
 * worker's decisions against a scripted database; `account-erasure.integration.spec.ts` runs the
 * same SQL against a real PostgreSQL.
 */
describe('AccountErasureService', () => {
  const axios = jest.requireMock('axios') as { delete: jest.Mock };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    axios.delete = jest.fn();
  });
  afterEach(() => jest.restoreAllMocks());

  /** `state` scripts what a read of the job table answers: pending jobs, and how many are blocked. */
  function make(claims: unknown[][] = [], state = { pending: 0, blocked: 0 }) {
    const queries: Array<[string, unknown[] | undefined]> = [];
    const txQueries: Array<[string, unknown[] | undefined]> = [];
    const answer = (sql: string): unknown =>
      sql.includes('FROM account_erasure_jobs WHERE "subjectId" IN')
        ? []
        : sql.includes('AS pending,') && sql.includes('AS blocked') && !sql.includes('completed24h')
          ? [state]
          : [[], 1];
    const manager = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        txQueries.push([sql, params]);
        return answer(sql);
      }),
    };
    let claim = 0;
    const dataSource = {
      manager,
      transaction: jest.fn(async (cb: (m: typeof manager) => unknown) => cb(manager)),
      query: jest.fn(async (sql: string, params?: unknown[]): Promise<unknown> => {
        queries.push([sql, params]);
        if (sql.includes('RETURNING id')) return [claims[claim++] ?? [], 0];
        return answer(sql);
      }),
    };
    const service = new AccountErasureService(dataSource as unknown as DataSource);
    return { service, dataSource, manager, queries, txQueries };
  }

  it('deactivates the account in ONE transaction, under the subject lock: core data, one job per part, the user row', async () => {
    const { service, dataSource, txQueries } = make();
    await service.requestErasure('subject-1');

    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    const sqls = txQueries.map(([sql]) => sql);
    expect(sqls[0]).toContain('pg_advisory_xact_lock');
    for (const s of CORE_ERASURE_STATEMENTS) expect(sqls).toContain(s.sql);
    const jobs = txQueries.filter(([sql]) => sql.includes('INSERT INTO account_erasure_jobs'));
    expect(jobs.map(([, p]) => p?.[1])).toEqual(ERASURE_TARGETS.map((t) => t.service));
    // core's own part is a job too: a token valid for another hour can still write in core.
    expect(jobs.map(([, p]) => p?.[1])).toContain('core');
    // The user row goes inside the same transaction: nothing nominative stays in `users`.
    expect(sqls).toContain('DELETE FROM users WHERE id = $1');
  });

  it('binds exactly the parameters each core statement names', async () => {
    const { service, txQueries } = make();
    await service.requestErasure('subject-1');
    for (const s of CORE_ERASURE_STATEMENTS) {
      const call = txQueries.find(([sql]) => sql === s.sql)!;
      expect(call[1]).toHaveLength(s.replacement === undefined ? 1 : 2);
    }
  });

  it('reads none, pending, or blocked (a permanent failure) from the pending jobs', async () => {
    expect(await make([], { pending: 0, blocked: 0 }).service.erasureState('s')).toBe('none');
    expect(await make([], { pending: 4, blocked: 0 }).service.erasureState('s')).toBe('pending');
    expect(await make([], { pending: 4, blocked: 1 }).service.erasureState('s')).toBe('blocked');
  });

  it('a sign-in that raced a deletion is seen under the lock, and what it wrote is erased again', async () => {
    const { service, txQueries } = make([], { pending: 4, blocked: 0 });

    expect(await service.confirmAfterSignIn('subject-1')).toBe('pending');

    const sqls = txQueries.map(([sql]) => sql);
    expect(sqls[0]).toContain('pg_advisory_xact_lock');
    expect(sqls).toContain('DELETE FROM auth_sessions WHERE "userId" = $1');
    expect(sqls).toContain('DELETE FROM users WHERE id = $1');
  });

  it('a sign-in with no erasure pending writes nothing', async () => {
    const { service, txQueries } = make();
    expect(await service.confirmAfterSignIn('subject-1')).toBe('none');
    expect(txQueries.some(([sql]) => sql.startsWith('DELETE'))).toBe(false);
  });

  const job = (over: Record<string, unknown> = {}) => ({
    id: 'job-1',
    subjectId: 'subject-1',
    service: 'social',
    attempts: 0,
    lastAttemptAt: new Date('2026-10-16T13:00:00Z'),
    credentialsExpireAt: new Date('2026-10-16T12:00:00Z'),
    ...over,
  });

  it('completes a job whose call started after the tokens expired, and journals only a digest', async () => {
    const { service, queries } = make([[job()]]);
    axios.delete.mockResolvedValue({ data: { ok: true } });

    await service.drain();

    expect(axios.delete).toHaveBeenCalledWith(
      expect.stringContaining('/api/internal/users/subject-1'),
      expect.objectContaining({ headers: { 'x-internal-secret': expect.any(String) } })
    );
    const done = queries.find(([sql]) => sql.includes('"completedAt" = now()'))!;
    expect(done[0]).toContain('AND "completedAt" IS NULL');
    expect(done[1]![1]).toMatch(/^sha256:/);
  });

  describe("an Alumni duplicate's successor (D52: its owed Le Cercle top-ups follow the target)", () => {
    /** `make()`, with the merge row's share-locked read answering `merge` (undefined: no row). */
    function withMerge(merge: { targetUuid: string } | undefined) {
      const made = make();
      const base = made.manager.query.getMockImplementation()!;
      made.manager.query.mockImplementation(async (sql: string, params?: unknown[]) => {
        if (sql.includes('FROM alumni_merges WHERE id = $1 FOR SHARE')) {
          made.txQueries.push([sql, params]);
          return merge ? [merge] : [];
        }
        return base(sql, params);
      });
      return made;
    }
    const jobsOf = (txQueries: Array<[string, unknown[] | undefined]>) =>
      txQueries
        .filter(([sql]) => sql.includes('INSERT INTO account_erasure_jobs'))
        .map(([, p]) => [p?.[1], p?.[3]]);

    it('writes it on the SOCIAL job only, read under a share lock on the merge row', async () => {
      const { service, txQueries } = withMerge({ targetUuid: 'target-uuid' });
      await service.requestErasure('dup', { userId: 'sub-target', mergeId: 'merge-1' });
      expect(jobsOf(txQueries)).toEqual(
        ERASURE_TARGETS.map((t) => [t.service, t.service === 'social' ? 'sub-target' : null])
      );
      const insert = txQueries.find(([sql]) => sql.includes('INSERT INTO account_erasure_jobs'))!;
      // A pending job keeps a successor it already holds; an empty slot takes the new one.
      expect(insert[0]).toContain(
        'COALESCE(account_erasure_jobs."successorId", EXCLUDED."successorId")'
      );
    });

    it.each([
      ['blanked', { targetUuid: '[deleted]' }],
      ['deleted with its closed merge', undefined],
    ])('writes none when the target was erased meanwhile (its merge row %s)', async (_w, merge) => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { service, txQueries } = withMerge(merge);
      await service.requestErasure('dup', { userId: 'sub-target', mergeId: 'merge-1' });
      expect(jobsOf(txQueries).every(([, successor]) => successor === null)).toBe(true);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('target was erased meanwhile'));
    });

    it('an ordinary erasure reads no merge and writes no successor', async () => {
      const { service, txQueries } = make();
      await service.requestErasure('subject-1');
      expect(txQueries.some(([sql]) => sql.includes('FOR SHARE'))).toBe(false);
      expect(jobsOf(txQueries).every(([, successor]) => successor === null)).toBe(true);
    });

    it('carries it to social as a query parameter, and only when the job holds one', async () => {
      const { service } = make([[job({ successorId: 'sub-target' })], [job({ id: 'job-2' })]]);
      axios.delete.mockImplementation(async (url: string) => ({
        data: { ok: true, successor: url.includes('?successor=') ? 'sub-target' : null },
      }));
      await service.drain();
      expect(axios.delete.mock.calls.map(([url]) => String(url).split('/api/')[1])).toEqual([
        'internal/users/subject-1?successor=sub-target',
        'internal/users/subject-1',
      ]);
    });

    it("sends no query parameter social's ERASURE_KNOWN_PARAMS does not list", async () => {
      // The contract with social-service, which REFUSES an unknown parameter (a newer core against
      // an older social must fail loudly, never anonymise what a parameter promised to move). A new
      // parameter here needs the same name in `ERASURE_KNOWN_PARAMS` (apps/social-service).
      const { service } = make([[job({ successorId: 'sub-target' })]]);
      axios.delete.mockImplementation(async () => ({
        data: { ok: true, successor: 'sub-target' },
      }));
      await service.drain();
      const sent = new URL(String(axios.delete.mock.calls[0][0]));
      expect([...sent.searchParams.keys()]).toEqual(['successor']);
    });

    it('FAILS the job, permanent and at error, when social does not echo the successor it was sent', async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { service, queries } = make([[job({ successorId: 'sub-target' })]]);
      // A social that predates the parameter, or reads it under another name: a 200 all the same.
      axios.delete.mockResolvedValue({ data: { ok: true } });
      await service.drain();
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('the successor sent was not applied')
      );
      const failed = queries.find(([sql]) => sql.includes('"lastFailureKind"'));
      expect(failed?.[1]).toEqual(expect.arrayContaining(['SUCCESSOR_NOT_APPLIED', 'permanent']));
      expect(queries.some(([sql]) => sql.includes('"completedAt" = now()'))).toBe(false);
    });

    describe("a social call that names a successor reads the target's erasure job around it", () => {
      /**
       * Scripts what `successorErased` reads, one answer per read: true when the target's erasure
       * job exists. Everything else the queue asks answers as the default fake does.
       */
      function withReads(...reads: boolean[]) {
        const made = make([[job({ successorId: 'sub-target' })]]);
        const inner = made.dataSource.query.getMockImplementation()!;
        let n = 0;
        made.dataSource.query.mockImplementation(async (sql: string, params?: unknown[]) => {
          if (sql.includes('FROM account_erasure_jobs WHERE "subjectId" IN')) {
            made.queries.push([sql, params]);
            return reads[n++] ? [{ '?column?': 1 }] : [];
          }
          return inner(sql, params);
        });
        return made;
      }
      const echo = (erased: boolean) => ({
        data: { ok: true, successor: 'sub-target', successorErased: erased },
      });
      const sentUrls = () => axios.delete.mock.calls.map(([u]) => new URL(String(u)));

      it('a target with NO erasure job is live whether or not it has a users row: one call, no flag', async () => {
        // The read is of the erasure job, never of `users`: a merge target that never signed in to
        // Canari has no users row and is not erased.
        const { service, queries } = withReads(false, false);
        axios.delete.mockResolvedValue(echo(false));
        await service.drain();
        expect(axios.delete).toHaveBeenCalledTimes(1);
        expect([...sentUrls()[0].searchParams.keys()]).toEqual(['successor']);
        expect(queries.some(([sql]) => /FROM users/.test(sql))).toBe(false);
      });

      it('a target already erased when the call starts: the call says so, once', async () => {
        const { service } = withReads(true);
        axios.delete.mockResolvedValue(echo(true));
        await service.drain();
        expect(axios.delete).toHaveBeenCalledTimes(1);
        expect(sentUrls()[0].searchParams.get('successorErased')).toBe('1');
      });

      it('a target erased WHILE the call was in flight: called again, closing', async () => {
        const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
        const { service } = withReads(false, true);
        axios.delete.mockResolvedValueOnce(echo(false)).mockResolvedValueOnce(echo(true));
        await service.drain();
        const urls = sentUrls();
        expect(urls).toHaveLength(2);
        expect(urls[0].searchParams.has('successorErased')).toBe(false);
        expect(urls[1].searchParams.get('successorErased')).toBe('1');
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('was erased while the call'));
      });

      it('FAILS the job when social closes nothing it was told to close (an older build)', async () => {
        const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
        const { service, queries } = withReads(true);
        axios.delete.mockResolvedValue({ data: { ok: true, successor: 'sub-target' } });
        await service.drain();
        expect(error).toHaveBeenCalledWith(
          expect.stringContaining('the erased successor was not closed')
        );
        expect(queries.some(([sql]) => sql.includes('"completedAt" = now()'))).toBe(false);
      });

      it('a failed closing call writes the successor back on the job: the retry still knows whom to close', async () => {
        jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
        const { service, queries } = withReads(false, true);
        axios.delete.mockResolvedValueOnce(echo(false)).mockRejectedValueOnce(new Error('down'));
        await service.drain();
        const kept = queries.find(([sql]) => sql.includes('SET "successorId" = $2'));
        expect(kept?.[1]).toEqual(['job-1', 'sub-target']);
        expect(kept?.[0]).toContain('"successorId" IS NULL');
      });

      it('a live target whose call fails keeps nothing to write back', async () => {
        const { service, queries } = withReads(false);
        axios.delete.mockRejectedValueOnce(new Error('down'));
        await service.drain();
        expect(queries.some(([sql]) => sql.includes('SET "successorId" = $2'))).toBe(false);
      });
    });

    it('classifies social refusing an unknown parameter (a deploy in progress) as transient, by its CODE', () => {
      const refusal = (code: string) => ({ response: { status: 400, data: { code } } });
      expect(classifyFailure(refusal('ERASURE_PARAM_UNKNOWN'))).toBe('transient');
      expect(classifyFailure(refusal('SUCCESSOR_INVALID'))).toBe('permanent');
    });

    it("the successor's own erasure clears it from every pending job naming it", () => {
      const clear = CORE_ERASURE_STATEMENTS.find((st) => st.label === 'account_erasure_successor')!;
      expect(clear.sql).toMatch(/SET "successorId" = NULL\s+WHERE "completedAt" IS NULL/);
      // On the Canari id AND on the subject its merges captured (they differ only if D54 broke).
      expect(clear.sql).toContain('"successorId" = $1 OR "successorId" IN (SELECT "targetSubject"');
      const labels = CORE_ERASURE_STATEMENTS.map((st) => st.label);
      // Under the merge-row lock the duplicate's erasure reads its successor under.
      expect(labels.indexOf('alumni_merges_lock')).toBeLessThan(
        labels.indexOf('account_erasure_successor')
      );
    });
  });

  it("runs core's own part in-process, again at its final pass, without calling out", async () => {
    const { service, queries, txQueries } = make([[job({ service: 'core' })]]);

    await service.drain();

    expect(axios.delete).not.toHaveBeenCalled();
    const sqls = txQueries.map(([sql]) => sql);
    for (const s of CORE_ERASURE_STATEMENTS) expect(sqls).toContain(s.sql);
    expect(queries.some(([sql]) => sql.includes('"completedAt" = now()'))).toBe(true);
  });

  it('schedules ONE final pass when the first success came while a token could still act', async () => {
    const expiry = new Date('2026-10-16T14:00:00Z');
    const { service, queries } = make([[job({ credentialsExpireAt: expiry })]]);
    axios.delete.mockResolvedValue({ data: { ok: true } });

    await service.drain();

    expect(queries.some(([sql]) => sql.includes('"completedAt" = now()'))).toBe(false);
    const next = queries.find(([sql]) => sql.includes('"nextAttemptAt" = $2'))!;
    expect(next[0]).toContain('AND "completedAt" IS NULL');
    expect(next[1]).toEqual(['job-1', expiry]);
  });

  it('records a transient failure with its backoff, at warn, and keeps the job pending', async () => {
    const { service, queries } = make([[job({ attempts: 2 })]]);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    axios.delete.mockRejectedValue({ response: { status: 503 } });

    await service.drain();

    const failed = queries.find(([sql]) => sql.includes('SET attempts = $2'))!;
    expect(failed[0]).toContain('AND "completedAt" IS NULL');
    expect(failed[1]).toEqual(['job-1', 3, 'HTTP 503', 'transient', 120, 1]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('kind=transient'));
    expect(queries.some(([sql]) => sql.includes('"completedAt" = now()'))).toBe(false);
  });

  it('accuses a permanent failure at once, with the code the service gave', async () => {
    const { service, queries } = make([[job()]]);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    axios.delete.mockRejectedValue({
      response: { status: 409, data: { code: 'ERASURE_WORKSPACE_REPAIR_FAILED' } },
    });

    await service.drain();

    const failed = queries.find(([sql]) => sql.includes('SET attempts = $2'))!;
    expect(failed[1]).toEqual([
      'job-1',
      1,
      'HTTP 409 ERASURE_WORKSPACE_REPAIR_FAILED',
      'permanent',
      30,
      1,
    ]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('a human must look'));
  });

  it('records a job naming an unknown service as a permanent failure, not a silent re-claim', async () => {
    const { service, queries } = make([[job({ service: 'gone-service' })]]);

    await service.drain();

    expect(axios.delete).not.toHaveBeenCalled();
    const failed = queries.find(([sql]) => sql.includes('SET attempts = $2'))!;
    expect(failed[1]).toEqual(['job-1', 1, 'UNKNOWN_SERVICE', 'permanent', 30, 1]);
  });

  it('classes the SAME core-pass error five CONSECUTIVE times as permanent, never a cumulative count', async () => {
    const failure = describeFailure(new Error('syntax error'));
    const failWith = async (over: Record<string, unknown>, error = new Error('syntax error')) => {
      const run = make([[job({ service: 'core', ...over })]]);
      run.dataSource.transaction.mockRejectedValueOnce(error);
      await run.service.drain();
      const params = run.queries.find(([sql]) => sql.includes('SET attempts = $2'))![1]!;
      return { kind: params[3], run: params[5] };
    };

    expect(await failWith({ attempts: 0, lastError: null, sameFailureRun: 0 })).toEqual({
      kind: 'transient',
      run: 1,
    });
    // Nine attempts, but only the previous one matches: the run is 2, not 9.
    expect(await failWith({ attempts: 9, lastError: failure, sameFailureRun: 1 })).toEqual({
      kind: 'transient',
      run: 2,
    });
    // A DIFFERENT error restarts the run, however long it was.
    expect(
      await failWith({ attempts: 9, lastError: failure, sameFailureRun: 4 }, new Error('other'))
    ).toEqual({ kind: 'transient', run: 1 });
    expect(await failWith({ attempts: 4, lastError: failure, sameFailureRun: 4 })).toEqual({
      kind: 'permanent',
      run: 5,
    });
  });

  it('still reports overdue and blocked jobs when the journal purge fails', async () => {
    const { service, dataSource } = make();
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    dataSource.query
      .mockRejectedValueOnce(new Error('purge failed'))
      .mockResolvedValueOnce([{ pending: 1, blocked: 1, completed24h: 0, closed24h: 0 }])
      .mockResolvedValueOnce([]);
    expect(await service.report()).toMatchObject({ pending: 1, blocked: 1 });
    expect(error).toHaveBeenCalledWith(expect.stringContaining('journal purge failed'));
  });

  it('accuses every job pending for more than a day, and every blocked one, at error level', async () => {
    const { service, dataSource } = make();
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    dataSource.query
      .mockResolvedValueOnce([[], 0]) // the journal purge
      .mockResolvedValueOnce([{ pending: 2, blocked: 1, completed24h: 5, closed24h: 0 }])
      .mockResolvedValueOnce([
        {
          service: 'media',
          subjectId: 'subject-9',
          requestedAt: new Date('2026-10-14T00:00:00Z'),
          attempts: 17,
          lastError: 'HTTP 503',
          lastFailureKind: 'transient',
        },
      ]);

    expect(await service.report()).toEqual({
      pending: 2,
      blocked: 1,
      overdue: 1,
      completed24h: 5,
    });
    expect(error).toHaveBeenCalledWith(expect.stringContaining('OVERDUE service=media'));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('lastError=HTTP 503'));
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('daily report: pending=2 blocked=1 overdue=1')
    );
  });

  describe('the replay a backup restore owes', () => {
    const requestedAt = '2026-10-16T12:00:00.000Z';

    /** `older` lists the restored rows created BEFORE their erasure was requested. */
    function makeReplay(users: string[], older: string[]) {
      const query = jest.fn(async (sql: string, params?: unknown[]): Promise<unknown> => {
        if (sql.startsWith('SELECT id FROM users')) return users.map((id) => ({ id }));
        if (sql.includes('"createdAt" <')) {
          if (params?.[1] !== requestedAt) throw new Error(`cutoff ${String(params?.[1])}`);
          return older.includes(params?.[0] as string) ? [{ '?column?': 1 }] : [];
        }
        throw new Error(`unexpected query ${sql}`);
      });
      const service = new AccountErasureService({ query } as unknown as DataSource);
      const request = jest.spyOn(service, 'requestErasure').mockResolvedValue(undefined);
      return { service, request };
    }

    it('erases again a restored account the journal erased or owes, but never a newer account under the same id', async () => {
      const { service, request } = makeReplay(
        ['erased-before', 'came-back', 'never-erased', 'owed-at-restore'],
        ['erased-before', 'owed-at-restore']
      );
      const result = await service.replayAfterRestore({
        completed: [
          { digest: subjectDigest('erased-before'), requestedAt },
          { digest: subjectDigest('came-back'), requestedAt },
        ],
        pending: [{ subjectId: 'owed-at-restore', requestedAt }],
      });

      expect(request.mock.calls.map(([s]) => s)).toEqual(['erased-before', 'owed-at-restore']);
      expect(result).toEqual({ candidates: 3, replayed: 2, keptNewer: 1 });
    });

    it('re-erases a merged duplicate WITH the successor the journal recorded (D52), a merge-less one', async () => {
      const { service, request } = makeReplay(['dup', 'plain'], ['dup', 'plain']);
      await service.replayAfterRestore({
        completed: [{ digest: subjectDigest('dup'), requestedAt }],
        pending: [{ subjectId: 'plain', requestedAt }],
        successors: [{ digest: subjectDigest('dup'), successorId: 'target' }],
      });
      expect(request.mock.calls).toEqual([
        ['dup', { userId: 'target', mergeId: null }],
        ['plain', undefined],
      ]);
    });

    it('stops at the first failed request, so the restore cannot report itself complete', async () => {
      const { service, request } = makeReplay(['a', 'b'], ['a', 'b']);
      request.mockRejectedValueOnce(new Error('database down'));
      await expect(
        service.replayAfterRestore({
          completed: [],
          pending: [
            { subjectId: 'a', requestedAt },
            { subjectId: 'b', requestedAt },
          ],
        })
      ).rejects.toThrow('database down');
      expect(request).toHaveBeenCalledTimes(1);
    });

    it('exports every completed digest and every pending subject, each with its LATEST request', async () => {
      const query = jest.fn(async (sql: string): Promise<unknown> => {
        if (sql.includes('"successorId" IS NOT NULL')) {
          return [
            { subjectId: subjectDigest('x'), done: true, successorId: 'target-a' },
            { subjectId: 'owed', done: false, successorId: 'target-b' },
          ];
        }
        return sql.includes('"completedAt" IS NOT NULL')
          ? [{ digest: subjectDigest('x'), requestedAt: new Date(requestedAt) }]
          : [{ subjectId: 'owed', requestedAt: new Date(requestedAt) }];
      });
      const service = new AccountErasureService({ query } as unknown as DataSource);
      await expect(service.exportJournal()).resolves.toEqual({
        completed: [{ digest: subjectDigest('x'), requestedAt }],
        pending: [{ subjectId: 'owed', requestedAt }],
        // A completed job is known by its digest already; a pending one is hashed to match it.
        successors: [
          { digest: subjectDigest('x'), successorId: 'target-a' },
          { digest: subjectDigest('owed'), successorId: 'target-b' },
        ],
      });
      for (const [sql] of query.mock.calls.filter(([q]) => !String(q).includes('successorId'))) {
        expect(sql).toContain('max("requestedAt")');
        expect(sql).toContain('GROUP BY "subjectId"');
      }
    });
  });
});
