/**
 * MINESWEEPER MODERATION, FROM THE CLIENT (user, 2026-10-02): remove a score, ban a user, lift a ban.
 *
 * Pinned: each call hits the route the server exposes with the method it expects, an id is encoded
 * rather than spliced into the path, a refusal is an error (never a silent success), and a 403 on
 * starting a ranked game is the TYPED `MinesweeperBannedError` - the modal tells a banned player so
 * by that type, never by reading a message.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => '' }));
vi.mock('$lib/utils/appVersion', () => ({
  withClientVersionHeader: (h: Record<string, string> = {}) => ({
    ...h,
    'X-Canari-Client-Version': '9.9.9',
  }),
}));

import { LATEST_GENERATOR_VERSION } from './game';
import {
  banMinesweeperUser,
  fetchMinesweeperBans,
  fetchMinesweeperLeaderboard,
  fetchMinesweeperReplay,
  fetchMinesweeperPlayerProfile,
  MinesweeperBannedError,
  MinesweeperUpdateRequiredError,
  removeMinesweeperScore,
  startMinesweeperChallenge,
  unbanMinesweeperUser,
} from './api';

const ok = (body: unknown = {}) => new Response(JSON.stringify(body), { status: 200 });
const refused = (status: number) => new Response('', { status });

beforeEach(() => apiFetch.mockReset());

describe('minesweeper moderation client', () => {
  it('removes a score with DELETE on its id', async () => {
    apiFetch.mockResolvedValue(ok());
    await removeMinesweeperScore('3f2c-uuid');
    expect(apiFetch).toHaveBeenCalledWith('/api/minesweeper/scores/3f2c-uuid', {
      method: 'DELETE',
    });
  });

  it('bans with a POST carrying the user and the reason, and no reason key when there is none', async () => {
    apiFetch.mockResolvedValue(ok());
    await banMinesweeperUser('mallory', 'cheating');
    expect(apiFetch).toHaveBeenLastCalledWith('/api/minesweeper/bans', {
      method: 'POST',
      body: JSON.stringify({ userId: 'mallory', reason: 'cheating' }),
    });
    await banMinesweeperUser('mallory');
    expect(apiFetch).toHaveBeenLastCalledWith('/api/minesweeper/bans', {
      method: 'POST',
      body: JSON.stringify({ userId: 'mallory' }),
    });
  });

  it('reads a replay with GET on the score, encoded, and returns the body as sent', async () => {
    const body = { scoreId: 'a/b', moves: [{ type: 'reveal', x: 1, y: 2, t: 0 }] };
    apiFetch.mockResolvedValue(ok(body));
    await expect(fetchMinesweeperReplay('a/b')).resolves.toEqual(body);
    expect(apiFetch).toHaveBeenCalledWith('/api/minesweeper/scores/a%2Fb/replay');
  });

  it('makes a refused replay an error, never an empty game', async () => {
    apiFetch.mockResolvedValue(refused(404));
    await expect(fetchMinesweeperReplay('s1')).rejects.toMatchObject({ status: 404 });
  });

  it('encodes an id that is not path-safe instead of splicing it in', async () => {
    apiFetch.mockResolvedValue(ok());
    await unbanMinesweeperUser('a/b c');
    expect(apiFetch).toHaveBeenCalledWith('/api/minesweeper/bans/a%2Fb%20c', { method: 'DELETE' });
  });

  it('lists the bans', async () => {
    const bans = [
      { userId: 'm', displayName: 'Mallory', reason: null, bannedBy: 'a', bannedAt: '2026-10-02' },
    ];
    apiFetch.mockResolvedValue(ok({ bans }));
    expect(await fetchMinesweeperBans()).toEqual(bans);
  });

  it.each([
    ['remove', () => removeMinesweeperScore('x')],
    ['ban', () => banMinesweeperUser('x')],
    ['unban', () => unbanMinesweeperUser('x')],
    ['list', () => fetchMinesweeperBans()],
  ])('a refused %s is an error, never a silent success', async (_, act) => {
    apiFetch.mockResolvedValue(refused(403));
    await expect(act()).rejects.toThrow('403');
  });

  it('a 403 on starting a ranked game is the typed banned error', async () => {
    apiFetch.mockResolvedValue(refused(403));
    await expect(startMinesweeperChallenge()).rejects.toBeInstanceOf(MinesweeperBannedError);
  });

  it('any other failure to start stays a plain error', async () => {
    apiFetch.mockResolvedValue(refused(500));
    const err = await startMinesweeperChallenge().catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(MinesweeperBannedError);
  });
});

describe('minesweeper leaderboard and stats client', () => {
  it('asks for a page by limit and offset and returns the entries with the total', async () => {
    apiFetch.mockResolvedValue(ok({ entries: [{ rank: 11 }], total: 42 }));
    const page = await fetchMinesweeperLeaderboard(10, 10);
    expect(apiFetch).toHaveBeenCalledWith('/api/minesweeper/leaderboard?limit=10&offset=10');
    expect(page).toEqual({ entries: [{ rank: 11 }], total: 42 });
  });

  it('falls back to the entries it got when an older server sends no total', async () => {
    apiFetch.mockResolvedValue(ok({ entries: [{ rank: 1 }, { rank: 2 }] }));
    expect((await fetchMinesweeperLeaderboard()).total).toBe(2);
  });

  it("reads a player's profile by id, and a refusal is an error", async () => {
    apiFetch.mockResolvedValue(ok({ visible: true, self: true, won: 1 }));
    expect(await fetchMinesweeperPlayerProfile('u 1')).toEqual({
      visible: true,
      self: true,
      won: 1,
    });
    expect(apiFetch).toHaveBeenCalledWith('/api/minesweeper/users/u%201/profile');
    apiFetch.mockResolvedValue(refused(500));
    await expect(fetchMinesweeperPlayerProfile('u1')).rejects.toBeInstanceOf(Error);
  });
});

describe('starting a ranked game', () => {
  it('names its build and the newest generator it can make, so the server can decide whether to rank it', async () => {
    apiFetch.mockResolvedValue(ok({ challengeId: 'c1', seed: 's', generatorVersion: 2 }));
    await startMinesweeperChallenge();
    expect(apiFetch).toHaveBeenLastCalledWith('/api/minesweeper/challenges', {
      method: 'POST',
      headers: { 'X-Canari-Client-Version': '9.9.9' },
      body: JSON.stringify({ maxGeneratorVersion: LATEST_GENERATOR_VERSION }),
    });
  });

  it('turns a 426 into the TYPED update-required error, never a message to be parsed', async () => {
    apiFetch.mockResolvedValue(refused(426));
    await expect(startMinesweeperChallenge()).rejects.toBeInstanceOf(
      MinesweeperUpdateRequiredError
    );
  });

  it('refuses a generator newer than this build can make, however the server phrased it', async () => {
    apiFetch.mockResolvedValue(ok({ challengeId: 'c1', seed: 's', generatorVersion: 99 }));
    await expect(startMinesweeperChallenge()).rejects.toBeInstanceOf(
      MinesweeperUpdateRequiredError
    );
  });

  it('keeps a ban and an update-required apart', async () => {
    apiFetch.mockResolvedValue(refused(403));
    await expect(startMinesweeperChallenge()).rejects.toBeInstanceOf(MinesweeperBannedError);
  });
});
