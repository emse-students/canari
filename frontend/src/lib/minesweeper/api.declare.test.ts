/**
 * THE CLIENT'S DECLARATIONS (owner, 2026-12-16): the phone names an EVENT (never a secret id), with the challenge when
 * the game was ranked, and a failure never reaches the player: it returns nothing and logs.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => '' }));
vi.mock('$lib/utils/appVersion', () => ({
  withClientVersionHeader: (h: Record<string, string> = {}) => h,
}));

import { declareMinesweeperAchievement } from './api';

beforeEach(() => {
  apiFetch.mockReset();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('declareMinesweeperAchievement', () => {
  it('posts the event and its challenge, and returns what it unlocked', async () => {
    apiFetch.mockResolvedValue(
      new Response(JSON.stringify({ achievements: [{ id: 'x', tier: 0 }] }), { status: 200 })
    );
    const got = await declareMinesweeperAchievement('cell_clicks_100', 'ch-1');
    expect(got).toEqual([{ id: 'x', tier: 0 }]);
    const [url, init] = apiFetch.mock.calls[0];
    expect(String(url)).toContain('achievements/declare');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ event: 'cell_clicks_100', challengeId: 'ch-1' });
  });

  it('returns nothing, and does not throw, when the server refuses', async () => {
    apiFetch.mockResolvedValue(new Response('', { status: 400 }));
    expect(await declareMinesweeperAchievement('legacy_entry')).toEqual([]);
  });

  it('returns nothing, and does not throw, when the network fails', async () => {
    apiFetch.mockRejectedValue(new Error('offline'));
    expect(await declareMinesweeperAchievement('tutorial_done')).toEqual([]);
  });
});
