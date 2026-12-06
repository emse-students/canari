// @vitest-environment happy-dom
/**
 * THE HOVER PREVIEW: a few names and "et N autres", a blocked account in neither, and the badge
 * stays a plain toggle. The dialog behind it is `ReactorsDialog.svelte.test.ts`'s.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import MessageReactions from '$lib/components/messages/MessageReactions.svelte';
import { HOVER_INTENT_MS } from '$lib/actions/reactorsTrigger';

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

async function restOnBadge(userIds: string[]) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MessageReactions, {
    target,
    props: { groupedReactions: { '👍': userIds }, currentUserId: 'me' },
  });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
  const badge = target.querySelector('button')!;
  badge.getBoundingClientRect = () =>
    ({ left: 40, right: 80, top: 300, bottom: 328, width: 40, height: 28 }) as DOMRect;
  vi.useFakeTimers();
  badge.dispatchEvent(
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

describe('the hover preview', () => {
  it('names three people and counts the rest, the blocked account in neither', async () => {
    const lines = await restOnBadge(['blocked-1', 'a', 'b', 'c', 'd', 'e']);
    expect(lines).toEqual(['Name of a', 'Name of b', 'Name of c', 'et 2 autres']);
    expect(document.body.textContent).not.toContain('blocked-1');
  });

  it('names the reader "Vous" and leads with them', async () => {
    const lines = await restOnBadge(['a', 'me']);
    expect(lines).toEqual(['Vous', 'Name of a']);
  });

  it('draws no "and others" line when everyone fits', async () => {
    const lines = await restOnBadge(['a', 'b']);
    expect(lines).toEqual(['Name of a', 'Name of b']);
  });
});

describe('the host closing and focus', () => {
  it('clears its pending grace close when it is destroyed', async () => {
    const { default: ReactorsHost } = await import('./ReactorsHost.svelte');
    vi.useFakeTimers();
    const base = vi.getTimerCount();
    const host = mount(ReactorsHost, {
      target: document.body,
      props: { groups: [{ key: 'k', emoji: '👍', userIds: ['a'] }] },
    }) as { show: (k: string, b: HTMLElement, s: 'rest') => void; hidePreview: () => void };
    flushSync();
    host.show('k', document.createElement('button'), 'rest');
    host.hidePreview();
    expect(vi.getTimerCount()).toBe(base + 1);
    unmount(host, { outro: false });
    expect(vi.getTimerCount()).toBe(base);
  });

  it('puts the focus back on the badge when a dialog opened from the preview closes', async () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const app = mount(MessageReactions, {
      target,
      props: { groupedReactions: { '👍': ['a', 'b'] }, currentUserId: 'me' },
    });
    mounted.push(() => unmount(app, { outro: false }));
    flushSync();
    const badge = target.querySelector('button')!;
    badge.getBoundingClientRect = () =>
      ({ left: 40, right: 80, top: 300, bottom: 328, width: 40, height: 28 }) as DOMRect;
    vi.useFakeTimers();
    badge.dispatchEvent(Object.assign(new Event('pointerenter'), { pointerType: 'mouse' }));
    await vi.advanceTimersByTimeAsync(HOVER_INTENT_MS + 50);
    for (let i = 0; i < 4; i++) {
      await Promise.resolve();
      await tick();
    }
    flushSync();
    const preview = document.body.querySelector<HTMLElement>('[role="tooltip"]')!;
    preview.click();
    await vi.advanceTimersByTimeAsync(10);
    flushSync();
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(document.activeElement).not.toBe(badge);

    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    for (let i = 0; i < 4; i++) {
      await Promise.resolve();
      await tick();
    }
    flushSync();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(badge);
  });
});
