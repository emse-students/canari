// @vitest-environment happy-dom
/**
 * A CATCH-UP IS NOT HEARD ONE MESSAGE AT A TIME (owner, 2026-12-07: "14000 sons de notification sur
 * les anciens messages"). The discriminator is `AddMessageToChatOptions.catchUp`, born where the
 * delivery route is known (`setupMessageHandler`, `!isLiveDelivery`): a catch-up's messages are
 * stored and counted unread but raise no tone and no notification; the drain gives at most ONE
 * trill at its end, and only where the reader could see the arrival; a live frame still sounds.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SvelteMap } from 'svelte/reactivity';

const seen = vi.hoisted(() => ({ value: false }));
vi.mock('$lib/utils/chat/arrivalRuntime', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/chat/arrivalRuntime')>()),
  arrivalVerdictNow: () => ({ reading: false, seen: seen.value }),
  canSeeArrivalNow: () => seen.value,
}));
vi.mock('$lib/utils/users/displayName', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/users/displayName')>()),
  resolveNotificationSenderName: async () => 'Peer',
}));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  appendLog: () => {},
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
}));
vi.mock('$lib/notifications/preferencesApi', async (orig) =>
  (await import('../../test/answeredPreferences')).answeringTheDefault(orig)
);
const { useMessaging } = await import('./useMessaging.svelte');
await (await import('../../test/answeredPreferences')).answerPreferences();
type MessagingContext = import('./useMessaging.svelte').MessagingContext;
import type { Conversation } from '$lib/types';

const ME = 'me-user-id';
const PEER = 'peer-user-id';
const CONVO = 'conversation-key';

function makeContext() {
  const conversations = new SvelteMap<string, Conversation>([
    [
      CONVO,
      {
        id: CONVO,
        name: CONVO,
        contactName: 'Camille',
        conversationType: 'direct',
        messages: [],
        unreadCount: 0,
        lastMessageAt: 0,
      } as never,
    ],
  ]);
  const playReceiveTone = vi.fn();
  const sendSystemNotification = vi.fn().mockResolvedValue(undefined);
  const ctx = {
    conversations,
    userId: ME,
    deviceKeyB64: 'device-key',
    selectedContact: 'some-other-conversation',
    selectedNow(this: { selectedContact: string | null }) {
      return this.selectedContact;
    },
    storage: { saveMessages: vi.fn().mockResolvedValue(undefined) } as never,
    getSendError: () => '',
    setSendError: vi.fn(),
    ensureMls: vi.fn(),
    log: vi.fn(),
    saveConversation: vi.fn().mockResolvedValue(undefined),
    playNotificationTone: vi.fn(),
    playReceiveTone,
    sendSystemNotification,
  } as unknown as MessagingContext;
  return { ctx, playReceiveTone, sendSystemNotification };
}

const drained = (n: number, prefix: string) =>
  Array.from({ length: n }, (_, i) => ({
    senderId: PEER,
    content: `m${i}`,
    messageId: `${prefix}-${i}`,
    catchUp: true as const,
  }));

describe('a catch-up is quiet per message', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    seen.value = false;
  });

  it('a drained batch raises no banner and no tone, and still counts unread', async () => {
    const messaging = useMessaging();
    const { ctx, playReceiveTone, sendSystemNotification } = makeContext();

    await messaging.batchAddMessages(drained(30, 'd'), CONVO, ctx, 'arrival');

    expect(sendSystemNotification).not.toHaveBeenCalled();
    expect(playReceiveTone).not.toHaveBeenCalled();
    expect(ctx.conversations.get(CONVO)?.messages).toHaveLength(30);
    expect(ctx.conversations.get(CONVO)?.unreadCount).toBe(30);
  });

  it('a live message in the same flush is still announced, for the live one alone', async () => {
    const messaging = useMessaging();
    const { ctx, sendSystemNotification } = makeContext();

    await messaging.batchAddMessages(
      [...drained(3, 'x'), { senderId: PEER, content: 'live', messageId: 'live-1' }],
      CONVO,
      ctx,
      'arrival'
    );

    await vi.waitFor(() => expect(sendSystemNotification).toHaveBeenCalledTimes(1));
    expect(sendSystemNotification.mock.calls[0][4].covers).toBe(1);
  });

  it('a message added one by one gives no tone when it came by catch-up, and one when live', async () => {
    seen.value = true;
    const messaging = useMessaging();
    const { ctx, playReceiveTone } = makeContext();
    const phase = { bufferUi: false, showOverlay: true };

    messaging.beginBulkMessageIngest(phase);
    for (const [i, pm] of drained(5, 'one').entries()) {
      await messaging.addMessageToChat(pm.senderId, pm.content, CONVO, ctx, {
        messageId: pm.messageId,
        catchUp: true,
        timestamp: new Date(Date.now() + i),
      });
    }
    expect(playReceiveTone).not.toHaveBeenCalled();
    await messaging.endBulkMessageIngest(ctx, phase);
    // The drain's one signal, and no more.
    expect(playReceiveTone).toHaveBeenCalledTimes(1);

    await messaging.addMessageToChat(PEER, 'now', CONVO, ctx, { messageId: 'live-2' });
    expect(playReceiveTone).toHaveBeenCalledTimes(2);
  });

  it('a catch-up row shown one by one inside a drain feeds the drain-end trill, once', async () => {
    seen.value = true;
    const messaging = useMessaging();
    const { ctx, playReceiveTone } = makeContext();
    // An overlay-only drain buffers nothing: its rows take the single path while it is open.
    const phase = { bufferUi: false, showOverlay: true };

    messaging.beginBulkMessageIngest(phase);
    await messaging.addMessageToChat(PEER, 'a', CONVO, ctx, { messageId: 's-1', catchUp: true });
    await messaging.addMessageToChat(PEER, 'b', CONVO, ctx, { messageId: 's-2', catchUp: true });
    expect(playReceiveTone).not.toHaveBeenCalled();
    await messaging.endBulkMessageIngest(ctx, phase);

    expect(playReceiveTone).toHaveBeenCalledTimes(1);
  });

  it('a catch-up row with no drain open (it overtook the mailbox) is heard at once, as live', async () => {
    seen.value = true;
    const messaging = useMessaging();
    const { ctx, playReceiveTone } = makeContext();

    await messaging.addMessageToChat(PEER, 'a', CONVO, ctx, { messageId: 'o-1', catchUp: true });

    expect(playReceiveTone).toHaveBeenCalledTimes(1);
  });

  it('the end of a drain the reader can see gives exactly one trill', async () => {
    seen.value = true;
    const messaging = useMessaging();
    const { ctx, playReceiveTone, sendSystemNotification } = makeContext();
    const phase = { bufferUi: true, showOverlay: false };

    messaging.beginBulkMessageIngest(phase);
    await messaging.batchAddMessages(drained(10, 'e'), CONVO, ctx, 'arrival');
    expect(playReceiveTone).not.toHaveBeenCalled();
    await messaging.endBulkMessageIngest(ctx, phase);

    expect(playReceiveTone).toHaveBeenCalledTimes(1);
    expect(sendSystemNotification).not.toHaveBeenCalled();
  });

  it('the end of a drain the reader cannot see gives nothing', async () => {
    seen.value = false;
    const messaging = useMessaging();
    const { ctx, playReceiveTone, sendSystemNotification } = makeContext();
    const phase = { bufferUi: true, showOverlay: false };

    messaging.beginBulkMessageIngest(phase);
    await messaging.batchAddMessages(drained(10, 'h'), CONVO, ctx, 'arrival');
    await messaging.endBulkMessageIngest(ctx, phase);

    expect(playReceiveTone).not.toHaveBeenCalled();
    expect(sendSystemNotification).not.toHaveBeenCalled();
  });

  it('a reset of the catch-up state (sign-out, desync) leaves no trill owed to the next drain', async () => {
    seen.value = true;
    const messaging = useMessaging();
    const { ctx, playReceiveTone } = makeContext();
    const phase = { bufferUi: true, showOverlay: false };

    messaging.beginBulkMessageIngest(phase);
    await messaging.batchAddMessages(drained(3, 'z'), CONVO, ctx, 'arrival');
    messaging.resetMessageCatchupState();
    await messaging.endBulkMessageIngest(ctx, phase);

    expect(playReceiveTone).not.toHaveBeenCalled();
  });

  it('a catch-up flush with no drain open owes no trill to a later one', async () => {
    seen.value = true;
    const messaging = useMessaging();
    const { ctx, playReceiveTone } = makeContext();
    const phase = { bufferUi: true, showOverlay: false };

    await messaging.batchAddMessages(drained(3, 'n'), CONVO, ctx, 'arrival');
    messaging.beginBulkMessageIngest(phase);
    await messaging.endBulkMessageIngest(ctx, phase);

    expect(playReceiveTone).not.toHaveBeenCalled();
  });
});
