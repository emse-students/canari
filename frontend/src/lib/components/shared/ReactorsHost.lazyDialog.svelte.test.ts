// @vitest-environment happy-dom
/**
 * A CLOSED DIALOG IS NOT MOUNTED. Every bubble and every post card carries a reactors host; a `Modal`
 * instance per host is a closed overlay per bubble, which `MessageBubble.overlaysOnIntent` forbids
 * (a long conversation must stay cheap). The dialog exists only once a hold or Shift+Enter asks.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import MessageReactions from '$lib/components/messages/MessageReactions.svelte';
import ReactionsDisplay from '$lib/components/posts/ReactionsDisplay.svelte';

const mounts = vi.hoisted(() => [] as string[]);
vi.mock('$lib/components/shared/Modal.svelte', () => ({
  default: () => void mounts.push('modal'),
}));
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: (id: string) => id,
  resolveUserDisplayName: (id: string) => Promise.resolve(id),
}));
vi.mock('$lib/users/blocks', () => ({
  listBlockedUsers: () => Promise.resolve([]),
  onBlocksChanged: () => () => {},
}));

const done: (() => void)[] = [];
afterEach(() => {
  while (done.length) done.pop()!();
  mounts.length = 0;
  document.body.innerHTML = '';
});

function shiftEnter(badge: HTMLElement) {
  badge.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })
  );
  flushSync();
}

describe('the reactors dialog is lazy', () => {
  it('a chat message mounts no modal until asked', () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const app = mount(MessageReactions, {
      target,
      props: { groupedReactions: { '👍': ['a'] }, currentUserId: 'me' },
    });
    done.push(() => unmount(app, { outro: false }));
    flushSync();
    expect(mounts).toEqual([]);
    shiftEnter(target.querySelector('button')!);
    expect(mounts).toEqual(['modal']);
  });

  it('a post mounts no modal until asked', () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const app = mount(ReactionsDisplay, {
      target,
      props: {
        reactionCounts: { like: 1 },
        reactions: { a: 'like' },
        userReaction: null,
        reactionList: [{ type: 'like', emoji: '👍' }],
        onReactionClick: () => {},
      },
    });
    done.push(() => unmount(app, { outro: false }));
    flushSync();
    expect(mounts).toEqual([]);
    shiftEnter(target.querySelector('button')!);
    expect(mounts).toEqual(['modal']);
  });
});
