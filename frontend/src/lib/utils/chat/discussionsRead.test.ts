import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage, Conversation } from '$lib/types';
import {
  hasUnreadDiscussions,
  markAllDiscussionsReadLocally,
  saveClearedRows,
  withAllRowsReadLocally,
} from './discussionsRead';
import { hideUnopenable } from './noHolder.svelte';
import { derivedUnreadCount } from './readState';

const ME = 'me';
const msg = (id: string, at: number, extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({
    id,
    senderId: 'peer',
    content: 'x',
    timestamp: new Date(at),
    serverTimestamp: at,
    isOwn: false,
    ...extra,
  }) as ChatMessage;
const convo = (id: string, messages: ChatMessage[], unreadCount: number): Conversation =>
  ({ id, name: id, messages, unreadCount }) as Conversation;

describe('markAllDiscussionsReadLocally', () => {
  it('clears DMs and groups, leaves salons alone, and moves NO read mark (no receipt)', () => {
    const map = new Map<string, Conversation>([
      ['me::peer', convo('me::peer', [msg('a', 1000), msg('b', 2000)], 2)],
      ['group-1', convo('group-1', [msg('c', 3000)], 1)],
      ['channel_s1', convo('channel_s1', [msg('d', 4000)], 5)],
    ]);
    const changed = markAllDiscussionsReadLocally(map, ME, 10_000);
    expect(changed.sort()).toEqual(['group-1', 'me::peer']);
    expect(map.get('me::peer')!.unreadCount).toBe(0);
    expect(map.get('group-1')!.unreadCount).toBe(0);
    expect(map.get('channel_s1')!.unreadCount).toBe(5);
    for (const key of changed) {
      const c = map.get(key)!;
      expect(c.readWatermarks).toBeUndefined();
      expect(c.serverReadWatermarks).toBeUndefined();
      expect(c.localReadSeed).toBeGreaterThan(0);
      expect(derivedUnreadCount(c as never, ME)).toBe(0);
    }
  });

  it('a message arriving after the clear counts as unread again', () => {
    const c = withAllRowsReadLocally(convo('me::peer', [msg('a', 1000)], 1), ME, 5000);
    const later = { ...c, messages: [...c.messages, msg('b', 6000)] };
    expect(derivedUnreadCount(later as never, ME)).toBe(1);
  });

  it('does not cover an undated row the server has not reached (a fast author clock)', () => {
    const undated = msg('u', 9000, { serverTimestamp: undefined });
    const c = convo('me::peer', [undated], 1);
    expect(withAllRowsReadLocally(c, ME, 5000).unreadCount).toBe(1);
    expect(withAllRowsReadLocally(c, ME, 9500).unreadCount).toBe(0);
  });

  it('returns the same row when nothing is counted', () => {
    const c = convo('me::peer', [msg('a', 1000)], 0);
    expect(withAllRowsReadLocally(c, ME, 5000)).toBe(c);
  });
});

describe('hasUnreadDiscussions', () => {
  const has = (entries: [string, Conversation][]) => hasUnreadDiscussions(new Map(entries), ME);

  it('is true only for a non-salon row with a count', () => {
    expect(has([['channel_s', convo('channel_s', [], 3)]])).toBe(false);
    expect(has([['me::p', convo('me::p', [], 0)]])).toBe(false);
    expect(has([['me::p', convo('me::p', [msg('a', 1000)], 2)]])).toBe(true);
  });

  it('is false when the only count is one the clear would leave (undated row ahead of the clock)', () => {
    const undated = msg('u', 9_000_000_000_000, { serverTimestamp: undefined });
    const c = convo('me::p', [undated], 1);
    expect(has([['me::p', c]])).toBe(false);
    const map = new Map([['me::p', c]]);
    expect(markAllDiscussionsReadLocally(map, ME, 5000)).toEqual([]);
  });

  it('is false for a row the list hides', () => {
    hideUnopenable(ME, 'me::gone');
    const c = { ...convo('me::gone', [msg('a', 1000)], 2), lifecycle: 'removed' } as Conversation;
    expect(has([['me::gone', c]])).toBe(false);
    const map = new Map([['me::gone', c]]);
    expect(markAllDiscussionsReadLocally(map, ME, 5000)).toEqual([]);
    expect(c.unreadCount).toBe(2);
  });

  it('lowercases the user id like the rest of the read state', () => {
    const c = convo('me::p', [msg('a', 1000, { senderId: 'Peer' })], 1);
    expect(markAllDiscussionsReadLocally(new Map([['me::p', c]]), 'ME', 5000)).toEqual(['me::p']);
  });
});

describe('saveClearedRows', () => {
  it('a failing row does not stop the others and raises exactly one toast', async () => {
    const saved: string[] = [];
    const save = vi.fn(async (key: string) => {
      if (key === 'b' || key === 'd') throw new Error('disk full');
      saved.push(key);
    });
    const onFailed = vi.fn();
    const failed = await saveClearedRows(['a', 'b', 'c', 'd', 'e'], save, onFailed);
    expect(failed).toBe(2);
    expect(saved).toEqual(['a', 'c', 'e']);
    expect(save).toHaveBeenCalledTimes(5);
    expect(onFailed).toHaveBeenCalledTimes(1);
  });

  it('says nothing when every row saved', async () => {
    const onFailed = vi.fn();
    expect(await saveClearedRows(['a', 'b'], async () => {}, onFailed)).toBe(0);
    expect(onFailed).not.toHaveBeenCalled();
  });
});
