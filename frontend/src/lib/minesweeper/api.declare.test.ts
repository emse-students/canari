// @vitest-environment happy-dom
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

import { declareMinesweeperAchievement, reportMinesweeperLoss, resendOwedDeclares } from './api';
import { loadOwedDeclares } from './owedDeclares';
import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { Log } from '$lib/utils/Log';

beforeEach(() => {
  localStorage.clear();
  setCurrentUserId('alice');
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

  it('keeps a declaration owed when it was not answered, sends it again at the next open, and clears it on the 2xx', async () => {
    apiFetch.mockRejectedValue(new Error('offline'));
    await declareMinesweeperAchievement('tutorial_done');
    expect(loadOwedDeclares()).toEqual([{ event: 'tutorial_done', challengeId: undefined }]);
    // A 5xx is no answer either.
    apiFetch.mockResolvedValue(new Response('', { status: 503 }));
    expect(await resendOwedDeclares()).toEqual([]);
    expect(loadOwedDeclares()).toHaveLength(1);
    // The next open reaches the server: sent again, cleared.
    apiFetch.mockResolvedValue(
      new Response(JSON.stringify({ achievements: [{ id: 'pic_sings', tier: 0 }] }), {
        status: 200,
      })
    );
    expect(await resendOwedDeclares()).toEqual([{ id: 'pic_sings', tier: 0 }]);
    expect(JSON.parse(apiFetch.mock.calls.at(-1)![1].body)).toEqual({ event: 'tutorial_done' });
    expect(loadOwedDeclares()).toEqual([]);
    // Nothing owed: nothing sent.
    apiFetch.mockClear();
    await resendOwedDeclares();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps a declaration owed on the typed not-started refusal (the first-dig ping may be late), and drops any other 409', async () => {
    apiFetch.mockResolvedValue(
      new Response(
        JSON.stringify({ code: 'challenge_not_started', message: 'Challenge was never started' }),
        {
          status: 409,
        }
      )
    );
    await declareMinesweeperAchievement('loss_note', 'c5');
    expect(loadOwedDeclares()).toEqual([{ event: 'loss_note', challengeId: 'c5' }]);
    // The ping has landed: the next open's resend is answered and the debt ends.
    apiFetch.mockResolvedValue(new Response(JSON.stringify({ achievements: [] }), { status: 200 }));
    await resendOwedDeclares();
    expect(loadOwedDeclares()).toEqual([]);
    // A 409 with no such code is a verdict like any 4xx.
    apiFetch.mockResolvedValue(new Response('{}', { status: 409 }));
    await declareMinesweeperAchievement('loss_note', 'c6');
    expect(loadOwedDeclares()).toEqual([]);
  });

  it('settles a never-started challenge by its own date, and only warns on a refusal that is not the expected one', async () => {
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    const notStarted = () =>
      new Response(JSON.stringify({ code: 'challenge_not_started' }), { status: 409 });
    // Within the challenge's life: owed, and NOT a warning (the ping may be late).
    apiFetch.mockResolvedValue(notStarted());
    await declareMinesweeperAchievement('loss_note', 'c7', Date.now() + 60_000);
    expect(loadOwedDeclares()).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
    // Past its date the game can never start: the next open settles the debt for good, still silently.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 120_000);
    try {
      apiFetch.mockResolvedValue(notStarted());
      await resendOwedDeclares();
    } finally {
      vi.useRealTimers();
    }
    expect(loadOwedDeclares()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    // A verdict that is not the expected refusal still warns.
    apiFetch.mockResolvedValue(new Response('{}', { status: 400 }));
    await declareMinesweeperAchievement('loss_note', 'c8');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('writes no declaration without a signed-in account, and says so', async () => {
    setCurrentUserId(null);
    apiFetch.mockRejectedValue(new Error('offline'));
    await declareMinesweeperAchievement('tutorial_done');
    expect(loadOwedDeclares()).toEqual([]);
    expect(vi.mocked(console.warn)).toHaveBeenCalled();
    setCurrentUserId('alice');
    expect(loadOwedDeclares()).toEqual([]);
  });

  it('keeps the challenge of a loss cause owed, and drops a declaration the server refused for good', async () => {
    apiFetch.mockRejectedValue(new Error('offline'));
    await declareMinesweeperAchievement('loss_note', 'c9');
    expect(loadOwedDeclares()).toEqual([{ event: 'loss_note', challengeId: 'c9' }]);
    apiFetch.mockResolvedValue(new Response('', { status: 400 }));
    await resendOwedDeclares();
    expect(loadOwedDeclares()).toEqual([]);
    // A 401 or 429 is no verdict: still owed.
    apiFetch.mockResolvedValue(new Response('', { status: 401 }));
    await declareMinesweeperAchievement('legacy_entry');
    expect(loadOwedDeclares()).toHaveLength(1);
  });
});

describe('reportMinesweeperLoss', () => {
  const loss = { durationMs: 41_000, cellsOpened: 120, minesFound: 7, flagsPlaced: 9 };

  it('posts the summary to the losses route, and settles the debt on the 2xx', async () => {
    apiFetch.mockResolvedValue(new Response(JSON.stringify({ recorded: true }), { status: 201 }));
    await reportMinesweeperLoss('ch-1', loss);
    const [url, init] = apiFetch.mock.calls[0];
    expect(String(url)).toContain('/losses');
    expect(JSON.parse(init.body)).toEqual({ challengeId: 'ch-1', ...loss });
    expect(loadOwedDeclares()).toEqual([]);
  });

  it('keeps the summary owed, with its figures, while the network is down, and sends it again later', async () => {
    apiFetch.mockRejectedValue(new Error('offline'));
    await reportMinesweeperLoss('ch-1', loss);
    expect(loadOwedDeclares()).toEqual([{ event: 'loss_summary', challengeId: 'ch-1', loss }]);
    apiFetch.mockResolvedValue(new Response('{}', { status: 201 }));
    await resendOwedDeclares();
    expect(String(apiFetch.mock.calls.at(-1)?.[0])).toContain('/losses');
    expect(loadOwedDeclares()).toEqual([]);
  });
});
