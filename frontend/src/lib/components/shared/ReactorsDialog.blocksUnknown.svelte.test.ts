// @vitest-environment happy-dom
/**
 * NOBODY IS LISTED BEFORE THE BLOCKS ARE KNOWN - in the dialog or in the preview - and a failed read
 * is a state of its own, with a retry that is a tap (never a timer). "Is blocked" cannot be answered
 * until `listBlockedUsers` has, so a blocked person must not flash while it is out.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import ReactorsDialog from './ReactorsDialog.svelte';
import MessageReactions from '$lib/components/messages/MessageReactions.svelte';
import { resetFollowState } from '$lib/follows/followState.svelte';
import { initHistoryOverlayStack } from '$lib/utils/historyOverlayStack';
import { HOVER_INTENT_MS } from '$lib/actions/reactorsTrigger';

const blocks = vi.hoisted(() => ({
  settle: null as null | ((v: { userId: string }[] | Error) => void),
  calls: 0,
}));
vi.mock('$lib/users/blocks', () => ({
  listBlockedUsers: () => {
    blocks.calls++;
    return new Promise((resolve, reject) => {
      blocks.settle = (v) => (v instanceof Error ? reject(v) : resolve(v));
    });
  },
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
let stop: (() => void) | undefined;
beforeEach(() => {
  resetFollowState();
  blocks.settle = null;
  blocks.calls = 0;
});
afterEach(() => {
  vi.useRealTimers();
  while (mounted.length) mounted.pop()!();
  stop?.();
  stop = undefined;
  document.body.innerHTML = '';
});

async function settle() {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
}

const groups = [{ key: 'like', emoji: '👍', userIds: ['ada', 'blocked-1'] }];
const names = () =>
  [...document.body.querySelectorAll('[role="tabpanel"] li')].map((n) => n.textContent!.trim());

async function openDialog() {
  stop = initHistoryOverlayStack();
  vi.spyOn(history, 'back').mockImplementation(() => {});
  const app = mount(ReactorsDialog, {
    target: document.body,
    props: { open: true, groups, currentUserId: 'me', onClose: () => {} },
  });
  mounted.push(() => unmount(app, { outro: false }));
  await settle();
}

describe('the dialog while the blocks are unknown', () => {
  it('lists nobody until they are read, then lists the others', async () => {
    await openDialog();
    expect(names()).toEqual([]);
    expect(document.body.textContent).not.toContain('Name of ada');
    expect(document.body.textContent).toContain('Chargement');

    blocks.settle!([{ userId: 'blocked-1' }]);
    await settle();
    expect(names().join(' ')).toContain('Name of ada');
    expect(document.body.textContent).not.toContain('blocked-1');
  });

  it('says it could not load, lists nobody, and a tap on Réessayer reads the blocks again', async () => {
    await openDialog();
    blocks.settle!(new Error('down'));
    await settle();
    expect(document.body.textContent).toContain('Impossible de charger la liste.');
    expect(names()).toEqual([]);
    expect(blocks.calls).toBe(1);

    const retry = [...document.body.querySelectorAll('button')].find(
      (b) => b.textContent!.trim() === 'Réessayer'
    )!;
    retry.click();
    await settle();
    // The retry is the tap's: exactly one more read, with nothing listed while it is out.
    expect(blocks.calls).toBe(2);
    expect(names()).toEqual([]);
    expect(document.body.textContent).not.toContain('Impossible de charger');

    blocks.settle!([]);
    await settle();
    expect(names().join(' ')).toContain('Name of ada');
  });
});

describe('the preview while the blocks are unknown', () => {
  it('names nobody until they are read', async () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const app = mount(MessageReactions, {
      target,
      props: { groupedReactions: { '👍': ['ada', 'blocked-1'] }, currentUserId: 'me' },
    });
    mounted.push(() => unmount(app, { outro: false }));
    flushSync();
    const badge = target.querySelector('button')!;
    badge.getBoundingClientRect = () =>
      ({ left: 40, right: 80, top: 300, bottom: 328, width: 40, height: 28 }) as DOMRect;
    vi.useFakeTimers();
    badge.dispatchEvent(Object.assign(new Event('pointerenter'), { pointerType: 'mouse' }));
    await vi.advanceTimersByTimeAsync(HOVER_INTENT_MS + 50);
    flushSync();
    expect(document.body.querySelector('[role="tooltip"]')).toBeNull();

    blocks.settle!([{ userId: 'blocked-1' }]);
    await vi.advanceTimersByTimeAsync(10);
    for (let i = 0; i < 4; i++) {
      await Promise.resolve();
      await tick();
    }
    flushSync();
    const lines = [...document.body.querySelectorAll('[role="tooltip"] li')].map((l) =>
      l.textContent!.trim()
    );
    expect(lines).toEqual(['Name of ada']);
  });
});
