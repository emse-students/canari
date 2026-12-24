/**
 * THE CONVERSATION THE READER LEADS DRAWS WHEN ITS OWN QUEUE IS EMPTY (chat catch-up, 2026-12-24).
 *
 * After 3.5 h in the background a return drained 875 frames round-robin and the UI showed the rows
 * only at the whole drain's close, so the conversation the member tapped waited ~38 s - their own
 * messages from another device (silent, never in the FCM cache) and every older one included. The
 * scheduler now announces a LEADING group's drained edge (`onLeadGroupDrained`); this file pins what
 * the UI observer does with it: that group's rows are stored and shown NOW, every other group's stay
 * for the window's close, and the window itself stays open.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SvelteMap } from 'svelte/reactivity';

vi.mock('$lib/utils/users/displayName', async (importOriginal) => {
  const real = await importOriginal<typeof import('$lib/utils/users/displayName')>();
  return {
    ...real,
    resolveNotificationSenderName: async (
      senderId: string,
      conversationKey: string,
      convo: Parameters<typeof real.notificationSenderName>[2]
    ) => real.notificationSenderName(senderId, conversationKey, convo),
    resolveDisplayNames: async () => (id: string) => id,
  };
});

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

const ME = 'me-user-id';
const PEER = 'peer-user-id';
const LEAD = 'lead-group';
const OTHER = 'other-group';
const DRAIN = { bufferUi: true, showOverlay: false };

function makeContext() {
  const saveMessage = vi.fn().mockResolvedValue(undefined);
  const conversations = new SvelteMap<string, Conversation>(
    [LEAD, OTHER].map(
      (id) =>
        [id, { id, name: id, messages: [], unreadCount: 0, lastMessageAt: 0 } as never] as const
    )
  );
  const ctx = {
    conversations,
    userId: ME,
    deviceKeyB64: 'device-key',
    selectedContact: LEAD,
    selectedNow(this: { selectedContact: string | null }) {
      return this.selectedContact;
    },
    storage: {
      saveMessage,
      saveMessagesIfAbsent: vi.fn(async (rows: { id: string }[], key: string) => {
        for (const row of rows) await saveMessage(row, key);
        return new Set(rows.map((row) => row.id));
      }),
      getMessagesByIds: vi.fn(async () => ({ rows: new Map(), unreadable: new Set() })),
      mergeMessages: vi.fn(async () => new Set()),
      getPendingMutations: vi.fn(async () => ({ entries: [], unreadable: 0 })),
    } as never,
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

const idsOf = (conversations: SvelteMap<string, Conversation>, key: string) =>
  (conversations.get(key)?.messages ?? []).map((m) => m.id);

describe('a leading group drained mid-window', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  async function bufferBoth(messaging: ReturnType<typeof useMessaging>, ctx: MessagingContext) {
    messaging.beginBulkMessageIngest(DRAIN);
    // The group's own messages: a peer's, an older one, and one written on this account's other
    // device (an own copy decrypted from a frame - buffered like any other arrival).
    await messaging.addMessageToChat(PEER, 'older', LEAD, ctx, {
      messageId: 'l-old',
      frameId: 'f1',
    });
    await messaging.addMessageToChat(PEER, 'newer', LEAD, ctx, {
      messageId: 'l-new',
      frameId: 'f2',
    });
    await messaging.addMessageToChat(ME, 'from my laptop', LEAD, ctx, {
      messageId: 'l-own',
      frameId: 'f3',
    });
    await messaging.addMessageToChat(PEER, 'elsewhere', OTHER, ctx, {
      messageId: 'o-1',
      frameId: 'f4',
    });
  }

  it("shows the leading group's rows at its edge and keeps the others for the close", async () => {
    const messaging = useMessaging();
    const { ctx, conversations } = makeContext();
    await bufferBoth(messaging, ctx);
    expect(idsOf(conversations, LEAD)).toEqual([]);

    const observer = messaging.bulkIngestObserver(() => ctx);
    await observer.onGroupDrained(LEAD);

    expect(idsOf(conversations, LEAD).sort()).toEqual(['l-new', 'l-old', 'l-own']);
    expect(idsOf(conversations, OTHER)).toEqual([]);
    // Their frames are no longer unstored; the other group's still is (its ack waits for its store).
    const left = observer.framesLeftUnstored();
    expect([...left]).toEqual(['f4']);

    await messaging.endBulkMessageIngest(ctx, DRAIN);
    expect(idsOf(conversations, OTHER)).toEqual(['o-1']);
    expect(idsOf(conversations, LEAD).sort()).toEqual(['l-new', 'l-old', 'l-own']);
  });

  it('keeps the window open: a later frame of the group is buffered again and stored at the close', async () => {
    const messaging = useMessaging();
    const { ctx, conversations } = makeContext();
    await bufferBoth(messaging, ctx);
    const observer = messaging.bulkIngestObserver(() => ctx);
    await observer.onGroupDrained(LEAD);

    await messaging.addMessageToChat(PEER, 'late', LEAD, ctx, {
      messageId: 'l-late',
      frameId: 'f5',
    });
    expect(idsOf(conversations, LEAD)).not.toContain('l-late');

    await messaging.endBulkMessageIngest(ctx, DRAIN);
    expect(idsOf(conversations, LEAD)).toContain('l-late');
  });

  it('a group with nothing buffered is a no-op, and one with no conversation never throws', async () => {
    const messaging = useMessaging();
    const { ctx, conversations, saveMessage } = makeContext();
    messaging.beginBulkMessageIngest(DRAIN);
    const observer = messaging.bulkIngestObserver(() => ctx);

    await observer.onGroupDrained(LEAD);
    await observer.onGroupDrained('unknown-group');

    expect(saveMessage).not.toHaveBeenCalled();
    expect(idsOf(conversations, LEAD)).toEqual([]);
    await messaging.endBulkMessageIngest(ctx, DRAIN);
  });
});
