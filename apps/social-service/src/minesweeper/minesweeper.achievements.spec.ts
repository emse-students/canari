/**
 * MINESWEEPER ACHIEVEMENTS (owner, 2026-12-15, charter principle 3).
 *
 * What these cases are built to catch, in the order a regression would hurt:
 *  - an achievement the server did not verify (a NULL counter, an unwitnessed night, a threshold's edge);
 *  - an award that is not idempotent, or that survives the removal of the only win that justified it;
 *  - a locked secret leaking its name or its count to the client, or a banned player's list still showing;
 *  - a failed award turning a recorded win into an error.
 * The SQL (insert, promo rank) needs a real PostgreSQL and none is available to this suite: the in-memory manager
 * below interprets only the three statement shapes the service issues, so it proves the LOGIC, not the SQL text.
 */
import { Logger } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { CHALLENGE, createBoard, revealCell, toggleFlag, verifySolve } from './engine/game';
import { MinesweeperAchievement } from './entities/minesweeper-achievement.entity';
import { MinesweeperScore } from './entities/minesweeper-score.entity';
import { honestWin } from './honest-play.it-fixture';
import {
  CENTURION_WINS,
  GAMBLE_TIERS,
  SECRET_ACHIEVEMENT_IDS,
  SHADOW_UNDER_MS,
  SPEED_TIERS_MS,
  createAchievementTally,
  derivedAchievements,
  isSecretAchievement,
  observeAchievementMove,
  parisHour,
  type WinFacts,
} from './minesweeper.achievements';
import { MinesweeperAchievementsService } from './minesweeper.achievements.service';
import { describeUnlocked, localeOf, secretText } from './minesweeper.achievements.texts';

let errorSpy: jest.SpyInstance;
beforeAll(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
});

const win = (n: number, over: Partial<WinFacts> = {}): WinFacts => ({
  scoreId: `s${n}`,
  durationMs: 700_000,
  verifiedAt: new Date(Date.UTC(2026, 11, 1, 12, n)),
  witnessed: true,
  guessCount: 0,
  flagActions: 3,
  wastedMoves: 2,
  ...over,
});
const keys = (wins: WinFacts[]) =>
  derivedAchievements(wins)
    .map((d) => `${d.id}:${d.tier}`)
    .sort();

describe('the replay tally', () => {
  /** A board after its first click, with the cells of each kind found by scanning. */
  function started() {
    const board = createBoard(CHALLENGE, '8601e326fcef5ef936a1c69d6ab6ac41', 2);
    revealCell(board, 9, 16);
    const at = (i: number) => ({ x: i % board.width, y: Math.floor(i / board.width) });
    return { board, at };
  }

  it('counts nothing for an honest log (no flag, no idle tap)', () => {
    const tally = createAchievementTally();
    const log = honestWin('8601e326fcef5ef936a1c69d6ab6ac41', 2, [9, 16]);
    const result = verifySolve(
      '8601e326fcef5ef936a1c69d6ab6ac41',
      log,
      CHALLENGE,
      2,
      (board, move) => observeAchievementMove(tally, board, move)
    );
    expect(result.ok).toBe(true);
    expect(tally).toEqual({ flagActions: 0, wastedMoves: 0 });
  });

  it('a flag on a hidden mine is a flag action, not a wasted move', () => {
    const { board, at } = started();
    const i = board.cells.findIndex((c) => c.mine && c.state === 'hidden');
    const tally = createAchievementTally();
    observeAchievementMove(tally, board, { type: 'flag', ...at(i) });
    expect(tally).toEqual({ flagActions: 1, wastedMoves: 0 });
  });

  it('a flag on a safe cell, a lifted flag and a flag on an open cell are wasted', () => {
    const { board, at } = started();
    const safe = board.cells.findIndex((c) => !c.mine && c.state === 'hidden');
    const open = board.cells.findIndex((c) => c.state === 'revealed');
    const tally = createAchievementTally();
    observeAchievementMove(tally, board, { type: 'flag', ...at(safe) });
    toggleFlag(board, at(safe).x, at(safe).y);
    observeAchievementMove(tally, board, { type: 'flag', ...at(safe) });
    observeAchievementMove(tally, board, { type: 'flag', ...at(open) });
    expect(tally).toEqual({ flagActions: 3, wastedMoves: 3 });
  });

  it('a dig on a flagged cell and a chord that does nothing are wasted', () => {
    const { board, at } = started();
    const hidden = board.cells.findIndex((c) => c.state === 'hidden');
    toggleFlag(board, at(hidden).x, at(hidden).y);
    const tally = createAchievementTally();
    observeAchievementMove(tally, board, { type: 'reveal', ...at(hidden) });
    // A blank opens nothing around it: a chord with no effect.
    const blank = board.cells.findIndex((c) => c.state === 'revealed' && c.adjacent === 0);
    observeAchievementMove(tally, board, { type: 'reveal', ...at(blank) });
    expect(tally).toEqual({ flagActions: 0, wastedMoves: 2 });
  });

  it('a dig on a hidden cell is useful, a chord that flags counts as a flag action', () => {
    const { board, at } = started();
    const hidden = board.cells.findIndex((c) => c.state === 'hidden');
    const tally = createAchievementTally();
    observeAchievementMove(tally, board, { type: 'reveal', ...at(hidden) });
    expect(tally).toEqual({ flagActions: 0, wastedMoves: 0 });
    // Open the board until a revealed number has exactly as many hidden neighbours as mines: a chord that flags.
    const winning = honestWin('8601e326fcef5ef936a1c69d6ab6ac41', 2, [9, 16]);
    const play = createBoard(CHALLENGE, '8601e326fcef5ef936a1c69d6ab6ac41', 2);
    let chorded: ReturnType<typeof createAchievementTally> | null = null;
    for (const m of winning) {
      revealCell(play, m.x, m.y);
      const i = play.cells.findIndex((c, k) => {
        if (c.state !== 'revealed' || c.adjacent === 0) return false;
        const around = [-1, 0, 1].flatMap((dy) =>
          [-1, 0, 1].map((dx) => ({ x: (k % play.width) + dx, y: Math.floor(k / play.width) + dy }))
        );
        const hid = around.filter(
          (p) =>
            p.x >= 0 &&
            p.y >= 0 &&
            p.x < play.width &&
            p.y < play.height &&
            play.cells[p.y * play.width + p.x].state === 'hidden'
        ).length;
        return hid === c.adjacent;
      });
      if (i >= 0) {
        const t = createAchievementTally();
        observeAchievementMove(t, play, { type: 'reveal', ...at(i) });
        chorded = t;
        break;
      }
    }
    expect(chorded).toEqual({ flagActions: 1, wastedMoves: 0 });
  });
});

describe('the judge', () => {
  it('earns nothing from an unremarkable win, and a NULL counter never earns', () => {
    expect(keys([win(1)])).toEqual([]);
    expect(keys([win(1, { flagActions: null, wastedMoves: null, guessCount: null })])).toEqual([]);
  });

  it('judges the time tiers strictly: the limit itself earns nothing', () => {
    expect(keys([win(1, { durationMs: SPEED_TIERS_MS[0] })])).toEqual([]);
    expect(keys([win(1, { durationMs: SPEED_TIERS_MS[0] - 1 })])).toEqual(['speed:1']);
    expect(keys([win(1, { durationMs: SPEED_TIERS_MS[1] - 1 })])).toEqual(['speed:1', 'speed:2']);
    expect(keys([win(1, { durationMs: SPEED_TIERS_MS[2] - 1 })])).toEqual([
      'speed:1',
      'speed:2',
      'speed:3',
    ]);
  });

  it('"Plus vite que l\'ombre" is a win under its limit', () => {
    expect(keys([win(1, { durationMs: SHADOW_UNDER_MS })])).not.toContain('shadow:0');
    expect(keys([win(1, { durationMs: SHADOW_UNDER_MS - 1 })])).toContain('shadow:0');
  });

  it('"Demineur pacifiste" needs a recorded zero, and "Sans faute" a recorded zero', () => {
    expect(keys([win(1, { flagActions: 0 })])).toEqual(['pacifist:0']);
    expect(keys([win(1, { wastedMoves: 0 })])).toEqual(['flawless:0']);
    expect(keys([win(1, { flagActions: 1, wastedMoves: 1 })])).toEqual([]);
  });

  it('"Gamble" is counted across games, at 1, 10 and 50 guesses', () => {
    expect(GAMBLE_TIERS).toEqual([1, 10, 50]);
    expect(keys([win(1, { guessCount: 1 })])).toEqual(['gamble:1']);
    expect(keys([win(1, { guessCount: 6 }), win(2, { guessCount: 4 })])).toEqual([
      'gamble:1',
      'gamble:2',
    ]);
    const many = Array.from({ length: 5 }, (_, n) => win(n, { guessCount: 10 }));
    expect(keys(many)).toEqual(['gamble:1', 'gamble:2', 'gamble:3']);
  });

  it('"Centurion" needs a hundred wins, not ninety-nine', () => {
    const wins = Array.from({ length: CENTURION_WINS }, (_, n) => win(n));
    expect(keys(wins.slice(1))).not.toContain('centurion:0');
    expect(keys(wins)).toContain('centurion:0');
  });

  it('"Insomniaque" is the server clock between 03:00 and 05:00 in Paris, on a witnessed game', () => {
    const at = (iso: string, witnessed: boolean | null = true) =>
      keys([win(1, { verifiedAt: new Date(iso), witnessed })]);
    // Winter: Paris is UTC+1.
    expect(at('2026-12-01T01:59:59Z')).toEqual([]);
    expect(at('2026-12-01T02:00:00Z')).toEqual(['insomniac:0']);
    expect(at('2026-12-01T03:59:59Z')).toEqual(['insomniac:0']);
    expect(at('2026-12-01T04:00:00Z')).toEqual([]);
    // Summer: Paris is UTC+2.
    expect(at('2026-07-01T00:59:59Z')).toEqual([]);
    expect(at('2026-07-01T01:00:00Z')).toEqual(['insomniac:0']);
    expect(at('2026-07-01T03:00:00Z')).toEqual([]);
    expect(parisHour(new Date('2026-07-01T01:00:00Z'))).toBe(3);
    // A game the server did not see begin, or an old row with no verdict, never earns it.
    expect(at('2026-12-01T02:30:00Z', false)).toEqual([]);
    expect(at('2026-12-01T02:30:00Z', null)).toEqual([]);
  });

  it('credits the EARLIEST win that justifies an achievement', () => {
    const d = derivedAchievements([win(2, { flagActions: 0 }), win(1, { flagActions: 0 })]).find(
      (a) => a.id === 'pacifist'
    );
    expect(d?.scoreId).toBe('s1');
  });

  it('the secret ones are the four of the owner and only those', () => {
    expect([...SECRET_ACHIEVEMENT_IDS].sort()).toEqual(
      ['insomniac', 'kamikaze', 'one_cell_left', 'shadow'].sort()
    );
    expect(isSecretAchievement('shadow')).toBe(true);
    expect(isSecretAchievement('speed')).toBe(false);
  });
});

/**
 * An in-memory stand-in for the statement shapes the service issues, and the finders. A transaction is a
 * numbered session: the advisory-lock statement takes a per-player mutex that the session holds until its
 * transaction function ends (as `pg_advisory_xact_lock` does), and every statement is journaled with its session so a
 * spec can tell whether two transactions interleaved.
 */
function build(
  opts: {
    banned?: Set<string>;
    promo?: { players: number; not_behind: number; best_score_id?: string | null };
  } = {}
) {
  const scoreRows = new Map<string, MinesweeperScore>();
  const rows = new Map<string, MinesweeperAchievement>();
  const k = (u: string, a: string, t: number) => `${u}|${a}|${t}`;
  const queries: string[] = [];
  const journal: string[] = [];
  const failOn = { find: false };
  /** Per-player mutex: the tail of the chain of sessions waiting for the lock. */
  const lockTails = new Map<string, Promise<void>>();
  let sessions = 0;

  const makeEm = (session: string, release: Array<() => void>, held: Set<string>) => {
    const em = {
      find: async (entity: unknown, { where }: { where: { userId: string } }) => {
        journal.push(`${session}:find`);
        if (failOn.find) throw new Error('database down');
        // Yield, as a real round trip does: this is where an unlocked interleaving would happen.
        await Promise.resolve();
        if (entity === MinesweeperScore)
          return [...scoreRows.values()].filter((s) => s.userId === where.userId);
        return [...rows.values()].filter((r) => r.userId === where.userId);
      },
      query: async (sql: string, params: unknown[] = []) => {
        queries.push(sql);
        if (sql.includes('pg_advisory_xact_lock')) {
          const key = params[0] as string;
          if (held.has(key)) return [];
          const previous = lockTails.get(key) ?? Promise.resolve();
          let free!: () => void;
          lockTails.set(
            key,
            new Promise<void>((resolve) => {
              free = resolve;
            })
          );
          await previous;
          held.add(key);
          release.push(free);
          journal.push(`${session}:lock`);
          return [];
        }
        journal.push(`${session}:query`);
        await Promise.resolve();
        if (sql.includes('INSERT INTO minesweeper_achievements')) {
          const [userId, a, tier, scoreId] = params as [string, string, number, string];
          const id = sql.includes("'promo_first'") ? 'promo_first' : a;
          const t = sql.includes("'promo_first'") ? 0 : tier;
          const sid = sql.includes("'promo_first'") ? (params[1] as string) : scoreId;
          if (rows.has(k(userId, id, t))) return [];
          rows.set(k(userId, id, t), {
            userId,
            achievement: id,
            tier: t,
            scoreId: sid,
            earnedAt: new Date('2026-12-15T10:00:00Z'),
          });
          return [{ achievement: id }];
        }
        if (sql.includes('UPDATE minesweeper_achievements SET "scoreId"')) {
          const [u, a, t, sid] = params as [string, string, number, string];
          const row = rows.get(k(u, a, t));
          if (row) row.scoreId = sid;
          return [];
        }
        if (sql.includes('DELETE FROM minesweeper_achievements')) {
          const [u, a, t] = params as [string, string, number];
          rows.delete(k(u, a, t));
          return [];
        }
        if (sql.includes('WITH me AS'))
          return opts.promo ? [{ best_score_id: 's1', ...opts.promo }] : [];
        if (sql.includes('FROM minesweeper_bans'))
          return opts.banned?.has(params[0] as string) ? [{ '?column?': 1 }] : [];
        throw new Error(`unexpected sql ${sql}`);
      },
    };
    return em;
  };
  /** A session that is never a transaction (a lock taken on it is never released). */
  const manager = {
    ...makeEm('m', [], new Set()),
    transaction: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => {
      const session = `t${++sessions}`;
      const release: Array<() => void> = [];
      try {
        return await fn(makeEm(session, release, new Set()));
      } finally {
        for (const r of release) r();
      }
    },
  };
  const repo = {
    manager,
    find: async ({ where }: { where: { userId: string } }) =>
      [...rows.values()].filter((r) => r.userId === where.userId),
  };
  const service = new MinesweeperAchievementsService(
    repo as unknown as Repository<MinesweeperAchievement>
  );
  const addScore = (n: number, over: Partial<MinesweeperScore> = {}, userId = 'u1') => {
    const s = {
      id: `s${n}`,
      userId,
      durationMs: 700_000,
      verifiedAt: new Date(Date.UTC(2026, 11, 1, 12, n)),
      witnessed: true,
      guessCount: 0,
      flagActions: 3,
      wastedMoves: 2,
      ...over,
    } as MinesweeperScore;
    scoreRows.set(s.id, s);
    return s;
  };
  /** The database's `ON DELETE SET NULL`: a removed score leaves the rows it credited, credited to nothing. */
  const removeScore = (id: string) => {
    scoreRows.delete(id);
    for (const row of rows.values()) if (row.scoreId === id) row.scoreId = null;
  };
  return { service, scoreRows, rows, queries, journal, addScore, failOn, manager, removeScore };
}

describe('the award', () => {
  it('is idempotent: the second pass inserts nothing and announces nothing', async () => {
    const { service, addScore, rows } = build();
    addScore(1, { durationMs: 100_000, flagActions: 0 });
    const first = await service.reconcile('u1');
    expect(first.map((a) => `${a.id}:${a.tier}`).sort()).toEqual([
      'pacifist:0',
      'speed:1',
      'speed:2',
      'speed:3',
    ]);
    const size = rows.size;
    expect(await service.reconcile('u1')).toEqual([]);
    expect(rows.size).toBe(size);
  });

  it('announces only what the new win adds', async () => {
    const { service, addScore } = build();
    addScore(1, { guessCount: 1 });
    expect((await service.judgeNewWin('u1', 's1')).map((a) => a.id)).toEqual(['gamble']);
    addScore(2, { guessCount: 1, durationMs: 100_000 });
    const second = (await service.judgeNewWin('u1', 's2')).map((a) => `${a.id}:${a.tier}`).sort();
    expect(second).toEqual(['speed:1', 'speed:2', 'speed:3']);
  });

  it('a removed score revokes what only it justified and keeps what another still does', async () => {
    const { service, addScore, rows, removeScore } = build();
    addScore(1, { durationMs: 100_000, flagActions: 0 });
    addScore(2, { durationMs: 250_000, flagActions: 3 });
    await service.reconcile('u1');
    expect(rows.has('u1|speed|3')).toBe(true);
    expect(rows.has('u1|pacifist|0')).toBe(true);
    removeScore('s1');
    await service.reconcile('u1');
    expect(rows.has('u1|speed|3')).toBe(false);
    expect(rows.has('u1|pacifist|0')).toBe(false);
    // s2 (250 s) still justifies bronze and silver.
    expect(rows.has('u1|speed|1')).toBe(true);
    expect(rows.has('u1|speed|2')).toBe(true);
    expect(rows.get('u1|speed|2')?.scoreId).toBe('s2');
  });

  it('never revokes "Premier de la promo" by derivation, only the removal of its own score does', async () => {
    const { service, addScore, rows, removeScore } = build({
      promo: { players: 3, not_behind: 0 },
    });
    addScore(1);
    expect(await service.judgeNewWin('u1', 's1')).toContainEqual({ id: 'promo_first', tier: 0 });
    await service.reconcile('u1');
    expect(rows.has('u1|promo_first|0')).toBe(true);
    // Judged again (a retry): already earned, announced nothing.
    expect((await service.judgeNewWin('u1', 's1')).map((a) => a.id)).not.toContain('promo_first');
    removeScore('s1');
    await service.reconcile('u1');
    expect(rows.has('u1|promo_first|0')).toBe(false);
  });

  it('credits "Premier de la promo" to the BEST score of that moment, not to the newest win', async () => {
    const { service, addScore, rows } = build({
      promo: { players: 3, not_behind: 0, best_score_id: 's1' },
    });
    addScore(1, { durationMs: 200_000 });
    addScore(2, { durationMs: 500_000 });
    await service.judgeNewWin('u1', 's2');
    expect(rows.get('u1|promo_first|0')?.scoreId).toBe('s1');
  });

  it('keeps `earnedAt` when the credited score is removed and another win still justifies it', async () => {
    const { service, addScore, rows, removeScore } = build();
    addScore(1, { durationMs: 100_000 });
    addScore(2, { durationMs: 250_000 });
    await service.reconcile('u1');
    const bronze = rows.get('u1|speed|1')!;
    bronze.earnedAt = new Date('2026-11-01T08:00:00Z');
    expect(bronze.scoreId).toBe('s1');
    removeScore('s1');
    expect(rows.get('u1|speed|1')?.scoreId).toBeNull();
    await service.reconcile('u1');
    expect(rows.get('u1|speed|1')).toMatchObject({ scoreId: 's2' });
    expect(rows.get('u1|speed|1')?.earnedAt.toISOString()).toBe('2026-11-01T08:00:00.000Z');
  });

  it('"Premier de la promo" needs a promo, a rival and a strictly better time', async () => {
    for (const promo of [
      undefined,
      { players: 1, not_behind: 0 },
      { players: 3, not_behind: 1 },
      { players: 3, not_behind: 0, best_score_id: null },
    ]) {
      const { service, addScore, rows } = build({ promo });
      addScore(1);
      expect((await service.judgeNewWin('u1', 's1')).map((a) => a.id)).not.toContain('promo_first');
      expect(rows.has('u1|promo_first|0')).toBe(false);
    }
  });

  it('a failure of the award never fails the win', async () => {
    const { service, addScore, failOn } = build();
    addScore(1);
    failOn.find = true;
    await expect(service.judgeNewWin('u1', 's1')).resolves.toEqual([]);
    expect(errorSpy).toHaveBeenCalled();
  });

  it('reconciles inside the given transaction manager', async () => {
    const { service, addScore, manager } = build();
    addScore(1, { durationMs: 100_000 });
    const spy = jest.spyOn(manager, 'query');
    await service.reconcile('u1', manager as never);
    expect(spy).toHaveBeenCalled();
  });
});

describe('what a client may read', () => {
  it('lists only what is earned and counts the locked secrets, never naming them', async () => {
    const { service, addScore } = build();
    addScore(1, { durationMs: 80_000 });
    await service.reconcile('u1');
    const view = await service.view('u1');
    expect(view.earned.map((e) => e.id)).toContain('shadow');
    expect(view.earned.find((e) => e.id === 'shadow')?.secret).toBe(true);
    expect(view.earned.find((e) => e.id === 'speed')?.secret).toBe(false);
    // kamikaze, one_cell_left and insomniac are still locked.
    expect(view.lockedSecrets).toBe(3);
    expect(Object.keys(view).sort()).toEqual(['earned', 'lockedSecrets']);
  });

  it("an EARNED secret carries its text in the caller's language, a locked one never does", async () => {
    const { service, addScore } = build();
    addScore(1, { durationMs: 80_000 });
    await service.reconcile('u1');
    const fr = await service.view('u1', undefined, 'fr');
    const en = await service.view('u1', undefined, 'en');
    expect(fr.earned.find((e) => e.id === 'shadow')).toMatchObject({
      label: "Plus vite que l'ombre",
      criterion: expect.stringContaining('90 secondes'),
    });
    expect(en.earned.find((e) => e.id === 'shadow')).toMatchObject({
      label: 'Faster than the shadow',
      criterion: expect.stringContaining('90 seconds'),
    });
    // A tiered, public achievement has no server text: the client names it.
    expect(fr.earned.find((e) => e.id === 'speed')).not.toHaveProperty('label');
    // The three still locked appear nowhere but in the count.
    const json = JSON.stringify(fr);
    for (const locked of ['kamikaze', 'one_cell_left', 'insomniac', 'Insomniaque', 'Kamikaze']) {
      expect(json).not.toContain(locked);
    }
    expect(fr.lockedSecrets).toBe(3);
  });

  it('a player with nothing earned shows every secret as locked and nothing else', async () => {
    const { service } = build();
    expect(await service.view('u1')).toEqual({ earned: [], lockedSecrets: 4 });
  });

  it('a banned player shows nothing, and the unban restores it (rows are kept)', async () => {
    const banned = new Set<string>();
    const { service, addScore, rows } = build({ banned });
    addScore(1, { durationMs: 80_000 });
    await service.reconcile('u1');
    banned.add('u1');
    expect(await service.view('u1', 'viewer')).toEqual({ earned: [], lockedSecrets: 4 });
    expect(rows.size).toBeGreaterThan(0);
    banned.delete('u1');
    expect((await service.view('u1', 'viewer')).earned.length).toBeGreaterThan(0);
  });
});

describe('the two writers of a player never interleave', () => {
  /** The sessions that touched the database, in order, with consecutive statements of one session merged. */
  const sessionsOf = (journal: string[]) =>
    journal.map((e) => e.split(':')[0]).filter((t, i, all) => i === 0 || all[i - 1] !== t);

  it('takes the player lock as the FIRST statement of the award transaction', async () => {
    const { service, addScore, journal } = build();
    addScore(1, { durationMs: 100_000 });
    await service.judgeNewWin('u1', 's1');
    expect(journal[0]).toBe('t1:lock');
  });

  it('two concurrent awards run one after the other, never statement by statement', async () => {
    const { service, addScore, journal, rows } = build();
    addScore(1, { durationMs: 100_000, flagActions: 0 });
    await Promise.all([service.judgeNewWin('u1', 's1'), service.reconcile('u1')]);
    expect(sessionsOf(journal)).toEqual(['t1', 't2']);
    // The second one found everything inserted by the first and added nothing.
    expect(rows.size).toBe(4);
  });

  it('a removal that holds the lock keeps an award out until it commits', async () => {
    const { service, addScore, journal, manager, removeScore, rows } = build();
    addScore(1, { durationMs: 100_000 });
    await service.reconcile('u1');
    expect(rows.get('u1|speed|3')?.scoreId).toBe('s1');
    journal.length = 0;
    // The moderator's transaction, as MinesweeperService.removeScore runs it.
    const removal = manager.transaction(async (em) => {
      await service.lockPlayer('u1', em as never);
      await Promise.resolve();
      removeScore('s1');
      await service.reconcile('u1', em as never);
    });
    const award = service.judgeNewWin('u1', 's1');
    await Promise.all([removal, award]);
    // The award read the scores AFTER the removal: it credited nothing to the removed score.
    expect(sessionsOf(journal)).toEqual(['t2', 't3']);
    for (const row of rows.values()) expect(row.scoreId).not.toBe('s1');
  });
});

describe('the text of the secret achievements', () => {
  it('has a name and a criterion, in both languages, for every secret achievement', () => {
    for (const id of SECRET_ACHIEVEMENT_IDS) {
      for (const locale of ['fr', 'en'] as const) {
        const text = secretText(id, locale);
        expect(text?.label).toBeTruthy();
        expect(text?.criterion).toBeTruthy();
      }
    }
    expect(secretText('speed', 'fr')).toBeNull();
  });

  it('answers in English only for an English Accept-Language', () => {
    expect(localeOf('en-GB,en;q=0.9,fr;q=0.8')).toBe('en');
    expect(localeOf('fr-FR,fr;q=0.9,en;q=0.8')).toBe('fr');
    expect(localeOf(undefined)).toBe('fr');
  });

  it('decorates only an unlocked secret in the answer of a submit', () => {
    const out = describeUnlocked(
      [
        { id: 'shadow', tier: 0 },
        { id: 'speed', tier: 1 },
      ],
      'en'
    );
    expect(out[0]).toMatchObject({ id: 'shadow', label: 'Faster than the shadow' });
    expect(out[1]).toEqual({ id: 'speed', tier: 1 });
  });
});
