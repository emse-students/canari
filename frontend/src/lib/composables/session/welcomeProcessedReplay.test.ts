/**
 * A LANDED WELCOME REPLAYS ITS GROUP, FORCED (`answerWelcomeProcessed`).
 *
 * An archive replay of a group this device does not hold consumes nothing and leaves its cursor where
 * it was (`history.unheldGroup.test.ts`): the frames sent from the Welcome's epoch on wait for the
 * join. That is only half of the guarantee - the other half is that a replay RUNS once the join has
 * landed, without waiting for the user to open the conversation or for the next cold start. This
 * pins it: the event of the landing itself asks for the load, and asks for it forced, so a load
 * already in flight (started before the join, against a state that did not hold the group) is not
 * taken for it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMlsService } from '$lib/mls-client/IMlsService';

const reconcileGroup = vi.hoisted(() => vi.fn());

vi.mock('$lib/utils/chat/historyReconcile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/chat/historyReconcile')>()),
  reconcileGroup,
}));

const { answerWelcomeProcessed } = await import('./sessionAuth');

const GROUP = 'group-admitted-at-n';

function callbacks(held: string[]) {
  const conversations = new Map(held.map((id) => [id, { id }]));
  return {
    log: vi.fn(),
    conversations: conversations as never,
    saveConversation: vi.fn().mockResolvedValue(undefined),
    loadAndRestoreConversations: vi.fn().mockResolvedValue(undefined),
    onLoadHistoryForConversation: vi.fn().mockResolvedValue(undefined),
  };
}

const ctx = { getUserId: () => 'member' };
const mls = {} as IMlsService;

describe('the history load a processed Welcome owes', () => {
  beforeEach(() => {
    reconcileGroup.mockReset().mockResolvedValue(undefined);
  });

  it('a fresh join replays the group, forced, after its reconciliation', async () => {
    const cb = callbacks([GROUP]);

    await answerWelcomeProcessed(mls, ctx, cb, GROUP, true);

    expect(reconcileGroup).toHaveBeenCalledWith(mls, GROUP, cb.log);
    expect(cb.onLoadHistoryForConversation).toHaveBeenCalledTimes(1);
    expect(cb.onLoadHistoryForConversation).toHaveBeenCalledWith(GROUP, GROUP, { force: true });
    // Reconciliation is asked first: it is the fresh join's own catch-up.
    expect(reconcileGroup.mock.invocationCallOrder[0]).toBeLessThan(
      cb.onLoadHistoryForConversation.mock.invocationCallOrder[0]
    );
  });

  it('still replays when the reconciliation throws, and says what failed', async () => {
    const cb = callbacks([GROUP]);
    reconcileGroup.mockRejectedValue(new Error('no member answered'));

    await answerWelcomeProcessed(mls, ctx, cb, GROUP, true);

    expect(cb.onLoadHistoryForConversation).toHaveBeenCalledWith(GROUP, GROUP, { force: true });
    expect(cb.log).toHaveBeenCalledWith(expect.stringContaining('no member answered'));
  });

  it('still replays when the row of a group the map lacks cannot be saved', async () => {
    const cb = callbacks([]);
    cb.saveConversation.mockRejectedValue(new Error('store closed'));

    await answerWelcomeProcessed(mls, ctx, cb, GROUP, true);

    expect(cb.onLoadHistoryForConversation).toHaveBeenCalledWith(GROUP, GROUP, { force: true });
    expect(cb.log).toHaveBeenCalledWith(expect.stringContaining('store closed'));
  });

  it('a redelivered Welcome still replays, and asks no reconciliation', async () => {
    const cb = callbacks([GROUP]);

    await answerWelcomeProcessed(mls, ctx, cb, GROUP, false);

    expect(reconcileGroup).not.toHaveBeenCalled();
    expect(cb.onLoadHistoryForConversation).toHaveBeenCalledWith(GROUP, GROUP, { force: true });
  });
});
