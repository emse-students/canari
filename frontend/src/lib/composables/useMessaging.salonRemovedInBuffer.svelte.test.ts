/**
 * A SALON ROW REMOVED LIVE WHILE IT WAITED IN A BUFFER IS NEVER DRAWN (review of #4417).
 *
 * A live salon frame that waited for its key group's drain reaches `addMessageToChat` while a
 * catch-up drain is open, so it is parked in the bulk buffer and drawn at the flush. A
 * `channel.message.deleted` in between finds no row on screen to mark - the server hard-deletes -
 * and the flush drew the removed message. Every writer reads the session's removal ledger
 * (`salonRemovals.ts`), so no buffered path can put it back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SvelteMap } from 'svelte/reactivity';
import { forgetSalonRemovals, noteSalonRowRemoved } from '../utils/chat/salonRemovals';

vi.mock('$lib/utils/users/displayName', async (importOriginal) => {
  const real = await importOriginal<typeof import('$lib/utils/users/displayName')>();
  return {
    ...real,
    resolveNotificationSenderName: async (
      senderId: string,
      conversationKey: string,
      convo: Parameters<typeof real.notificationSenderName>[2]
    ) => real.notificationSenderName(senderId, conversationKey, convo),
    // A visible notice's text names its actor: every id draws as itself here.
    resolveDisplayNames: async () => (id: string) => id,
  };
});

/**
 * BREAKS AN IMPORT CYCLE, and it is the module graph's shape rather than a convenience.
 *
 * `useMessaging` -> `chat/outbox` -> `chat/outboxMirror` -> `globalChatSingleton` -> which CALLS
 * `useMessaging()` at module scope. In the app the singleton is always the module that loads
 * first, so it finishes initialising before anything re-enters; entered from this file the cycle
 * closes early and `new MediaService()` hits an uninitialised import binding. Stubbing the
 * singleton cuts the back-edge without touching the code under test.
 */
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  appendLog: () => {},
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
}));

const { useMessaging } = await import('./useMessaging.svelte');
type MessagingContext = import('./useMessaging.svelte').MessagingContext;
import type { Conversation } from '$lib/types';
import { createMlsServiceStub } from '../mls-client/test/fixtures/mlsServiceStub';

const ME = 'me-user-id';
const PEER = 'peer-user-id';
const CONVO = 'channel_11111111-2222-3333-4444-555555555555';

/** The buffering phase a LIVE single-message drain opens - the one a user can send inside. */
const LIVE_DRAIN = { bufferUi: true, showOverlay: false };

function makeContext() {
  const saveMessage = vi.fn().mockResolvedValue(undefined);
  const conversations = new SvelteMap<string, Conversation>([
    [CONVO, { id: CONVO, name: CONVO, messages: [], unreadCount: 0, lastMessageAt: 0 } as never],
  ]);
  const ctx = {
    conversations,
    userId: ME,
    deviceKeyB64: 'device-key',
    authToken: 'token',
    selectedContact: CONVO,
    selectedNow(this: { selectedContact: string | null }) {
      return this.selectedContact;
    },
    // An arriving row is written only where none stands (`saveMessagesIfAbsent`); it lands in
    // `saveMessage` here, the one sink these assertions read.
    storage: {
      saveMessage,
      saveMessagesIfAbsent: vi.fn(async (rows: { id: string }[], key: string) => {
        for (const row of rows) await saveMessage(row, key);
        return new Set(rows.map((row) => row.id));
      }),
      getMessagesByIds: vi.fn(async () => ({ rows: new Map(), unreadable: new Set() })),
      // No row stands in this store: a compare-and-set finds nothing, and the insert writes.
      mergeMessages: vi.fn(async () => new Set()),
      getPendingMutations: vi.fn(async () => ({ entries: [], unreadable: 0 })),
    } as never,
    setAuthToken: vi.fn(),
    getSendError: () => '',
    setSendError: vi.fn(),
    ensureMls: vi.fn(),
    log: vi.fn(),
    saveConversation: vi.fn().mockResolvedValue(undefined),
    playNotificationTone: vi.fn(),
    playReceiveTone: vi.fn(),
    sendSystemNotification: vi.fn().mockResolvedValue(undefined),
  } as unknown as MessagingContext;
  return { ctx, conversations, saveMessage };
}

const idsIn = (conversations: SvelteMap<string, Conversation>) =>
  (conversations.get(CONVO)?.messages ?? []).map((m) => m.id);

describe('a salon row removed while it waits in a buffer', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => forgetSalonRemovals());

  it('is not drawn by the flush of the catch-up buffer', async () => {
    const messaging = useMessaging();
    const { ctx, conversations } = makeContext();

    messaging.beginBulkMessageIngest(LIVE_DRAIN);
    await messaging.addMessageToChat(PEER, 'removed soon', CONVO, ctx, {
      messageId: 'row-removed',
      skipDbSave: true,
    });
    await messaging.addMessageToChat(PEER, 'stays', CONVO, ctx, {
      messageId: 'row-kept',
      skipDbSave: true,
    });
    expect(idsIn(conversations)).toEqual([]);

    // The one path every live removal takes - finding no row on screen to mark.
    noteSalonRowRemoved('row-removed');
    await messaging.endBulkMessageIngest(ctx, LIVE_DRAIN);

    expect(idsIn(conversations)).toEqual(['row-kept']);
  });

  it('is not drawn when it arrives after its removal, outside any window', async () => {
    const messaging = useMessaging();
    const { ctx, conversations } = makeContext();

    noteSalonRowRemoved('row-removed');
    await messaging.addMessageToChat(PEER, 'late', CONVO, ctx, {
      messageId: 'row-removed',
      skipDbSave: true,
    });

    expect(idsIn(conversations)).toEqual([]);
  });

  it('the real sign-out forgets the removals: the next account draws the same id', async () => {
    const messaging = useMessaging();
    const { ctx, conversations } = makeContext();
    noteSalonRowRemoved('row-x');
    await messaging.addMessageToChat(PEER, 'x', CONVO, ctx, {
      messageId: 'row-x',
      skipDbSave: true,
    });
    expect(idsIn(conversations)).toEqual([]);

    // The path the app's sign-out takes (`globalMessaging.forgetAccount(appendLog)`).
    messaging.forgetAccount(vi.fn());
    await messaging.addMessageToChat(PEER, 'x', CONVO, ctx, {
      messageId: 'row-x',
      skipDbSave: true,
    });

    expect(idsIn(conversations)).toEqual(['row-x']);
  });
});
