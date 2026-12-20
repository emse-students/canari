/**
 * THE CHAT KEPT WITH A REPLAY, the pure half (docs/wiki/live-replays.md): the loader opens every page, drops
 * what does not open, and ends by proof; the window is a pure function of (lines, moment), so a seek redraws
 * the same lines whatever was shown before.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  REPLAY_CHAT_MAX_PAGES,
  REPLAY_CHAT_VISIBLE,
  loadReplayChat,
  replayChatWindow,
  type ReplayChatLine,
} from './replayChat';
import { openLiveChatMessage, sealLiveChatMessage } from './liveChatCrypto';
import type { LiveReplayChatLine, LiveReplayChatPage } from './types';

const KEY = 'ab'.repeat(32);
const LIVE = '0b6f3a2e-9c1d-4e5f-8a7b-1c2d3e4f5a6b';
const ALICE = 'a'.repeat(64);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function sealed(n: number, text: string, author = ALICE): Promise<LiveReplayChatLine> {
  return {
    id: `m${n}`,
    clientId: uuid(n),
    authorId: author,
    sealed: await sealLiveChatMessage(KEY, LIVE, uuid(n), author, text),
    atMs: n * 1000,
  };
}
const line = (n: number): ReplayChatLine => ({
  id: `m${String(n).padStart(3, '0')}`,
  authorId: ALICE,
  text: `t${n}`,
  atMs: n * 1000,
});

beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('loadReplayChat', () => {
  it('walks every page, opens each line, and returns them ascending by atMs with ties by id', async () => {
    const pages: LiveReplayChatPage[] = [
      { liveId: LIVE, lines: [await sealed(3, 'trois'), await sealed(1, 'un')], nextFrom: 7 },
      { liveId: LIVE, lines: [await sealed(2, 'deux')], nextFrom: null },
    ];
    const fetchPage = vi.fn(async (_from?: number) => pages.shift()!);
    const lines = await loadReplayChat(LIVE, KEY, { fetchPage, open: openLiveChatMessage });
    expect(lines.map((l) => l.text)).toEqual(['un', 'deux', 'trois']);
    expect(fetchPage.mock.calls.map((c) => (c as unknown[])[0])).toEqual([undefined, 7]);
  });

  it('drops a line that does not open (another live key, a tamper), never showing it, and logs it', async () => {
    const good = await sealed(1, 'ok');
    const bad = { ...(await sealed(2, 'x')), authorId: 'b'.repeat(64) };
    const lines = await loadReplayChat(LIVE, KEY, {
      fetchPage: async () => ({ liveId: LIVE, lines: [good, bad], nextFrom: null }),
      open: openLiveChatMessage,
    });
    expect(lines.map((l) => l.text)).toEqual(['ok']);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('a line did not open'));
  });

  it('stops when the cursor does not advance, and at the page cap - never trusting the server to end', async () => {
    const stuck = vi.fn(async () => ({ liveId: LIVE, lines: [], nextFrom: 5 }));
    await loadReplayChat(LIVE, KEY, { fetchPage: stuck, open: openLiveChatMessage });
    expect(stuck).toHaveBeenCalledTimes(2);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('cursor did not advance'));

    let n = 0;
    const endless = vi.fn(async () => ({ liveId: LIVE, lines: [], nextFrom: ++n }));
    await loadReplayChat(LIVE, KEY, { fetchPage: endless, open: openLiveChatMessage });
    expect(endless).toHaveBeenCalledTimes(REPLAY_CHAT_MAX_PAGES);
  });

  it('lets a failing page throw: no chat rather than half of it', async () => {
    await expect(
      loadReplayChat(LIVE, KEY, {
        fetchPage: async () => {
          throw new Error('boom');
        },
        open: openLiveChatMessage,
      })
    ).rejects.toThrow('boom');
  });
});

describe('replayChatWindow', () => {
  const lines = Array.from({ length: 20 }, (_, i) => line(i + 1));

  it('is the last lines at or before the moment, oldest first, bounded', () => {
    expect(replayChatWindow(lines, 10_000).map((l) => l.text)).toEqual(
      ['t5', 't6', 't7', 't8', 't9', 't10'].slice(-REPLAY_CHAT_VISIBLE)
    );
    expect(replayChatWindow(lines, 2_500).map((l) => l.text)).toEqual(['t1', 't2']);
    expect(replayChatWindow(lines, 999)).toEqual([]);
  });

  it('draws nothing while the position is unknown, and for an empty chat', () => {
    expect(replayChatWindow(lines, null)).toEqual([]);
    expect(replayChatWindow([], 5_000)).toEqual([]);
  });

  it('a seek redraws deterministically: the answer depends on the moment alone, forward or back', () => {
    const at = (ms: number) => replayChatWindow(lines, ms).map((l) => l.id);
    const direct = at(8_000);
    // Walk forward past it, then back, then jump: always the same lines for the same moment.
    at(19_000);
    expect(at(8_000)).toEqual(direct);
    at(0);
    expect(at(8_000)).toEqual(direct);
    expect(at(8_000)).not.toEqual(at(14_000));
  });

  it('includes a line exactly at the moment and keeps simultaneous lines in order', () => {
    const tied: ReplayChatLine[] = [
      { id: 'a', authorId: ALICE, text: 'a', atMs: 1000 },
      { id: 'b', authorId: ALICE, text: 'b', atMs: 1000 },
    ];
    expect(replayChatWindow(tied, 1000).map((l) => l.id)).toEqual(['a', 'b']);
  });
});
