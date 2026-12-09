/**
 * THE RANKED SUBMIT CARRIES ITS MOVE LOG AS ONE STRING (docs/wiki/infrastructure/request-body-ceiling.md).
 *
 * The shared host's WAF refuses a JSON body of more than 1000 leaves with a 403 no service sees, and an
 * array of `{type,x,y,t}` has four per move. Pinned: the body is a handful of leaves whatever the game
 * length, no `moves` array is sent, and a pending entry written by an older build (which stored the
 * array) goes out in the new format too, because the encoding happens at send time.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => '' }));
vi.mock('$lib/utils/appVersion', () => ({ withClientVersionHeader: (h = {}) => h }));

import { submitMinesweeperChallenge } from './api';
import type { TimedMove } from './replay';

const leaves = (v: unknown): number =>
  v !== null && typeof v === 'object'
    ? Object.values(v as object).reduce<number>((n, x) => n + leaves(x), 0)
    : 1;

beforeEach(() => apiFetch.mockReset());

describe('submitMinesweeperChallenge', () => {
  it('sends 5000 moves as a body of a few leaves, with moveLog and no moves array', async () => {
    apiFetch.mockResolvedValue(new Response('{}', { status: 200 }));
    const moves: TimedMove[] = Array.from({ length: 5000 }, (_, i) => ({
      type: 'reveal',
      x: i % 64,
      y: i % 63,
      t: i,
    }));
    await submitMinesweeperChallenge('c1', moves, 120_000, true);
    const body = JSON.parse(apiFetch.mock.calls[0][1].body as string);
    expect(body.moves).toBeUndefined();
    expect(body.moveLog.split(',')).toHaveLength(5000);
    expect(body.moveLog.startsWith('r0.0.0,r1.1.1,')).toBe(true);
    expect(leaves(body)).toBeLessThanOrEqual(10);
    expect(body.claimedDurationMs).toBe(120_000);
    expect(body.domTampered).toBe(true);
  });
});
