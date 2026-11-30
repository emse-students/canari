// @vitest-environment happy-dom
/**
 * THE SPARE CHALLENGE (owner, 2026-11-30): a ranked game starts OFFLINE on a challenge fetched in
 * advance. Pinned: the first start with no network and no spare FAILS (the screen tells the player),
 * a prefetch keeps one, the next start takes it without asking the server and with the network gone,
 * it is played once, only one is held, and a spare of an older generator is never played.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MinesweeperChallengeResponse } from './api';
import { LATEST_GENERATOR_VERSION } from './game';
import { acquireChallenge, holdsSpareChallenge, prefetchSpareChallenge } from './spareChallenge';

vi.mock('./api', () => ({ startMinesweeperChallenge: vi.fn() }));

const challenge = (id: string, generatorVersion: number = LATEST_GENERATOR_VERSION) =>
  ({
    challengeId: id,
    seed: 'ab12',
    generatorVersion: generatorVersion as MinesweeperChallengeResponse['generatorVersion'],
    config: { width: 18, height: 32, mineCount: 150 },
    startedAt: '2026-11-30T10:00:00Z',
    expiresAt: '2026-11-30T12:00:00Z',
    serverNow: '2026-11-30T10:00:00Z',
  }) as MinesweeperChallengeResponse;

const offline = () => Promise.reject(new TypeError('Failed to fetch'));

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
});

describe('the spare challenge', () => {
  it('with no spare and no network, the start fails (it is told, never a silent casual game)', async () => {
    await expect(acquireChallenge('alice', offline)).rejects.toBeInstanceOf(TypeError);
  });

  it('is fetched in advance, then starts a game offline without asking the server', async () => {
    await prefetchSpareChallenge('alice', async () => challenge('spare-1'));
    expect(holdsSpareChallenge('alice')).toBe(true);
    const fetchAgain = vi.fn(offline);
    const taken = await acquireChallenge('alice', fetchAgain);
    expect(taken.challengeId).toBe('spare-1');
    expect(fetchAgain).not.toHaveBeenCalled();
    // Played once: the next start has none left.
    expect(holdsSpareChallenge('alice')).toBe(false);
    await expect(acquireChallenge('alice', offline)).rejects.toBeInstanceOf(TypeError);
  });

  it('holds ONE: a second prefetch asks nothing', async () => {
    const fetchOne = vi.fn(async () => challenge('spare-1'));
    await prefetchSpareChallenge('alice', fetchOne);
    await prefetchSpareChallenge('alice', fetchOne);
    expect(fetchOne).toHaveBeenCalledTimes(1);
  });

  it('a failed prefetch holds nothing and does not throw', async () => {
    await prefetchSpareChallenge('alice', offline);
    expect(holdsSpareChallenge('alice')).toBe(false);
  });

  it('a first dig waits for the prefetch in flight instead of asking twice', async () => {
    let release!: (c: MinesweeperChallengeResponse) => void;
    const slow = vi.fn(() => new Promise<MinesweeperChallengeResponse>((r) => (release = r)));
    const prefetch = prefetchSpareChallenge('alice', slow);
    const acquiring = acquireChallenge('alice', slow);
    release(challenge('spare-1'));
    await prefetch;
    expect((await acquiring).challengeId).toBe('spare-1');
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it('never plays a spare of an older generator', async () => {
    await prefetchSpareChallenge('alice', async () =>
      challenge('old', LATEST_GENERATOR_VERSION - 1)
    );
    expect(holdsSpareChallenge('alice')).toBe(false);
    const fresh = await acquireChallenge('alice', async () => challenge('fresh'));
    expect(fresh.challengeId).toBe('fresh');
  });

  it('does NOT reuse the spare when storage refuses to remove it (one seed, one game)', async () => {
    await prefetchSpareChallenge('alice', async () => challenge('spare-1'));
    const remove = vi.spyOn(localStorage, 'removeItem').mockImplementation(() => {
      throw new Error('storage refused');
    });
    await expect(acquireChallenge('alice', offline)).rejects.toThrow('storage refused');
    remove.mockRestore();
  });

  it('is per account', async () => {
    await prefetchSpareChallenge('alice', async () => challenge('spare-1'));
    expect(holdsSpareChallenge('bob')).toBe(false);
  });
});
