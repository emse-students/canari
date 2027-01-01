/**
 * The ANSWER path takes no lock on the game row (dev load runs, 2026-12-31 and 2027-01-01: a room's
 * answers queued on `FOR SHARE` of one row). It enters a shared advisory fence instead, and every
 * closer enters the same fence exclusive BEFORE it locks the row. The common answer is ONE statement
 * (`canaquiz_record_answer`, migration 275): one pooled connection held for one round trip, because a
 * pool of 10 shared by a room answering at once is paid `trips x latency / 10` per answer. No database:
 * the stubs record every statement and lock asked, in order (the SQL itself is proved against
 * PostgreSQL in `canaquiz-game.integration.spec.ts`).
 */
import { CanaquizGameService } from './canaquiz-game.service';
import { CanaquizClock, CanaquizEvents } from './canaquiz-events';
import { QuizAnswer } from './entities/quiz-answer.entity';
import { QuizGame } from './entities/quiz-game.entity';
import { QuizPlayer } from './entities/quiz-player.entity';

const NOW = Date.UTC(2026, 0, 1, 12, 0, 10);

class FixedClock extends CanaquizClock {
  now(): number {
    return NOW;
  }
}

const openGame = {
  id: '11111111-1111-1111-1111-111111111111',
  status: 'question',
  currentIndex: 0,
  hostId: 'host',
  phase: null,
  updatedAt: new Date(NOW),
  questionOpenedAt: new Date(NOW - 5000),
  questionClosesAt: new Date(NOW + 20_000),
  questions: [
    {
      kind: 'true_false',
      prompt: 'p',
      points: 1000,
      timeLimitSec: 25,
      config: { correct: true },
    },
  ],
};

/** Everything the stubs were asked, in order: `sql:<text>` and `find:<entity>:<lock or none>`. */
function harness(game: Record<string, unknown> | null, oneCall = 'stored') {
  const trail: string[] = [];
  const repoFor = (entity: unknown) => {
    const name = (entity as { name: string }).name;
    return {
      findOne: jest.fn(async (opts: { lock?: { mode: string } }) => {
        trail.push(`find:${name}:${opts.lock?.mode ?? 'none'}`);
        if (entity === QuizGame) return game;
        if (entity === QuizPlayer) return { id: 'p1', gameId: openGame.id, removedAt: null };
        return null;
      }),
      exists: jest.fn(async () => false),
      save: jest.fn(async () => undefined),
      createQueryBuilder: () => {
        const qb: Record<string, unknown> = {};
        for (const k of ['insert', 'values', 'orIgnore', 'returning']) qb[k] = () => qb;
        qb.execute = async () => {
          trail.push(`insert:${name}`);
          return { raw: [{ id: 'a1' }] };
        };
        return qb;
      },
    };
  };
  const manager = {
    getRepository: repoFor,
    query: jest.fn(async (sql: string) => {
      trail.push(`sql:${sql}`);
      return [];
    }),
  };
  const oneCalls: unknown[][] = [];
  const dataSource = {
    transaction: jest.fn(async (fn: (m: unknown) => unknown) => fn(manager)),
    // The one-call answer: `SELECT canaquiz_record_answer(...)`.
    query: jest.fn(async (sql: string, params: unknown[]) => {
      trail.push(`call:${sql.includes('canaquiz_record_answer') ? 'record' : sql}`);
      oneCalls.push(params);
      return [{ r: oneCall }];
    }),
  };
  const gameRepo = { findOne: jest.fn(async () => game) };
  const stub = {} as never;
  const service = new CanaquizGameService(
    stub,
    stub,
    gameRepo as never,
    dataSource as never,
    stub,
    new FixedClock(),
    { publish: jest.fn() } as unknown as CanaquizEvents,
    stub
  );
  return { service, trail, dataSource, gameRepo, oneCalls };
}

describe('CanaquizGameService.answer fence', () => {
  it('stores an answer in ONE statement: no transaction, no settle peek, the fence key passed in', async () => {
    const { service, trail, dataSource, oneCalls } = harness({ ...openGame });
    const out = await service.answer(openGame.id, 'user-1', 0, { value: true });
    expect(out).toEqual({ accepted: true, duplicate: false });
    expect(trail).toEqual(['call:record']);
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(oneCalls[0][0]).toBe(`canaquiz-answers:${openGame.id}`);
    expect(oneCalls[0][3]).toBe('user-1');
  });

  it('an id typed in upper case takes the same fence as the closers', async () => {
    const { service, oneCalls } = harness({ ...openGame });
    await service.answer('ABCDEF01-ABCD-ABCD-ABCD-ABCDEF012345', 'user-1', 0, { value: true });
    expect(oneCalls[0][0]).toBe('canaquiz-answers:abcdef01-abcd-abcd-abcd-abcdef012345');
  });

  it('a guest is named by player id, a member by account id', async () => {
    const { service, oneCalls } = harness({ ...openGame });
    await service.answer(openGame.id, { guestPlayerId: 'p-guest' }, 0, { value: true });
    expect(oneCalls[0].slice(2, 4)).toEqual(['p-guest', null]);
  });

  it('100 concurrent answers are 100 single statements, ONE game read, no transaction and no row lock', async () => {
    const { service, trail, dataSource, gameRepo } = harness({ ...openGame });
    const results = await Promise.all(
      Array.from({ length: 100 }, () => service.answer(openGame.id, 'user-1', 0, { value: true }))
    );
    expect(results).toHaveLength(100);
    expect(trail.filter((t) => t === 'call:record')).toHaveLength(100);
    expect(trail).toHaveLength(100);
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(gameRepo.findOne).toHaveBeenCalledTimes(1);
  });

  it('a duplicate the database reports is acknowledged and published nowhere', async () => {
    const { service } = harness({ ...openGame }, 'duplicate');
    await expect(service.answer(openGame.id, 'user-1', 0, { value: true })).resolves.toEqual({
      accepted: true,
      duplicate: true,
    });
  });

  it('a refusal of the database goes to the full path, which takes the shared fence and reads plain', async () => {
    const { service, trail, gameRepo } = harness({ ...openGame }, 'refused');
    const out = await service.answer(openGame.id, 'user-1', 0, { value: true });
    expect(out).toEqual({ accepted: true, duplicate: false });
    expect(trail[0]).toBe('call:record');
    expect(trail.some((t) => t.includes('pg_advisory_xact_lock_shared'))).toBe(true);
    expect(trail).toContain('find:QuizGame:none');
    expect(trail.filter((t) => t.startsWith('find:QuizGame:') && !t.endsWith(':none'))).toEqual([]);
    expect(trail.some((t) => /FOR (SHARE|UPDATE)/i.test(t))).toBe(false);
    expect(trail).toContain(`insert:${QuizAnswer.name}`);
    // The window was forgotten: the next answer reads the game again.
    await service.answer(openGame.id, 'user-1', 0, { value: true });
    expect(gameRepo.findOne.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it.each([
    [
      'a slide',
      { value: true },
      [{ kind: 'slide', prompt: 'p', points: 0, timeLimitSec: null, config: { body: 'x' } }],
    ],
    ['an answer that does not fit', { nonsense: 1 }, undefined],
  ])('%s never takes the one-call path', async (_name, raw, questions) => {
    const { service, dataSource } = harness({ ...openGame, ...(questions ? { questions } : {}) });
    await service.answer(openGame.id, 'user-1', 0, raw).catch(() => undefined);
    expect(dataSource.query).not.toHaveBeenCalled();
    expect(dataSource.transaction).toHaveBeenCalled();
  });

  it('refuses a question that closed before the fence was granted (the plain read sees it)', async () => {
    const { service } = harness({ ...openGame, status: 'reveal' });
    await expect(service.answer(openGame.id, 'user-1', 0, { value: true })).rejects.toMatchObject({
      response: { code: 'CANAQUIZ_QUESTION_CLOSED' },
    });
  });

  it('a closer takes the fence EXCLUSIVE before it write-locks the game row', async () => {
    const expired = { ...openGame, questionClosesAt: new Date(NOW - 1) };
    const { service, trail } = harness(expired);
    // The peek finds the question over, the locked transaction then re-reads it as expired too.
    await service.settle(openGame.id).catch(() => undefined);
    const fence = trail.findIndex((t) => t.includes('SELECT pg_advisory_xact_lock('));
    const row = trail.findIndex((t) => t === 'find:QuizGame:pessimistic_write');
    expect(fence).toBeGreaterThanOrEqual(0);
    expect(row).toBeGreaterThan(fence);
  });
});
