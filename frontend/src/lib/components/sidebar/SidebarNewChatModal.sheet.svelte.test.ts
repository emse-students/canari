// @vitest-environment happy-dom
/**
 * "NOUVELLE DISCUSSION" ON A PHONE IS THE SHARED BOTTOM SHEET (owner, 2026-12-17, UI-homogeneity
 * programme): the `CommentsDrawer` the comments use - a handle, a drag down to close, the system Back
 * through its history entry - not a full page only its X could close. A larger screen keeps its dialog.
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import SidebarNewChatModal from './SidebarNewChatModal.svelte';
import { pushHistoryOverlay } from '$lib/utils/historyOverlayStack';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';

afterAll(adoptTransitionAnimations());

vi.mock('$lib/utils/historyOverlayStack', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/historyOverlayStack')>()),
  pushHistoryOverlay: vi.fn(),
  releaseHistoryOverlay: vi.fn(),
  closeHistoryOverlayFromUi: vi.fn((close: () => void) => close()),
}));
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: (id: string) => `User ${id}`,
  getUserFirstNameSync: (_id: string, fallback: string) => fallback,
  resolveUserDisplayName: async (id: string) => `User ${id}`,
  seedUserDisplayName: () => {},
}));
vi.mock('$lib/utils/userAvatarCache', () => ({
  resolveUserAvatarDisplay: async () => ({ kind: 'none' as const }),
  releaseUserAvatarDisplay: () => {},
}));

const mounted: (() => void)[] = [];

/** A phone (every query answers yes, reduced motion included) or a wide screen (every one no). */
function stubScreen(phone: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: phone,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  }));
}

beforeEach(() => {
  vi.mocked(pushHistoryOverlay).mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => {}))
  );
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(onClose: () => void) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const instance = mount(SidebarNewChatModal, {
    target,
    props: {
      open: true,
      currentUserId: 'me',
      initialMembers: [{ id: 'u1', name: 'Ada' }],
      onClose,
      onStartDirect: () => {},
      onCreateGroup: () => {},
    },
  });
  mounted.push(() => void unmount(instance));
  flushSync();
  await tick();
}

const q = (selector: string) => document.body.querySelector<HTMLElement>(selector);

it('opens in the shared bottom sheet on a phone, with its handle, its action and a history entry', async () => {
  stubScreen(true);
  await open(() => {});

  const sheet = q('[data-comments-drawer-sheet]')!;
  expect(sheet).not.toBeNull();
  expect(q('[data-comments-drawer-handle]')).not.toBeNull();
  expect(sheet.textContent).toContain('Nouvelle discussion');
  // The chips and the one action both live in the sheet.
  expect(sheet.querySelector('[data-testid="new-chat-chips"]')?.textContent).toContain('Ada');
  expect(sheet.querySelector('[data-testid="new-chat-proceed"]')).not.toBeNull();
  expect(pushHistoryOverlay).toHaveBeenCalledTimes(1);
});

it('closes on a swipe down from the handle', async () => {
  stubScreen(true);
  const onClose = vi.fn();
  await open(onClose);

  const handle = q('[data-comments-drawer-handle]')!;
  const at = (type: string, y: number) =>
    handle.dispatchEvent(
      Object.assign(new MouseEvent(type, { bubbles: true, clientX: 10, clientY: y }), {
        pointerId: 1,
      })
    );
  at('pointerdown', 100);
  at('pointermove', 300);
  at('pointerup', 500);

  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1), { timeout: 2000 });
});

it('closes on the system Back, through its history entry', async () => {
  stubScreen(true);
  const onClose = vi.fn();
  await open(onClose);

  const closeEntry = vi.mocked(pushHistoryOverlay).mock.calls[0]![0] as (reason?: string) => void;
  closeEntry('back');

  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1), { timeout: 2000 });
});

it('keeps the centred dialog on a wide screen, with no sheet', async () => {
  stubScreen(false);
  await open(() => {});

  expect(q('[data-comments-drawer-sheet]')).toBeNull();
  expect(q('[role="dialog"]')).not.toBeNull();
  expect(q('[data-testid="new-chat-proceed"]')).not.toBeNull();
});
