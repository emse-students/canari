import { Logger } from '@nestjs/common';
import axios from 'axios';
import type { DataSource } from 'typeorm';
import { ALUMNI_FOUND_BATCH, AlumniDuplicateQueue } from './alumni-duplicate-queue.service';

jest.mock('axios');

const DUP = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

/**
 * The flags table as an array and the queries the service runs, answered by their shape: the
 * INSERT (new uuid -> one row, known -> none), the reopen and the resolve (counts over the rows).
 * The SQL itself - what "pending" means once a merge stands - is proved against PostgreSQL in
 * social-service's `bell-target-rows.integration.spec`.
 */
function make(
  initial: {
    uuid: string;
    resolved?: boolean;
    dismissed?: boolean;
    announced?: boolean;
    flaggedAt?: Date;
  }[] = []
) {
  const flags = initial.map((f) => ({
    uuid: f.uuid,
    resolved: f.resolved ?? false,
    dismissed: f.dismissed ?? false,
    announced: f.announced ?? true,
    flaggedAt: f.flaggedAt ?? new Date(0),
  }));
  const query = jest.fn(async (sql: string, params: unknown[]) => {
    if (sql.startsWith('SELECT now()')) return [{ t: new Date('2026-11-27T10:00:00Z') }];
    if (sql.includes('ON CONFLICT ("duplicateUuid") DO UPDATE')) {
      const flag = flags.find((f) => f.uuid === params[0]);
      if (flag) Object.assign(flag, { dismissed: true, resolved: true });
      else
        flags.push({
          uuid: params[0] as string,
          resolved: true,
          dismissed: true,
          announced: false,
          flaggedAt: new Date(),
        });
      return [];
    }
    if (sql.startsWith('INSERT INTO alumni_duplicate_flags')) {
      if (flags.some((f) => f.uuid === params[0])) return [];
      flags.push({
        uuid: params[0] as string,
        resolved: false,
        dismissed: false,
        announced: false,
        flaggedAt: new Date(),
      });
      return [{ duplicateUuid: params[0] }];
    }
    if (sql.includes('SET "resolvedAt" = NULL')) {
      const flag = flags.find((f) => f.uuid === params[0] && f.resolved && !f.dismissed);
      if (flag) flag.resolved = false;
      return [{ n: flag ? 1 : 0 }];
    }
    if (sql.includes('SET "resolvedAt" = now()')) {
      const listed = params[0] as string[];
      const began = params[1] as Date;
      const gone = flags.filter(
        (f) => !f.resolved && f.flaggedAt < began && !listed.includes(f.uuid)
      );
      gone.forEach((f) => (f.resolved = true));
      return [{ n: gone.length }];
    }
    if (sql.startsWith('SELECT f."duplicateUuid"')) {
      const owed = flags.filter((f) => !f.announced && !f.resolved).map((f) => ({ uuid: f.uuid }));
      const limit = params?.[0] as number | null | undefined;
      return limit ? owed.slice(0, limit) : owed;
    }
    if (sql.includes('SET "announcedAt" = now()')) {
      for (const f of flags) if ((params[0] as string[]).includes(f.uuid)) f.announced = true;
      return [];
    }
    if (sql.includes('"dismissedAt" IS NOT NULL')) {
      return flags
        .filter((f) => f.dismissed && (params[0] as string[]).includes(f.uuid))
        .map((f) => ({ uuid: f.uuid }));
    }
    throw new Error(`unexpected query: ${sql}`);
  });
  const queue = new AlumniDuplicateQueue({ query } as unknown as DataSource);
  return { queue, flags, query };
}

const posted = () => (axios.post as jest.Mock).mock.calls.map((c) => c[0] as string);
const foundCalls = () =>
  (axios.post as jest.Mock).mock.calls
    .filter((c) => String(c[0]).includes('alumni-duplicates-found'))
    .map((c) => c[1] as { duplicateUuids: string[] });
const found = () => foundCalls().map((b) => b.duplicateUuids);
const NOW = () => new Date(Date.now() + 1000);

describe('AlumniDuplicateQueue', () => {
  let error: jest.SpyInstance;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    (axios.post as jest.Mock).mockReset().mockResolvedValue({ data: {} });
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('tells the admins of a duplicate ONCE, at the first finding, naming only its uuid, and records it', async () => {
    const { queue, flags } = make();
    await queue.flag(DUP);
    expect(found()).toEqual([[DUP]]);
    expect(flags[0].announced).toBe(true);
  });

  it('a duplicate the push flagged is told ONCE and the reading that follows stays silent: no notice, no accusation', async () => {
    const { queue } = make();
    expect(await queue.flag(DUP)).toBe('created'); // MiConnect's account-created push
    expect(await queue.flag(DUP)).toBe('known'); // a replay of that push
    await queue.reconcile([DUP], NOW()); // the page, opened later
    expect(found()).toEqual([[DUP]]);
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('found by the page reading'));
  });

  it('a duplicate only the page reading flags (the push never landed) is FLAGGED and ACCUSED at warning, but NEVER told by the reading; a later event announces it exactly once', async () => {
    const { queue, flags } = make();
    await queue.reconcile([DUP], NOW());
    expect(flags).toHaveLength(1);
    expect(flags[0].announced).toBe(false);
    expect(found()).toEqual([]); // a page read sends no push
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('found by the page reading, not flagged at creation')
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(DUP.slice(0, 8)));
    expect(posted()).toEqual([expect.stringContaining('alumni-duplicates-changed')]); // the badge recounts
    await queue.reconcile([DUP], NOW());
    expect(found()).toEqual([]); // however often it is read
    // The event for that account arrives late: it announces, once.
    expect(await queue.flag(DUP)).toBe('known');
    expect(found()).toEqual([[DUP]]);
    expect(flags[0].announced).toBe(true);
    expect(await queue.flag(DUP)).toBe('known');
    await queue.reconcile([DUP], NOW());
    expect(found()).toEqual([[DUP]]);
  });

  it('a dismissal joined to the caller transaction writes on IT and leaves the badges to the caller', async () => {
    const { queue } = make();
    const tx = { query: jest.fn(async () => []) };
    await queue.dismiss(DUP, tx as never);
    expect(tx.query).toHaveBeenCalledTimes(1);
    expect(posted()).toEqual([]);
  });

  it('reads the database clock for a reading start', async () => {
    expect((await make().queue.databaseNow()).toISOString()).toBe('2026-11-27T10:00:00.000Z');
  });

  it('never tells them again of a duplicate it already holds, however often the page is read', async () => {
    const { queue } = make([{ uuid: DUP }]);
    await queue.flag(DUP);
    await queue.reconcile([DUP], NOW());
    await queue.reconcile([DUP], NOW());
    expect(posted()).toEqual([]);
  });

  it('a resolved duplicate that matches again waits again: the badges recount, NO new notice', async () => {
    const { queue, flags } = make([{ uuid: DUP, resolved: true }]);
    await queue.flag(DUP);
    expect(flags[0].resolved).toBe(false);
    expect(posted()).toEqual([expect.stringContaining('alumni-duplicates-changed')]);
  });

  it('resolves the flags the page no longer lists, and tells the badges once', async () => {
    const { queue, flags } = make([{ uuid: DUP }, { uuid: OTHER }]);
    await queue.reconcile([OTHER], NOW());
    expect(flags.find((f) => f.uuid === DUP)?.resolved).toBe(true);
    expect(flags.find((f) => f.uuid === OTHER)?.resolved).toBe(false);
    expect(posted()).toEqual([expect.stringContaining('alumni-duplicates-changed')]);
  });

  it('a reading resolves only the flags older than itself: one a sign-in made while it ran stays', async () => {
    const began = new Date();
    const { queue, flags } = make([
      { uuid: DUP, flaggedAt: new Date(began.getTime() - 5000) },
      { uuid: OTHER, flaggedAt: new Date(began.getTime() + 5000) },
    ]);
    await queue.reconcile([], began);
    expect(flags.find((f) => f.uuid === DUP)?.resolved).toBe(true);
    expect(flags.find((f) => f.uuid === OTHER)?.resolved).toBe(false);
  });

  it('a reading that flags several duplicates tells nobody; the next event sends ONE announcement for all of them (one bell row, social decides), never one each', async () => {
    const third = '33333333-3333-4333-8333-333333333333';
    const { queue, flags } = make();
    await queue.reconcile([DUP, OTHER], NOW());
    expect(flags).toHaveLength(2);
    expect(found()).toEqual([]);
    await queue.flag(third);
    expect(found()).toEqual([[DUP, OTHER, third]]);
  });

  it('a sign-in flag keeps its own announcement, one per duplicate', async () => {
    const { queue } = make();
    await queue.flag(DUP);
    await queue.flag(OTHER);
    expect(found()).toEqual([[DUP], [OTHER]]);
  });

  it("a sign-in's flag also flushes the notices an earlier refused call left owed - one batch at most - so a retry waits for no admin to open the page", async () => {
    const { queue, flags } = make([{ uuid: DUP, announced: false }]);
    await queue.flag(OTHER);
    expect(found()).toEqual([[DUP, OTHER]]);
    expect(flags.every((f) => f.announced)).toBe(true);
    // A sign-in whose flag is already known flushes as well.
    const owed = make([{ uuid: DUP, announced: false }]);
    (axios.post as jest.Mock).mockClear();
    expect(await owed.queue.flag(DUP)).toBe('known');
    expect(found()).toEqual([[DUP]]);
  });

  it("a sign-in's flush is BOUNDED to one batch: the rest of a large backlog waits for the next event", async () => {
    const backlog = Array.from({ length: ALUMNI_FOUND_BATCH + 50 }, (_, i) => ({
      uuid: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      announced: false,
    }));
    const { queue, flags } = make(backlog);
    await queue.flag(OTHER);
    expect(found().map((b) => b.length)).toEqual([ALUMNI_FOUND_BATCH]);
    expect(flags.filter((f) => !f.announced).length).toBe(51);
  });

  it('keeps the flag a merge stands for out of the resolution, whatever the page lists', async () => {
    const { queue, query } = make([{ uuid: DUP }]);
    await queue.reconcile([], NOW());
    const resolve = query.mock.calls.map((c) => String(c[0])).find((s) => s.includes('now()'));
    expect(resolve).toContain('alumni_merges');
    expect(resolve).toContain('"cancelledAt" IS NULL');
    expect(resolve).toContain('"flaggedAt" < $2');
  });

  it('says a notice social did not confirm at error, answers FAILED (so the push is retried), keeps the flag counted, and a reading never tells it', async () => {
    (axios.post as jest.Mock).mockRejectedValueOnce(new Error('social down'));
    const { queue, flags } = make();
    await expect(queue.flag(DUP)).resolves.toBe('failed');
    expect(flags).toHaveLength(1);
    expect(flags[0].announced).toBe(false);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('NOT confirmed'));
    await queue.reconcile([DUP], NOW());
    expect(found()).toEqual([[DUP]]); // the failed attempt only; the reading sent nothing
    expect(await queue.flag(DUP)).toBe('known'); // the retried push tells it
    expect(found()).toEqual([[DUP], [DUP]]);
    expect(flags[0].announced).toBe(true);
    await queue.flag(DUP);
    expect(found()).toHaveLength(2);
  });

  it('social answering noAdmin (nobody to tell, nothing claimed) leaves the notice OWED, and a later flush tells the admin added since', async () => {
    (axios.post as jest.Mock).mockResolvedValueOnce({
      data: { told: 0, claimed: 0, skipped: 1, noAdmin: true },
    });
    const { queue, flags } = make();
    await expect(queue.flag(DUP)).resolves.toBe('created');
    expect(flags[0].announced).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no global admin to tell'));
    await queue.flag(DUP);
    expect(found()).toEqual([[DUP], [DUP]]);
    expect(flags[0].announced).toBe(true);
  });

  it('a backlog is told in batches of at most ALUMNI_FOUND_BATCH, a failing flush loses nothing, and a reading never tells', async () => {
    const uuids = Array.from(
      { length: ALUMNI_FOUND_BATCH + 5 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    );
    const { queue, flags } = make();
    await queue.reconcile(uuids, NOW());
    expect(found()).toEqual([]);
    (axios.post as jest.Mock).mockRejectedValueOnce(new Error('400'));
    expect(await queue.flag(OTHER)).toBe('failed');
    expect(flags.filter((f) => f.announced)).toHaveLength(0);
    await queue.flag(OTHER);
    expect(found().map((b) => b.length)).toEqual([ALUMNI_FOUND_BATCH, ALUMNI_FOUND_BATCH]);
    expect(flags.filter((f) => f.announced)).toHaveLength(ALUMNI_FOUND_BATCH);
  });

  it('"Pas un doublon" is TERMINAL: a later reading or sign-in neither flags nor reopens it, and it is never told', async () => {
    const { queue, flags } = make([{ uuid: DUP }]);
    await queue.dismiss(DUP);
    expect(flags[0]).toMatchObject({ dismissed: true, resolved: true });
    (axios.post as jest.Mock).mockClear();
    expect(await queue.flag(DUP)).toBe('known');
    await queue.reconcile([DUP], NOW());
    expect(flags[0]).toMatchObject({ dismissed: true, resolved: true });
    expect(found()).toEqual([]);
    expect([...(await queue.dismissedAmong([DUP, OTHER]))]).toEqual([DUP]);
  });

  it('dismisses an account never flagged: the row is written dismissed, never told', async () => {
    const { queue, flags } = make();
    await queue.dismiss(DUP);
    expect(flags).toEqual([
      expect.objectContaining({ uuid: DUP, dismissed: true, resolved: true }),
    ]);
    await queue.reconcile([DUP], NOW());
    expect(found()).toEqual([]);
    expect(posted().every((u) => u.includes('alumni-duplicates-changed'))).toBe(true);
  });

  it('never throws on a failed read of the table: the page is answered, the failure accused', async () => {
    const queue = new AlumniDuplicateQueue({
      query: jest.fn().mockRejectedValue(new Error('db down')),
    } as unknown as DataSource);
    await expect(queue.reconcile([DUP], NOW())).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('NOT flagged'));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('NOT reconciled'));
  });

  it('a badge that cannot be told is said at error, never thrown', async () => {
    (axios.post as jest.Mock).mockRejectedValueOnce(new Error('social down'));
    const { queue } = make();
    await expect(queue.changed()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('badges were NOT told'));
  });
});
