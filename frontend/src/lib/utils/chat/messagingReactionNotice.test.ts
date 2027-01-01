/**
 * THE CALL SITE THAT PINS `frameRings` (review of #5555): a placed reaction owes `notify-reaction` for
 * the author's OLDER devices and states that its frame carries the hint, so the server skips the
 * devices the frame rings. Without the statement an iOS device at wake version 3 is rung twice (the
 * legacy push's hashed collapse id and the extension's own key never collapse); with it stated for a
 * frame that has no hint, the author would be told nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { oweAndSend, enqueue } = vi.hoisted(() => ({
  oweAndSend: vi.fn(async () => 'sent'),
  enqueue: vi.fn(async () => undefined),
}));

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  appendLog: () => {},
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
}));
vi.mock('./reactionNoticeOwed', () => ({
  owePushToAuthor: oweAndSend,
  forgetPushToAuthor: vi.fn(),
}));
vi.mock('./outbox', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./outbox')>()),
  enqueueOutboxMessage: enqueue,
}));

import { addReaction } from './messaging';
import type { Conversation } from '$lib/types';

const deps = (messages: unknown[]) => ({
  mlsService: {} as never,
  userId: 'me',
  deviceKeyB64: 'k',
  conversation: {
    id: 'g1',
    name: 'alice',
    lifecycle: 'active',
    messages,
  } as unknown as Conversation,
});

beforeEach(() => {
  oweAndSend.mockClear();
  enqueue.mockClear();
});

describe('addReaction owes the legacy notice', () => {
  it("states frameRings: true for a reaction to somebody else's held message", async () => {
    await addReaction('m1', '\u{1f44d}', 5, deps([{ id: 'm1', senderId: 'author-1' }]));
    expect(oweAndSend).toHaveBeenCalledTimes(1);
    expect(oweAndSend.mock.calls[0]).toEqual([
      'me',
      expect.objectContaining({
        groupId: 'g1',
        targetSenderId: 'author-1',
        messageId: 'm1',
        frameRings: true,
      }),
    ]);
  });

  it('owes nothing for a message this device does not hold (its frame names no author, so it carries no hint)', async () => {
    await addReaction('m9', '\u{1f44d}', 5, deps([]));
    expect(oweAndSend).not.toHaveBeenCalled();
  });

  it('owes nothing for a reaction to my own message', async () => {
    await addReaction('m2', '\u{1f44d}', 5, deps([{ id: 'm2', senderId: 'me' }]));
    expect(oweAndSend).not.toHaveBeenCalled();
  });
});
