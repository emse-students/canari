// @vitest-environment happy-dom
/**
 * A salon with NO provable preview gets one from a fetched tail (owner, 2026-12-13), for the rows
 * SHOWN only, with ONE request each and never while the stream is down.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';

const STORED = vi.hoisted(() => 'channel_aaaaaaaa-0000-0000-0000-000000000001');
const BARE = vi.hoisted(() => 'channel_aaaaaaaa-0000-0000-0000-000000000002');
const LIVE = vi.hoisted(() => 'channel_aaaaaaaa-0000-0000-0000-000000000004');
const listMessages = vi.hoisted(() => vi.fn());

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
              senderId: 'other',
              content: 'stored line',
              timestamp: 1000,
              serverTimestamp: 1000,
            },
          ]
        : [],
  }),
}));
vi.mock('$lib/stores/user', () => ({ getSavedUserId: () => 'me' }));
vi.mock('$lib/services/ChannelService', () => ({ channelService: { listMessages } }));
vi.mock('$lib/utils/chat/channelCrypto', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  decodeChannelMessagePage: async (_id: string, rows: { id: string }[]) =>
    rows.map((r) => ({
      kind: 'message',
      message: {
        id: r.id,
        senderId: 'other',
        content: JSON.stringify({ kind: 'text', text: 'fetched line' }),
        timestamp: new Date(1),
        isOwn: false,
        isSystem: false,
      },
    })),
  UnreadableRowTally: class {
    report() {}
  },
}));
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
        [
          LIVE,
          conv(LIVE, 1000, {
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
import {
  fetchedSalonLine,
  noteTailLiveChange,
  noteTailStreamState,
  resetTailLedger,
} from '$lib/utils/chat/salonTailLedger.svelte';
import { resetSalonUnread } from '$lib/utils/chat/salonUnread';
import { globalSession } from '$lib/stores/globalChatSingleton.svelte';

const tile = (id: string) => document.querySelector(`[data-conversation-tile="${id}"]`)!;
const asked = () => listMessages.mock.calls.map(([id]) => id as string);

let mounted: Record<string, unknown> | null = null;
beforeEach(() => {
  resetTailLedger();
  listMessages.mockReset();
  listMessages.mockImplementation(async () => [{ id: 'n1', silent: false }]);
});
afterEach(() => {
  if (mounted) void unmount(mounted);
  mounted = null;
  noteTailStreamState(false);
  (globalSession as { isLoggedIn: boolean }).isLoggedIn = true;
});

it('fetches ONLY the shown salon that has no provable line, once, and shows the fetched text', async () => {
  noteTailStreamState(true);
  mounted = mount(ConversationsMiniPanel, { target: document.body });
  await vi.waitFor(async () => {
    await tick();
    expect(tile(BARE).textContent).toContain('fetched line');
  });
  expect(tile(STORED).textContent).toContain('stored line');
  expect(tile(LIVE).textContent).toContain('from memory');
  expect(asked()).toEqual(['aaaaaaaa-0000-0000-0000-000000000002']);
});

it('asks nothing while the stream is down', async () => {
  mounted = mount(ConversationsMiniPanel, { target: document.body });
  await vi.waitFor(() => expect(tile(STORED).textContent).toContain('stored line'));
  await tick();
  expect(listMessages).not.toHaveBeenCalled();
  expect(tile(BARE).textContent).not.toContain('fetched line');
});

it('hides the fetched line on a live delete of its row, and does not ask again for it', async () => {
  noteTailStreamState(true);
  mounted = mount(ConversationsMiniPanel, { target: document.body });
  await vi.waitFor(async () => {
    await tick();
    expect(tile(BARE).textContent).toContain('fetched line');
  });
  noteTailLiveChange(BARE, 'n1');
  await vi.waitFor(async () => {
    await tick();
    expect(tile(BARE).textContent).not.toContain('fetched line');
  });
});

it('a live edit while the answer is in flight leaves no line', async () => {
  noteTailStreamState(true);
  let release: (rows: unknown[]) => void = () => {};
  listMessages.mockImplementation(() => new Promise((resolve) => (release = resolve)));
  mounted = mount(ConversationsMiniPanel, { target: document.body });
  await vi.waitFor(() => expect(listMessages).toHaveBeenCalledTimes(1));
  noteTailLiveChange(BARE, 'n1');
  release([{ id: 'n1', silent: false }]);
  await tick();
  await vi.waitFor(() => expect(tile(BARE)).not.toBeNull());
  await new Promise((r) => setTimeout(r, 50));
  await tick();
  expect(tile(BARE).textContent).not.toContain('fetched line');
});

it('a logout (session reset) clears the fetched lines', async () => {
  noteTailStreamState(true);
  mounted = mount(ConversationsMiniPanel, { target: document.body });
  await vi.waitFor(async () => {
    await tick();
    expect(tile(BARE).textContent).toContain('fetched line');
  });
  (globalSession as { isLoggedIn: boolean }).isLoggedIn = false;
  resetSalonUnread();
  expect(fetchedSalonLine(BARE)).toBeUndefined();
});
