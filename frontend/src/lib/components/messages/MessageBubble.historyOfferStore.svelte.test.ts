// @vitest-environment happy-dom
/**
 * THE OFFER'S FIRST ANSWER NEEDS THE STORE, AND IT IS ASKED FROM A `$derived` (the bubble's
 * `historyGrantTargets`). A derived may not write state: the read that answers it is started
 * elsewhere (`startHistoryOfferReads`, from the page's effect), so drawing the row never throws,
 * draws no button yet, and draws it once the store has said a message precedes the addition.
 * Uses the REAL composable and a real (fake-indexeddb) store.
 */
import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
  appendLog: () => {},
  getGlobalChat: () => null,
}));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  getAppVersionCheck: () => ({ minClientVersion: '9.0.0' }),
}));
vi.mock('$lib/stores/user', () => ({
  currentUserId: vi.fn(() => 'me'),
  getSavedDisplayName: vi.fn(() => null),
  fetchUserProfile: vi.fn(() => new Promise(() => {})),
  isAbsentUserError: () => false,
  isDeletedAccountError: () => false,
  MalformedUserIdError: class MalformedUserIdError extends Error {},
}));

import { IndexedDbStorage } from '$lib/db/indexeddb';
import { mkNoticeEnvelope, serializeEnvelope } from '$lib/envelope';
import { mapStoredMessagesToChatMessages } from '$lib/utils/chat/messageUtils';
import type { StoredMessage } from '$lib/db/types';
import type { Conversation } from '$lib/types';
import MessageBubble from './MessageBubble.svelte';

const { useConversations } = await import('$lib/composables/useConversations.svelte');

const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const GROUP = 'e4c1f0aa-0000-4000-8000-0000000000bb';
const NAME = 'the-group';
const T0 = 1_700_000_000_000;
const addedContent = serializeEnvelope(
  mkNoticeEnvelope('added', { event: 'memberAdded', actor: 'alice', targets: ['bob'] })
);

const row = (id: string, at: number, extra: Partial<StoredMessage> = {}): StoredMessage => ({
  id,
  conversationId: GROUP,
  senderId: 'alice',
  content: `text ${id}`,
  timestamp: at,
  serverTimestamp: at,
  ...extra,
});

it('draws no button, throws nothing, then draws it once the store has answered', async () => {
  const storage = new IndexedDbStorage(`bubble-offer-${Date.now()}`);
  await storage.init();
  const notices = Array.from({ length: 4 }, (_, i) =>
    row(`n${i}`, T0 + 10 + i, { senderId: 'system', content: addedContent })
  );
  await storage.saveMessages([row('first', T0), ...notices], KEY);
  const convs = useConversations();
  // The screen holds the newest three rows only: the one message is on an unloaded page.
  const page = mapStoredMessagesToChatMessages(await storage.getMessagesPage(GROUP, KEY, 3), 'me');
  convs.conversations.set(NAME, {
    id: GROUP,
    name: NAME,
    conversationType: 'group',
    lifecycle: 'active',
    messages: page,
  } as unknown as Conversation);
  convs.selectedContact = NAME;
  convs.groupMembers = ['me', 'bob'];

  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MessageBubble, {
    target,
    props: {
      messageId: 'n3',
      senderId: 'system',
      currentUserId: 'me',
      content: addedContent,
      timestamp: new Date(T0 + 13),
      isOwn: false,
      isSystem: true,
      offerHistoryTo: (user: string, noticeId: string) =>
        convs.canSendHistoryTo(user, 'me', noticeId),
      onSendHistory: () => {},
    },
  });
  flushSync();
  const buttons = () => target.querySelectorAll('[data-testid="history-grant-button"]').length;
  expect(buttons()).toBe(0);

  const ctx = { storage, deviceKeyB64: KEY, userId: 'me', log: vi.fn() };
  convs.startHistoryOfferReads(ctx);
  await vi.waitFor(() => {
    flushSync();
    expect(buttons()).toBe(1);
  });
  unmount(app);
  await storage.close();
});
