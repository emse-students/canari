// @vitest-environment happy-dom
/**
 * A POLL CREATED IN A COMMUNITY WHILE THE LINK IS DOWN IS QUEUED, NOT REFUSED (slow-link chantier).
 *
 * It is drawn at once as a pending row like a salon text, sent on the reconnect through the same
 * machinery, and every attempt carries the SAME client id (the idempotence key: a retry, a reconnect
 * or a restart never creates a second poll). A refusal is typed, shows the failed row and its Retry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { SvelteMap } from 'svelte/reactivity';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  appendLog: () => {},
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
}));

const sendMock = vi.fn();
vi.mock('$lib/utils/chat/channelCrypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/chat/channelCrypto')>();
  return { ...actual, sendEncryptedChannelMessage: (...a: unknown[]) => sendMock(...a) };
});

await import('./useMessaging.svelte');

type MessagingContext = import('./useMessaging.svelte').MessagingContext;
import type { Conversation } from '$lib/types';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { openSalonSendGate, resetSalonSendGate } from '$lib/utils/graine/salonSendGate';
import { decodeAppMessage } from '$lib/proto/codec';
import { ChannelApiError } from '$lib/services/ChannelService';
import { clearAllUploads } from '$lib/utils/chat/uploadProgress.svelte';
import { forgetSalonSendsOfEndedSession } from '$lib/utils/chat/messaging';

const CHANNEL = 'channel_7a1d0c2e-0000-4000-8000-000000000001';
const OWED_KEY = 'canari.owed-writes.me';

function makeContext(withSalon = true) {
  const conversations = new SvelteMap<string, Conversation>(
    withSalon
      ? [
          [
            CHANNEL,
            { id: CHANNEL, name: CHANNEL, messages: [], unreadCount: 0, lastMessageAt: 0 } as never,
          ],
        ]
      : []
  );
  return {
    conversations,
    userId: 'me',
    selectedContact: CHANNEL,
    // Live, like the page's: a test that moves the selection moves what is on screen.
    selectedNow(this: { selectedContact: string | null }) {
      return this.selectedContact;
    },
    setSendError: vi.fn(),
    playSendTone: vi.fn(),
    log: vi.fn(),
  } as unknown as MessagingContext;
}

const rows = (ctx: MessagingContext) => ctx.conversations.get(CHANNEL)!.messages;
const owedPolls = () =>
  (
    JSON.parse(localStorage.getItem(OWED_KEY) ?? '[]') as { kind: string; clientId: string }[]
  ).filter((e) => e.kind === 'salon-poll');

/** What the server would receive: the client id beside the payload, and the payload decoded. */
function posted(call: number) {
  const [, payload, messageId] = sendMock.mock.calls[call] as [string, Uint8Array, string];
  return { messageId, decoded: decodeAppMessage(payload) };
}

/** The link drops the way `trackedFetch` reports it: the store learns it BEFORE the throw reaches us. */
function dropTheLink() {
  connectivity.notifyServerUnreachable('test');
  return Promise.reject(new TransportFailureError(new TypeError('Failed to fetch')));
}

beforeEach(() => {
  vi.clearAllMocks();
  sendMock.mockReset();
  localStorage.clear();
  connectivity.reset();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  resetSalonSendGate();
  openSalonSendGate(CHANNEL.replace(/^channel_/, ''));
  openSalonSendGate(CHANNEL);
  clearAllUploads();
  // A send a previous test left held is a message written earlier in the SAME salon: every send of
  // this test would wait its turn behind it (`salonSendLane.ts`).
  forgetSalonSendsOfEndedSession();
});

afterEach(() => {
  connectivity.reset();
  vi.restoreAllMocks();
});

const DRAFT = {
  question: 'Pizza or tacos?',
  options: [
    { id: 'o1', label: 'Pizza' },
    { id: 'o2', label: 'Tacos' },
  ],
  multipleChoice: false,
  endsAt: null,
};

describe('a poll created while the link is down', () => {
  it('is drawn pending at once, sends nothing, and goes on the reconnect under ONE client id', async () => {
    connectivity.notifyServerUnreachable('test');
    sendMock.mockResolvedValue({ id: 'srv-poll-1', serverMs: 5_000 });
    const { useMessaging } = await import('./useMessaging.svelte');
    const ctx = makeContext();

    await useMessaging().sendPoll(ctx, DRAFT);

    expect(rows(ctx)).toHaveLength(1);
    expect(rows(ctx)[0]).toMatchObject({ status: 'pending', awaitingServerId: true });
    expect(rows(ctx)[0].content).toContain('Pizza or tacos?');
    expect(sendMock).not.toHaveBeenCalled();
    const clientId = rows(ctx)[0].id;
    expect(owedPolls().map((e) => e.clientId)).toEqual([clientId]);

    connectivity.notifyServerReachable();
    await vi.waitFor(() => expect(rows(ctx)[0]).toMatchObject({ id: 'srv-poll-1' }));
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(posted(0).messageId).toBe(clientId);
    expect(posted(0).decoded?.poll?.question).toBe('Pizza or tacos?');
    // The descriptor the server tallies with travels beside the ciphertext.
    expect(sendMock.mock.calls[0][3]).toMatchObject({ optionIds: ['o1', 'o2'] });
    expect(rows(ctx)[0].status).toBe('sent');
    expect(owedPolls()).toEqual([]);
  });

  it('a POST lost to a link that went down is retried under the same client id, never twice', async () => {
    sendMock.mockImplementationOnce(dropTheLink);
    const { useMessaging } = await import('./useMessaging.svelte');
    const ctx = makeContext();
    await useMessaging().sendPoll(ctx, DRAFT);
    const clientId = rows(ctx)[0].id;
    expect(rows(ctx)[0].status).toBe('pending');

    sendMock.mockResolvedValueOnce({ id: 'srv-poll-2' });
    connectivity.notifyServerReachable();
    await vi.waitFor(() => expect(rows(ctx)[0]).toMatchObject({ id: 'srv-poll-2' }));
    expect(new Set(sendMock.mock.calls.map((c) => c[2]))).toEqual(new Set([clientId]));
    expect(sendMock).toHaveBeenCalledTimes(2);
  });

  it('a refusal (typed) shows the failed row and its Retry, which sends the same poll', async () => {
    sendMock.mockRejectedValueOnce(new ChannelApiError(403, null, 'forbidden'));
    const { useMessaging } = await import('./useMessaging.svelte');
    const messaging = useMessaging();
    const ctx = makeContext();
    await messaging.sendPoll(ctx, DRAFT);
    expect(rows(ctx)[0].status).toBe('error');
    const clientId = rows(ctx)[0].id;

    sendMock.mockResolvedValueOnce({ id: 'srv-poll-3' });
    await messaging.retrySend(ctx, clientId);
    expect(posted(1).messageId).toBe(clientId);
    expect(rows(ctx)[0]).toMatchObject({ id: 'srv-poll-3', status: 'sent' });
    expect(owedPolls()).toEqual([]);
  });

  it('a discarded failed poll leaves nothing owed behind', async () => {
    sendMock.mockRejectedValueOnce(new ChannelApiError(400, null, 'bad request'));
    const { useMessaging } = await import('./useMessaging.svelte');
    const messaging = useMessaging();
    const ctx = makeContext();
    await messaging.sendPoll(ctx, DRAFT);
    expect(owedPolls()).toHaveLength(1);
    messaging.discardSend(ctx, rows(ctx)[0].id);
    expect(owedPolls()).toEqual([]);
  });
});
