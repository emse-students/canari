// @vitest-environment happy-dom
/**
 * The "Discussions" card lists recent SALONS beside the conversations (owner, 2026-12-05): one list,
 * one order, the community's avatar and name on a salon row, a muted salon absent, a tap opening the
 * salon under /communities.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';

const GENERAL = vi.hoisted(() => 'channel_aaaaaaaa-0000-0000-0000-000000000001');
const MUTED = vi.hoisted(() => 'channel_aaaaaaaa-0000-0000-0000-000000000002');
const GROUP = vi.hoisted(() => '11111111-1111-4111-8111-111111111111');

const goto = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$lib/utils/users/displayName', () => ({
  resolveUserDisplayName: vi.fn(async () => null),
  getUserDisplayNameSync: (id: string) => id,
  getUserFirstNameSync: (_id: string, fallback: string) => fallback,
  peekUserDisplayName: () => undefined,
}));
vi.mock('$lib/db', () => ({ getStorage: async () => ({ getConversations: async () => [] }) }));
vi.mock('$lib/stores/user', () => ({ getSavedUserId: () => 'me' }));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: { userId: 'me', isLoggedIn: true },
  globalChannels: {
    channelWorkspaces: [
      {
        id: 'club',
        name: 'Club Demo',
        avatarUserId: 'Club Demo',
        imageMediaId: null,
        channels: [
          { id: GENERAL, name: 'general' },
          { id: MUTED, name: 'noisy' },
        ],
      },
    ],
  },
  globalConvs: {
    conversationsRestored: true,
    conversations: new Map<string, unknown>([
      [
        GROUP,
        {
          id: GROUP,
          name: 'Team',
          contactName: GROUP,
          conversationType: 'group',
          lifecycle: 'active',
          messages: [],
          serverLastMessageAt: 1000,
        },
      ],
      [
        GENERAL,
        {
          id: GENERAL,
          name: 'general',
          contactName: GENERAL,
          conversationType: 'channel',
          lifecycle: 'active',
          messages: [],
          unreadCount: 0,
          serverLastMessageAt: 2000,
        },
      ],
      [
        MUTED,
        {
          id: MUTED,
          name: 'noisy',
          contactName: MUTED,
          conversationType: 'channel',
          lifecycle: 'active',
          messages: [],
          unreadCount: 0,
          serverLastMessageAt: 3000,
        },
      ],
    ]),
  },
}));

import ConversationsMiniPanel from './ConversationsMiniPanel.svelte';
import { noteSalonNotificationLevel, resetSalonUnread } from '$lib/utils/chat/salonUnread';
import { m } from '$lib/paraglide/messages';

let mounted: Record<string, unknown> | null = null;

beforeEach(() => {
  resetSalonUnread();
  goto.mockClear();
  sessionStorage.clear();
});
afterEach(() => {
  if (mounted) void unmount(mounted);
  mounted = null;
});

it('mixes a recent salon among the conversations, newest first, and omits a muted one', async () => {
  noteSalonNotificationLevel(MUTED, 'none');
  mounted = mount(ConversationsMiniPanel, { target: document.body });
  await vi.waitFor(async () => {
    await tick();
    expect(document.querySelectorAll('[data-conversation-tile]')).toHaveLength(2);
  });
  const ids = [...document.querySelectorAll('[data-conversation-tile]')].map((e) =>
    e.getAttribute('data-conversation-tile')
  );
  expect(ids).toEqual([GENERAL, GROUP]);
  const title = m.post_conversations_salon_title({ salon: 'general', community: 'Club Demo' });
  expect(document.body.textContent).toContain(title);
  expect(document.body.textContent).toContain(m.post_conversations_salon_preview_unloaded());
  expect(document.body.textContent).not.toContain('noisy');
});

it('opens the salon under /communities on a tap', async () => {
  noteSalonNotificationLevel(MUTED, 'none');
  mounted = mount(ConversationsMiniPanel, { target: document.body });
  await vi.waitFor(() =>
    expect(document.querySelector(`[data-conversation-tile="${GENERAL}"]`)).not.toBeNull()
  );
  (document.querySelector(`[data-conversation-tile="${GENERAL}"]`) as HTMLElement).click();
  expect(goto).toHaveBeenCalledWith(expect.stringContaining('/communities'));
});
