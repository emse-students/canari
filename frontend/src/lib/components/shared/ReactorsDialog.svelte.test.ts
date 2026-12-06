// @vitest-environment happy-dom
/**
 * THE "WHO REACTED" DIALOG: tabs with counts, the reader's own reaction first and removable, a blocked
 * person never listed, tabs and Escape by keyboard, a bounded first page.
 *
 * Names are invented. The blocks come from a mocked `listBlockedUsers` (the real ledger runs on top),
 * the follow chip and the avatar are stubbed because they ask the network, and the modal's entrance
 * animation is zeroed (happy-dom aborts it noisily).
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount, type ComponentProps } from 'svelte';
import ReactorsDialog from './ReactorsDialog.svelte';
import { initHistoryOverlayStack } from '$lib/utils/historyOverlayStack';
import { REACTORS_PAGE_SIZE, type ReactorGroup } from '$lib/utils/reactors';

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

const groups: ReactorGroup[] = [
  { key: 'like', emoji: '👍', label: 'like', userIds: ['ada', 'blocked-1', 'me', 'bob'] },
  { key: 'love', emoji: '❤️', label: 'love', userIds: ['cleo'] },
];

let stop: (() => void) | undefined;
const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  stop?.();
  stop = undefined;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function settle() {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
}

async function open(props: Partial<ComponentProps<typeof ReactorsDialog>> = {}) {
  stop = initHistoryOverlayStack();
  vi.spyOn(history, 'back').mockImplementation(() => {});
  const onClose = vi.fn();
  const onRemove = vi.fn();
  const app = mount(ReactorsDialog, {
    target: document.body,
    props: { open: true, groups, currentUserId: 'me', onClose, onRemove, ...props },
  });
  mounted.push(() => unmount(app, { outro: false }));
  await settle();
  return { onClose, onRemove };
}

const tabs = () => [...document.body.querySelectorAll<HTMLElement>('[role="tab"]')];
const names = () =>
  [...document.body.querySelectorAll('[role="tabpanel"] li a span span:first-child')].map((n) =>
    n.textContent!.trim()
  );

describe('ReactorsDialog', () => {
  it('draws All plus one tab per reaction, with counts that leave the blocked account out', async () => {
    await open();
    expect(tabs().map((t) => t.textContent!.replace(/\s+/g, ' ').trim())).toEqual([
      'Tous 4',
      '👍 3',
      '❤️ 1',
    ]);
  });

  it('lists the reader first, then the others, and never a blocked account', async () => {
    await open();
    expect(names()).toEqual(['Name of me', 'Name of ada', 'Name of bob', 'Name of cleo']);
    expect(document.body.textContent).not.toContain('blocked-1');
  });

  it('opens on the requested reaction and selects its tab', async () => {
    await open({ initialKey: 'love' });
    expect(tabs()[2].getAttribute('aria-selected')).toBe('true');
    expect(names()).toEqual(['Name of cleo']);
  });

  it('offers "Retirer" on the reader own row only, and it removes that reaction', async () => {
    const { onRemove } = await open({ initialKey: 'like' });
    const remove = [...document.body.querySelectorAll('button')].filter(
      (b) => b.textContent!.trim() === 'Retirer'
    );
    expect(remove).toHaveLength(1);
    remove[0].click();
    expect(onRemove).toHaveBeenCalledWith('like');
  });

  it('moves between tabs with the arrow keys and selects them', async () => {
    await open();
    tabs()[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
    );
    await settle();
    expect(tabs()[1].getAttribute('aria-selected')).toBe('true');
    expect(names()).toEqual(['Name of me', 'Name of ada', 'Name of bob']);
  });

  it('is a modal dialog that takes the focus and closes on Escape', async () => {
    // The portal moves the overlay one effect after the trap focuses, and a moved node loses focus
    // (see Modal.focusTrap), so where the trap SENT the focus is what is asserted.
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    const { onClose } = await open();
    const dlg = document.body.querySelector('[role="dialog"]')!;
    expect(dlg.getAttribute('aria-modal')).toBe('true');
    expect(dlg.contains(focus.mock.contexts[0] as Node)).toBe(true);
    dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onClose).toHaveBeenCalled();
  });

  it('draws one page and a "Show more" for the rest', async () => {
    const many: ReactorGroup[] = [
      {
        key: 'like',
        emoji: '👍',
        userIds: Array.from({ length: REACTORS_PAGE_SIZE + 5 }, (_, i) => `u${i}`),
      },
    ];
    await open({ groups: many, currentUserId: null });
    expect(names()).toHaveLength(REACTORS_PAGE_SIZE);
    const more = [...document.body.querySelectorAll('button')].find(
      (b) => b.textContent!.trim() === 'Voir plus'
    )!;
    more.click();
    await settle();
    expect(names()).toHaveLength(REACTORS_PAGE_SIZE + 5);
  });

  it('says nobody reacted when every reactor is blocked', async () => {
    await open({ groups: [{ key: 'like', emoji: '👍', userIds: ['blocked-1'] }] });
    expect(tabs()).toHaveLength(0);
    expect(document.body.textContent).toContain("Personne n'a encore réagi.");
  });
});

describe('ReactorsDialog placement', () => {
  it('is a plain Modal: dimmed backdrop, centred on a wide screen, a bottom sheet on a phone', async () => {
    await open();
    const backdrop = document.querySelector<HTMLElement>('[data-keyboard-aware-overlay]')!;
    expect(backdrop.className).toContain('bg-black/40');
    expect(backdrop.className).toContain('items-end');
    expect(backdrop.className).toContain('sm:items-center');
    expect(backdrop.className).toContain('justify-center');
  });
});
