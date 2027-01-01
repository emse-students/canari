/**
 * The ANSWER path takes no lock on the game row (dev load runs, 2026-12-31 and 2027-01-01: a room's
 * answers queued on `FOR SHARE` of one row). It enters a shared advisory fence instead, and every
 * closer enters the same fence exclusive BEFORE it locks the row. No database: the entity managers
 * are stubs that record every lock asked, in order.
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
function harness(game: Record<string, unknown> | null) {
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
  const dataSource = {
    transaction: jest.fn(async (fn: (m: unknown) => unknown) => fn(manager)),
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
  return { service, trail };
}

describe('CanaquizGameService.answer fence', () => {
  it('takes the shared fence, reads the game plain, and never locks the game row', async () => {
    const { service, trail } = harness({ ...openGame });
    const out = await service.answer(openGame.id, 'user-1', 0, { value: true });
    expect(out).toEqual({ accepted: true, duplicate: false });
    expect(trail[0]).toContain('pg_advisory_xact_lock_shared');
    expect(trail).toContain('find:QuizGame:none');
    expect(trail.filter((t) => t.startsWith('find:QuizGame:') && !t.endsWith(':none'))).toEqual([]);
    expect(trail.some((t) => /FOR (SHARE|UPDATE)/i.test(t))).toBe(false);
    expect(trail).toContain(`insert:${QuizAnswer.name}`);
  });

  it('each of 100 concurrent answers takes the shared fence and none takes a row lock on the game', async () => {
    const { service, trail } = harness({ ...openGame });
    const results = await Promise.all(
      Array.from({ length: 100 }, () => service.answer(openGame.id, 'user-1', 0, { value: true }))
    );
    expect(results).toHaveLength(100);
    expect(trail.filter((t) => t.includes('pg_advisory_xact_lock_shared'))).toHaveLength(100);
    expect(trail.filter((t) => t.startsWith('find:QuizGame:pessimistic'))).toEqual([]);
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
