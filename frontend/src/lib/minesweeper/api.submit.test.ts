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
import { unpackMoves } from './movePacking';
import type { TimedMove } from './replay';

const leaves = (v: unknown): number =>
  v !== null && typeof v === 'object'
    ? Object.values(v as object).reduce<number>((n, x) => n + leaves(x), 0)
    : 1;

beforeEach(() => apiFetch.mockReset());

describe('submitMinesweeperChallenge', () => {
  it('sends 5000 moves as a body of a few leaves, with packedMoves and no moves array', async () => {
    apiFetch.mockResolvedValue(new Response('{}', { status: 200 }));
    const moves: TimedMove[] = Array.from({ length: 5000 }, (_, i) => ({
      type: 'reveal',
      x: i % 64,
      y: i % 63,
      t: i,
    }));
    await submitMinesweeperChallenge('c1', moves, 120_000, {
      domTampered: true,
      pointerType: 'touch',
      deviceClass: 'android-app',
    });
    const body = JSON.parse(apiFetch.mock.calls[0][1].body as string);
    expect(body.moves).toBeUndefined();
    expect(unpackMoves(body.packedMoves)).toHaveLength(5000);
    expect(leaves(body)).toBeLessThanOrEqual(10);
    expect(body.claimedDurationMs).toBe(120_000);
    expect(body.domTampered).toBe(true);
    expect(body.pointerType).toBe('touch');
    expect(body.deviceClass).toBe('android-app');
  });

  it('sends no context field a build did not measure', async () => {
    apiFetch.mockResolvedValue(new Response('{}', { status: 200 }));
    await submitMinesweeperChallenge('c1', [{ type: 'reveal', x: 0, y: 0, t: 0 }], 9_000);
    const body = JSON.parse(apiFetch.mock.calls[0][1].body as string);
    expect(body).not.toHaveProperty('domTampered');
    expect(body).not.toHaveProperty('pointerType');
    expect(body).not.toHaveProperty('deviceClass');
  });
});
