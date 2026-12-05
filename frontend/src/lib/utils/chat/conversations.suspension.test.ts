// @vitest-environment happy-dom
/**
 * A CATCH-UP CUT BY THE APP'S SUSPENSION IS SAID AT INFO, NOT AS A WARNING (review of #4313).
 *
 * `loadExistingConversations` asks the server for the user group list and for the history batch. When the
 * app's suspension cut either (the error carries the mark of `suspensionEpoch.ts`), the line is an info
 * naming the suspension; an unmarked transport failure keeps its warning.
 */
import { SvelteMap } from 'svelte/reactivity';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '$lib/types';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';
import { markIfSuspended, suspensionStamp } from '$lib/utils/suspensionEpoch';
import { TransportFailureError } from '$lib/utils/transportFailure';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalMessaging: { isMessageCatchupActive: false, resetMessageCatchupState: vi.fn() },
  globalSession: {},
  globalConvs: {},
  globalChannels: {},
  globalNotifs: {},
  appendLog: vi.fn(),
}));

import { loadExistingConversations } from './conversations';

function foregroundEdge(foreground: boolean): void {
  (window as unknown as Record<string, unknown>).__canariForeground = foreground;
  window.dispatchEvent(new CustomEvent('canari:foreground', { detail: { foreground } }));
}

/** A transport failure of a request that straddled a background edge: marked as the suspension's. */
function cutBySuspension(): TransportFailureError {
  const stamp = suspensionStamp();
  foregroundEdge(false);
  const failure = new TransportFailureError(new TypeError('Failed to fetch'));
  expect(markIfSuspended(stamp, failure)).toBe(true);
  return failure;
}

async function restore(mlsOverrides: Record<string, unknown>, log = vi.fn()) {
  const mlsService = {
    getLocalGroups: vi.fn(() => []),
    heldGroupsKnown: vi.fn(() => true),
    getUserGroups: vi.fn(async () => []),
    notifyConversationsRestored: vi.fn(),
    notifyConversationRowsSeeded: vi.fn(),
    beginBulkIngest: vi.fn(),
    endBulkIngest: vi.fn(),
    persistCheckpoint: vi.fn(async () => {}),
    isDistributionGroup: vi.fn(() => false),
    getDismissedGroups: vi.fn(async () => ({ kind: 'listed' as const, groupIds: [] })),
    ...mlsOverrides,
  };
  const storage = {
    getConversations: vi.fn(async () => [{ id: 'g1', name: 'Equipe', lifecycle: 'active' }]),
    saveConversation: vi.fn(async () => {}),
    getMessagesPage: vi.fn(async () => []),
    deleteMessagesForConversation: vi.fn(async () => {}),
    getMessages: vi.fn(async () => []),
    deleteConversation: vi.fn(async () => {}),
  };
  await loadExistingConversations({
    storage,
    mlsService,
    conversations: new SvelteMap<string, Conversation>(),
    messageReactions: new ReactionsByConversation(),
    userId: 'u1',
    deviceKeyB64: 'k',
    archivedConversationIds: [],
    historyBaseUrl: '',
    onArchivedIdsChange: vi.fn(),
    log,
  } as never);
  return log;
}

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__canariForeground = true;
});

afterEach(() => {
  foregroundEdge(true);
  vi.restoreAllMocks();
});

describe('loadExistingConversations when the suspension cut the catch-up', () => {
  it('says the user group list was cut at info, never the [WARN] line', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failure = cutBySuspension();
    const log = await restore({
      getUserGroups: vi.fn(async () => {
        throw failure;
      }),
    });
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.includes("cut by the app's suspension"))).toBe(true);
    expect(lines.some((l) => l.includes('[WARN] getUserGroups unavailable'))).toBe(false);
  });

  it('keeps the [WARN] line for a transport failure the suspension did not cut', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = await restore({
      getUserGroups: vi.fn(async () => {
        throw new TransportFailureError(new TypeError('Failed to fetch'));
      }),
    });
    expect(
      log.mock.calls.some((c) => String(c[0]).includes('[WARN] getUserGroups unavailable'))
    ).toBe(true);
  });

  it('says the history batch was cut at info, with no warning', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failure = cutBySuspension();
    await restore({
      // Held: the batch primes only the groups the replay would walk.
      getLocalGroups: vi.fn(() => ['g1']),
      fetchHistoryBatch: vi.fn(async () => {
        throw failure;
      }),
    });
    expect(info.mock.calls.some((c) => String(c[0]).includes('batch history was cut'))).toBe(true);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('[CATCHUP]'))).toBe(false);
  });
});
