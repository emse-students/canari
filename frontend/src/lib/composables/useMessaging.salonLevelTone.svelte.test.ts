// @vitest-environment happy-dom
/**
 * A SALON AT `mentions` IS QUIET FOR A MESSAGE NAMING NOBODY: no tone, no badge (owner, 2026-12-08:
 * "sound, red dot on the rail and the 1 on the salon row, on a level set to Mentions"). The banner
 * already obeyed the level (`conversationLevelRefusal`); the arrival tone and the live unread tally
 * did not ask. Same fixture as `useMessaging.catchUpQuiet`, with the reader looking (`seen`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SvelteMap } from 'svelte/reactivity';

const seen = vi.hoisted(() => ({ value: true }));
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
const api = vi.hoisted(() => ({
  fetchNotificationPreferences: vi.fn(),
  fetchChannelNotificationLevel: vi.fn(),
  saveDisabledCategories: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('$lib/notifications/preferencesApi', () => api);

const { useMessaging } = await import('./useMessaging.svelte');
const { notificationPreferences } = await import('$lib/stores/notificationPreferences.svelte');
const { noteSalonNotificationLevel, resetSalonUnread } =
  await import('$lib/utils/chat/salonUnread');
type MessagingContext = import('./useMessaging.svelte').MessagingContext;
import type { Conversation } from '$lib/types';
import { flushMacrotask } from '../../test/flush';

const ME = 'a'.repeat(64);
const PEER = 'peer-user-id';
const SALON = 'channel_aaaaaaaa-0000-0000-0000-000000000001';

function makeContext() {
  const conversations = new SvelteMap<string, Conversation>([
    [SALON, { id: SALON, name: SALON, messages: [], unreadCount: 0, lastMessageAt: 0 } as never],
  ]);
  const playReceiveTone = vi.fn();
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
    sendSystemNotification: vi.fn().mockResolvedValue(undefined),
  } as unknown as MessagingContext;
  return { ctx, playReceiveTone, conversations };
}

describe("a salon's level gates the arrival tone and the live unread tally", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.fetchChannelNotificationLevel.mockReset();
    api.fetchNotificationPreferences.mockResolvedValue({
      disabled: [],
      groupLevels: {},
      groupCalls: {},
    });
    localStorage.clear();
    notificationPreferences.reset();
    notificationPreferences.bind('account-a', { offline: false });
    resetSalonUnread();
    seen.value = true;
  });

  it('at mentions, a message naming nobody makes no sound; one naming me does', async () => {
    api.fetchChannelNotificationLevel.mockResolvedValue('mentions');
    const { ctx, playReceiveTone } = makeContext();
    await useMessaging().addMessageToChat(PEER, 'hello', SALON, ctx, { messageId: 't1' });
    await vi.waitFor(() => expect(api.fetchChannelNotificationLevel).toHaveBeenCalled());
    await flushMacrotask();
    expect(playReceiveTone).not.toHaveBeenCalled();

    await useMessaging().addMessageToChat(PEER, `hey @[${ME}]`, SALON, ctx, { messageId: 't2' });
    await vi.waitFor(() => expect(playReceiveTone).toHaveBeenCalledTimes(1));
    expect(playReceiveTone).toHaveBeenCalledWith(true);
  });

  it('at none, even a mention makes no sound', async () => {
    api.fetchChannelNotificationLevel.mockResolvedValue('none');
    const { ctx, playReceiveTone } = makeContext();
    await useMessaging().addMessageToChat(PEER, `hey @[${ME}]`, SALON, ctx, { messageId: 't3' });
    await vi.waitFor(() => expect(api.fetchChannelNotificationLevel).toHaveBeenCalled());
    await flushMacrotask();
    expect(playReceiveTone).not.toHaveBeenCalled();
  });

  it('at all, every message sounds', async () => {
    api.fetchChannelNotificationLevel.mockResolvedValue('all');
    const { ctx, playReceiveTone } = makeContext();
    await useMessaging().addMessageToChat(PEER, 'hello', SALON, ctx, { messageId: 't4' });
    await vi.waitFor(() => expect(playReceiveTone).toHaveBeenCalledTimes(1));
  });

  it('plays as all, and says so, when the level cannot be read', async () => {
    api.fetchChannelNotificationLevel.mockRejectedValue(new Error('boom'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { ctx, playReceiveTone } = makeContext();
    await useMessaging().addMessageToChat(PEER, 'hello', SALON, ctx, { messageId: 't5' });
    await vi.waitFor(() => expect(playReceiveTone).toHaveBeenCalledTimes(1));
    expect(warn.mock.calls.some((c) => String(c[0]).includes('loadChannelLevel'))).toBe(true);
  });

  it('a level read that keeps failing is asked and warned ONCE per episode, not once per frame', async () => {
    api.fetchChannelNotificationLevel.mockRejectedValue(new Error('boom'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { ctx, playReceiveTone } = makeContext();
    for (const id of ['f1', 'f2', 'f3']) {
      await useMessaging().addMessageToChat(PEER, 'hello', SALON, ctx, { messageId: id });
      await flushMacrotask();
    }
    await vi.waitFor(() => expect(playReceiveTone).toHaveBeenCalledTimes(3));
    expect(api.fetchChannelNotificationLevel).toHaveBeenCalledTimes(1);
    const failures = () => warn.mock.calls.filter((c) => String(c[0]).includes('loadChannelLevel'));
    expect(failures()).toHaveLength(1);

    // The counts answered (the server is back): the next frame asks again.
    notificationPreferences.forgetChannelReadFailures();
    await useMessaging().addMessageToChat(PEER, 'hello', SALON, ctx, { messageId: 'f4' });
    await vi.waitFor(() => expect(api.fetchChannelNotificationLevel).toHaveBeenCalledTimes(2));
  });

  it('at mentions, a message naming nobody raises no badge; one naming me raises one', async () => {
    seen.value = false;
    api.fetchChannelNotificationLevel.mockResolvedValue('mentions');
    noteSalonNotificationLevel(SALON, 'mentions');
    const { ctx, conversations } = makeContext();
    await useMessaging().addMessageToChat(PEER, 'hello', SALON, ctx, { messageId: 'u1' });
    expect(conversations.get(SALON)?.unreadCount).toBe(0);
    await useMessaging().addMessageToChat(PEER, `hey @[${ME}]`, SALON, ctx, { messageId: 'u2' });
    expect(conversations.get(SALON)?.unreadCount).toBe(1);
  });
});
