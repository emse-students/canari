/**
 * "ENVOYER L'HISTORIQUE" IS OFFERED ONLY WHEN A MESSAGE STANDS BEFORE THE ADDITION. The loaded page
 * may start after older messages, so the answer is read from the local store (what a grant sends
 * from), never from what happens to be on screen. A group added to at its very start has nothing to
 * send: the button would offer nothing.
 */
import 'fake-indexeddb/auto';
import { IndexedDbStorage } from '$lib/db/indexeddb';
import { mapStoredMessagesToChatMessages } from '$lib/utils/chat/messageUtils';
import { mkNoticeEnvelope, serializeEnvelope } from '$lib/envelope';
import type { StoredMessage } from '$lib/db/types';
import type { Conversation } from '$lib/types';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
  appendLog: vi.fn(),
}));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  getAppVersionCheck: () => ({ minClientVersion: '9.0.0' }),
}));

const { useConversations } = await import('./useConversations.svelte');

const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const GROUP = 'e4c1f0aa-0000-4000-8000-0000000000aa';
const NAME = 'the-group';
const T0 = 1_700_000_000_000;
const noticeContent = serializeEnvelope(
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
const note = (id: string, at: number) =>
  row(id, at, { senderId: 'system', content: noticeContent });

async function setup(rows: StoredMessage[], pageSize: number) {
  const storage = new IndexedDbStorage(`offer-${Date.now()}-${Math.random()}`);
  await storage.init();
  await storage.saveMessages(rows, KEY);
  const convs = useConversations();
  // The screen holds only the newest `pageSize` rows: older pages exist but are not loaded.
  const page = mapStoredMessagesToChatMessages(
    await storage.getMessagesPage(GROUP, KEY, pageSize),
    'me'
  );
  convs.conversations.set(NAME, {
    id: GROUP,
    name: NAME,
    conversationType: 'group',
    lifecycle: 'active',
    messages: page,
  } as unknown as Conversation);
  convs.selectedContact = NAME;
  convs.groupMembers = ['me', 'bob'];
  const ctx = { storage, deviceKeyB64: KEY, userId: 'me', log: vi.fn() };
  const offered = (id: string) => convs.canSendHistoryTo('bob', 'me', id);
  // Settled when the store read has ANSWERED (it logs its verdict), never after a delay.
  const settle = async () => {
    convs.startHistoryOfferReads(ctx);
    await vi.waitFor(() =>
      expect(ctx.log).toHaveBeenCalledWith(expect.stringContaining('addition - '))
    );
  };
  return { storage, offered, settle, convs, ctx };
}

it('is hidden at the very start of the group: only system lines precede the addition', async () => {
  const { storage, offered, settle } = await setup(
    [note('created', T0), note('added', T0 + 1)],
    50
  );
  expect(offered('added')).toBe(false);
  await settle();
  expect(offered('added')).toBe(false);
  await storage.close();
});

it('is shown once a message precedes the addition, with no store read needed', async () => {
  const { storage, offered } = await setup(
    [note('created', T0), row('m1', T0 + 1), note('added', T0 + 2)],
    50
  );
  expect(offered('added')).toBe(true);
  await storage.close();
});

it('is shown when the message precedes the loaded page: found in the store, never guessed', async () => {
  const rows = [
    row('first', T0),
    ...Array.from({ length: 6 }, (_, i) => note(`n${i}`, T0 + 10 + i)),
  ];
  const { storage, offered, settle } = await setup(rows, 3);
  // The screen holds notices only; the one message is on an unloaded page.
  expect(offered('n5')).toBe(false);
  await settle();
  expect(offered('n5')).toBe(true);
  await storage.close();
});

it('keeps the button of a second addition after real messages, and hides the first', async () => {
  const { storage, offered, settle } = await setup(
    [note('created', T0), note('added-1', T0 + 1), row('m1', T0 + 2), note('added-2', T0 + 3)],
    50
  );
  expect(offered('added-2')).toBe(true);
  expect(offered('added-1')).toBe(false);
  await settle();
  expect(offered('added-1')).toBe(false);
  await storage.close();
});

it('does not count a deleted message as something to send', async () => {
  const { storage, offered, settle } = await setup(
    [note('created', T0), row('gone', T0 + 1, { isDeleted: true }), note('added', T0 + 2)],
    50
  );
  expect(offered('added')).toBe(false);
  await settle();
  expect(offered('added')).toBe(false);
  await storage.close();
});

it('a live message never re-walks the store: the same rows before the notice keep their answer', async () => {
  const { storage, offered, settle, convs, ctx } = await setup(
    [note('created', T0), note('added', T0 + 1)],
    50
  );
  await settle();
  const reads = ctx.log.mock.calls.filter(([l]) => String(l).includes('reading the store')).length;
  const convo = convs.conversations.get(NAME)!;
  convs.conversations.set(NAME, {
    ...convo,
    messages: [...convo.messages, ...mapStoredMessagesToChatMessages([row('live', T0 + 50)], 'me')],
  });
  convs.startHistoryOfferReads(ctx);
  expect(offered('added')).toBe(false);
  expect(ctx.log.mock.calls.filter(([l]) => String(l).includes('reading the store')).length).toBe(
    reads
  );
  await storage.close();
});

it('keeps a stored yes whatever arrives later, so an older page never flickers the button', async () => {
  const rows = [
    row('first', T0),
    ...Array.from({ length: 6 }, (_, i) => note(`n${i}`, T0 + 10 + i)),
  ];
  const { storage, offered, settle, convs, ctx } = await setup(rows, 3);
  await settle();
  expect(offered('n5')).toBe(true);
  const convo = convs.conversations.get(NAME)!;
  convs.conversations.set(NAME, {
    ...convo,
    messages: [
      ...mapStoredMessagesToChatMessages([note('older', T0 + 5)], 'me'),
      ...convo.messages,
    ],
  });
  expect(offered('n5')).toBe(true);
  convs.startHistoryOfferReads(ctx);
  expect(offered('n5')).toBe(true);
  await storage.close();
});

it('offers the button on the LATEST addition of a person only', async () => {
  const { storage, offered } = await setup(
    [row('m1', T0), note('added-1', T0 + 1), row('m2', T0 + 2), note('added-2', T0 + 3)],
    50
  );
  expect(offered('added-2')).toBe(true);
  expect(offered('added-1')).toBe(false);
  await storage.close();
});
