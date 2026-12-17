// @vitest-environment happy-dom
/**
 * THE LIKERS OF A COMMENT: resting on the heart names who liked it (a blocked account is not listed;
 * the count stays the server's total, as a post's badge does), a hold or Shift+Enter opens the list
 * and swallows the like, and a comment nobody liked opens nothing and still likes.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import CommentLikeButton from './CommentLikeButton.svelte';
import { HOVER_INTENT_MS, LONG_PRESS_MS } from '$lib/actions/reactorsTrigger';

vi.mock('$lib/users/blocks', () => ({
  listBlockedUsers: () => Promise.resolve([{ userId: 'blocked-1' }]),
  onBlocksChanged: () => () => {},
}));
vi.mock('$lib/components/follows/FollowChip.svelte', () => ({ default: () => {} }));
vi.mock('$lib/components/shared/Avatar.svelte', () => ({ default: () => {} }));
vi.mock('svelte/transition', () => ({ fly: () => ({ duration: 0 }) }));
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: (id: string) => id,
  resolveUserDisplayName: (id: string) => Promise.resolve(`Name of ${id}`),
}));

const mounted: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function heart(likerIds: string[], onLike = vi.fn()) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(CommentLikeButton, {
    target,
    props: { liked: false, count: likerIds.length, onLike, likerIds, currentUserId: 'me' },
  });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
  const button = target.querySelector('button')!;
  button.getBoundingClientRect = () =>
    ({ left: 40, right: 80, top: 300, bottom: 328, width: 40, height: 28 }) as DOMRect;
  return { button, onLike };
}

async function rest(button: HTMLElement) {
  vi.useFakeTimers();
  button.dispatchEvent(
    Object.assign(new Event('pointerenter'), { pointerType: 'mouse', button: 0 })
  );
  await vi.advanceTimersByTimeAsync(HOVER_INTENT_MS + 50);
  for (let i = 0; i < 4; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
  return [...document.body.querySelectorAll('[role="tooltip"] li')].map((li) =>
    li.textContent!.trim()
  );
}

describe('the likers of a comment', () => {
  it('names the likers on a rest, the blocked account not listed (the count is the total)', async () => {
    const { button } = heart(['blocked-1', 'a', 'b']);
    expect(await rest(button)).toEqual(['Name of a', 'Name of b']);
  });

  it('opens nothing for a comment nobody liked', async () => {
    const { button } = heart([]);
    expect(await rest(button)).toEqual([]);
  });

  const touch = (type: string) =>
    Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      pointerType: 'touch',
      button: 0,
      clientX: 0,
      clientY: 0,
    });

  async function hold(button: HTMLElement) {
    vi.useFakeTimers();
    button.dispatchEvent(touch('pointerdown'));
    await vi.advanceTimersByTimeAsync(LONG_PRESS_MS + 20);
    button.dispatchEvent(touch('pointerup'));
    button.dispatchEvent(new Event('click', { bubbles: true, cancelable: true }));
    for (let i = 0; i < 4; i++) {
      await Promise.resolve();
      await tick();
    }
    flushSync();
  }

  it('a hold opens the list and the click that ends it does NOT like', async () => {
    const { button, onLike } = heart(['a', 'b']);
    await hold(button);
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(onLike).not.toHaveBeenCalled();
  });

  it('a hold on a comment nobody liked opens nothing and still likes', async () => {
    const { button, onLike } = heart([]);
    await hold(button);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(onLike).toHaveBeenCalledTimes(1);
  });

  it('Shift+Enter opens the list; the key keeps its meaning when nobody liked', async () => {
    const withLikers = heart(['a']);
    const key = () =>
      new KeyboardEvent('keydown', {
        key: 'Enter',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
    const e1 = key();
    withLikers.button.dispatchEvent(e1);
    await tick();
    flushSync();
    expect(e1.defaultPrevented).toBe(true);
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(withLikers.button.getAttribute('aria-keyshortcuts')).toBe('Shift+Enter');

    const empty = heart([]);
    const e2 = key();
    empty.button.dispatchEvent(e2);
    expect(e2.defaultPrevented).toBe(false);
    expect(empty.button.hasAttribute('aria-keyshortcuts')).toBe(false);
  });

  it('a tap still only likes', () => {
    const { button, onLike } = heart(['a']);
    button.click();
    expect(onLike).toHaveBeenCalledTimes(1);
  });
});
