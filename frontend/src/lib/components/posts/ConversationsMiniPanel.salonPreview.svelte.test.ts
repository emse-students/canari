// @vitest-environment happy-dom
/**
 * The "Discussions" card draws a salon's last message from the copy of its last page this device
 * keeps (F4), from the stored copy with no history request, ONLY while that row is PROVEN to be the salon's current last
 * message (`serverLastMessageId`). A deleted message is never a preview (owner, 2026-12-08).
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';

const STORED = vi.hoisted(() => 'channel_aaaaaaaa-0000-0000-0000-000000000001');
const BARE = vi.hoisted(() => 'channel_aaaaaaaa-0000-0000-0000-000000000002');
const TOMB = vi.hoisted(() => 'channel_aaaaaaaa-0000-0000-0000-000000000003');
const LIVE = vi.hoisted(() => 'channel_aaaaaaaa-0000-0000-0000-000000000004');
const getMessagesPage = vi.hoisted(() => vi.fn());

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/utils/users/displayName', () => ({
  resolveUserDisplayName: vi.fn(async () => null),
  getUserDisplayNameSync: (id: string) => id,
  getUserFirstNameSync: (_id: string, fallback: string) => fallback,
  peekUserDisplayName: () => undefined,
}));
vi.mock('$lib/db', () => ({
  getStorage: async () => ({ getConversations: async () => [], getMessagesPage }),
}));
vi.mock('$lib/stores/user', () => ({ getSavedUserId: () => 'me' }));
vi.mock('$lib/stores/globalChatSingleton.svelte', async () => {
  const { SvelteMap } = await import('svelte/reactivity');
  const conv = (id: string, at: number, extra: Record<string, unknown> = {}) => ({
    id,
    name: 'x',
    contactName: id,
    conversationType: 'channel',
    lifecycle: 'active',
    messages: [],
    unreadCount: 0,
    serverLastMessageAt: at,
    ...extra,
  });
  return {
    globalSession: { userId: 'me', isLoggedIn: true, deviceKeyB64: 'a2V5' },
    globalChannels: {
      channelWorkspaces: [
        {
          id: 'club',
          name: 'Club Demo',
          avatarUserId: 'Club Demo',
          imageMediaId: null,
          channels: [
            { id: STORED, name: 'general' },
            { id: BARE, name: 'bare' },
            { id: TOMB, name: 'tomb' },
            { id: LIVE, name: 'live' },
          ],
        },
      ],
    },
    globalConvs: {
      conversationsRestored: true,
      conversations: new SvelteMap<string, unknown>([
        [STORED, conv(STORED, 4000, { serverLastMessageId: 'm1' })],
        [BARE, conv(BARE, 3000)],
        [TOMB, conv(TOMB, 2000, { serverLastMessageId: 't1' })],
        [
          LIVE,
          conv(LIVE, 1000, {
            serverLastMessageId: 'm1',
            messages: [
              {
                id: 'live1',
                senderId: 'other',
                content: 'from memory',
                timestamp: new Date(1000),
                status: 'sent',
              },
            ],
          }),
        ],
      ]),
    },
  };
});

import ConversationsMiniPanel from './ConversationsMiniPanel.svelte';
import { globalConvs, globalSession } from '$lib/stores/globalChatSingleton.svelte';

const row = (id: string, content: string, extra: Record<string, unknown> = {}) => ({
  id,
  senderId: 'other',
  content,
  timestamp: 1000,
  serverTimestamp: 1000,
  ...extra,
});
const map = () => globalConvs.conversations as unknown as Map<string, Record<string, unknown>>;
const tile = (id: string) => document.querySelector(`[data-conversation-tile="${id}"]`)!;

let mounted: Record<string, unknown> | null = null;
beforeEach(() => {
  map().set(STORED, { ...map().get(STORED)!, serverLastMessageId: 'm1' });
  getMessagesPage.mockReset();
  getMessagesPage.mockImplementation(async (id: string) => {
    if (id === STORED) return [row('m0', 'older'), row('m1', 'see you at the stand')];
    if (id === TOMB) return [row('t1', 'gone', { isDeleted: true })];
    return [];
  });
  (globalSession as { deviceKeyB64: string }).deviceKeyB64 = 'a2V5';
});
afterEach(() => {
  if (mounted) void unmount(mounted);
  mounted = null;
});

const mountAndShow = async () => {
  mounted = mount(ConversationsMiniPanel, { target: document.body });
  await vi.waitFor(async () => {
    await tick();
    expect(tile(STORED).textContent).toContain('see you at the stand');
  });
};

it('shows the stored row proven to be the last, and no line for a salon with none', async () => {
  await mountAndShow();
  expect(tile(BARE).textContent).not.toContain('E2E');
  expect(tile(BARE).textContent).not.toContain('Ouvrir pour lire');
});

it('hides the line at once when the salon last id moves to another row (newer or deleted last)', async () => {
  await mountAndShow();
  // The stored copy was read once and is still in hand: only the live proof hides the line.
  expect(getMessagesPage.mock.calls.filter(([id]) => id === STORED)).toHaveLength(1);
  const current = map().get(STORED)!;
  map().set(STORED, { ...current, serverLastMessageId: 'm-newer' });
  await vi.waitFor(async () => {
    await tick();
    expect(tile(STORED).textContent).not.toContain('see you at the stand');
  });
  expect(getMessagesPage.mock.calls.filter(([id]) => id === STORED)).toHaveLength(1);
});

it('hides the line when a live delete clears the last id, and shows it again when proven', async () => {
  await mountAndShow();
  const { serverLastMessageId: _gone, ...cleared } = map().get(STORED)!;
  map().set(STORED, cleared);
  await vi.waitFor(async () => {
    await tick();
    expect(tile(STORED).textContent).not.toContain('see you at the stand');
  });
  map().set(STORED, { ...cleared, serverLastMessageId: 'm1' });
  await vi.waitFor(async () => {
    await tick();
    expect(tile(STORED).textContent).toContain('see you at the stand');
  });
});

it('never shows a stored tombstone as a preview, even when its id is the proven last', async () => {
  await mountAndShow();
  expect(tile(TOMB).textContent).not.toContain('gone');
});

it('prefers the row in memory over the stored one and does not read the store for it', async () => {
  await mountAndShow();
  expect(tile(LIVE).textContent).toContain('from memory');
  expect(getMessagesPage).not.toHaveBeenCalledWith(LIVE, expect.anything(), expect.anything());
});

it('reads nothing while the device key is not held', async () => {
  (globalSession as { deviceKeyB64: string }).deviceKeyB64 = '';
  mounted = mount(ConversationsMiniPanel, { target: document.body });
  await vi.waitFor(() => expect(tile(STORED)).not.toBeNull());
  await tick();
  expect(getMessagesPage).not.toHaveBeenCalled();
  expect(tile(STORED).textContent).not.toContain('see you at the stand');
});
