/**
 * The reactions the screen draws are keyed like the stored row, by conversation and message id: two
 * conversations holding the same id never share an entry, and a moved thread carries its own.
 */
import { describe, expect, it } from 'vitest';
import type { MessageReaction } from '$lib/types';
import { ReactionsByConversation } from './reactionsByConversation';

const r = (userId: string, emoji: string, at: number): MessageReaction => ({ userId, emoji, at });

describe('ReactionsByConversation', () => {
  it('holds one entry per conversation for the same message id', () => {
    const store = new ReactionsByConversation();
    store.set('conv-a', 'm1', [r('alice', 'x', 1)]);
    store.set('conv-b', 'm1', [r('bob', 'y', 2)]);
    expect(store.get('conv-a', 'm1')).toEqual([r('alice', 'x', 1)]);
    expect(store.get('conv-b', 'm1')).toEqual([r('bob', 'y', 2)]);
    expect(store.of('conv-a').get('m1')).toEqual([r('alice', 'x', 1)]);
    store.of('conv-a').delete('m1');
    expect(store.has('conv-a', 'm1')).toBe(false);
    expect(store.has('conv-b', 'm1')).toBe(true);
  });

  it('reads a conversation in any case as the stored key does (lowercased)', () => {
    const store = new ReactionsByConversation();
    store.set('Conv-A', 'm1', [r('alice', 'x', 1)]);
    expect(store.get('conv-a', 'm1')).toEqual([r('alice', 'x', 1)]);
  });

  it('a move carries only the named messages, and unites what the destination already held', () => {
    const store = new ReactionsByConversation();
    store.set('old', 'm1', [r('alice', 'x', 1)]);
    store.set('old', 'm2', [r('alice', 'y', 1)]);
    store.set('new', 'm1', [r('bob', 'z', 2)]);
    expect(store.move('old', 'new', ['m1', 'm3'])).toBe(1);
    expect(store.has('old', 'm1')).toBe(false);
    expect(store.get('old', 'm2')).toEqual([r('alice', 'y', 1)]);
    expect((store.get('new', 'm1') ?? []).map((x) => x.emoji).sort()).toEqual(['x', 'z']);
    expect(store.move('old', 'new', ['m1'])).toBe(0);
  });

  it('an older copy never erases a reaction memory holds - set joins, pair by pair', () => {
    // The 1.8.5 report: a catch-up applied Y's thumb in memory while its stored write was held, and
    // the boot restore's reload then assigned the stored row (X's alone) - Y's thumb vanished.
    const store = new ReactionsByConversation();
    store.set('conv', 'm1', [r('x', '+1', 10), r('y', '+1', 20)]);
    store.set('conv', 'm1', [r('x', '+1', 10)]);
    expect(store.get('conv', 'm1')).toEqual([r('x', '+1', 10), r('y', '+1', 20)]);
  });

  it('a newer state of a pair still wins, a removal included', () => {
    const store = new ReactionsByConversation();
    store.set('conv', 'm1', [r('x', '+1', 10)]);
    store.set('conv', 'm1', [{ ...r('x', '+1', 30), removed: true }, r('y', 'z', 5)]);
    expect(store.get('conv', 'm1')).toEqual([
      { ...r('x', '+1', 30), removed: true },
      r('y', 'z', 5),
    ]);
    // An older placement does not bring the removed pair back.
    store.set('conv', 'm1', [r('x', '+1', 20)]);
    expect(store.get('conv', 'm1')?.[0]).toEqual({ ...r('x', '+1', 30), removed: true });
  });
});
