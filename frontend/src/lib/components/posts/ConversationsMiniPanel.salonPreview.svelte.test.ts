// @vitest-environment happy-dom
/**
 * The "Discussions" card draws a salon's last message from the copy of its last page this device
 * keeps (F4), with no row in memory and no history request; a salon with no copy shows no line.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';

const STORED = vi.hoisted(() => 'channel_aaaaaaaa-0000-0000-0000-000000000001');
const BARE = vi.hoisted(() => 'channel_aaaaaaaa-0000-0000-0000-000000000002');

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/utils/users/displayName', () => ({
  resolveUserDisplayName: vi.fn(async () => null),
  getUserDisplayNameSync: (id: string) => id,
  getUserFirstNameSync: (_id: string, fallback: string) => fallback,
  peekUserDisplayName: () => undefined,
}));
vi.mock('$lib/db', () => ({
  getStorage: async () => ({
    getConversations: async () => [],
    getMessagesPage: async (id: string) =>
      id === STORED
        ? [
            {
              id: 'm1',
              conversationId: STORED,
              senderId: 'other',
              content: 'see you at the stand',
              timestamp: 2000,
              serverTimestamp: 2000,
            },
          ]
        : [],
  }),
}));
vi.mock('$lib/stores/user', () => ({ getSavedUserId: () => 'me' }));
const conv = vi.hoisted(() => (id: string, at: number) => ({
  id,
  name: 'x',
  contactName: id,
  conversationType: 'channel',
  lifecycle: 'active',
  messages: [],
  unreadCount: 0,
  serverLastMessageAt: at,
}));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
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
        ],
      },
    ],
  },
  globalConvs: {
    conversationsRestored: true,
    conversations: new Map<string, unknown>([
      [STORED, conv(STORED, 2000)],
      [BARE, conv(BARE, 1000)],
    ]),
  },
}));

import ConversationsMiniPanel from './ConversationsMiniPanel.svelte';

let mounted: Record<string, unknown> | null = null;
afterEach(() => {
  if (mounted) void unmount(mounted);
  mounted = null;
});

it('shows the stored last message of a salon, and no line for a salon with no copy', async () => {
  mounted = mount(ConversationsMiniPanel, { target: document.body });
  await vi.waitFor(async () => {
    await tick();
    expect(document.body.textContent).toContain('see you at the stand');
  });
  const bare = document.querySelector(`[data-conversation-tile="${BARE}"]`)!;
  expect(bare).not.toBeNull();
  expect(bare.textContent).not.toContain('E2E');
  expect(bare.textContent).not.toContain('Ouvrir pour lire');
});
