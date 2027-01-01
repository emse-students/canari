// @vitest-environment happy-dom
/**
 * The delivery-queue barrier is owed only to a walk that has a row to process.
 *
 * It waits for the WHOLE mailbox, so at boot it is the drain of every other conversation's frames.
 * A walk whose first page is empty processes nothing, and used to pay it anyway: on a 189
 * conversation account that is 189 whole-mailbox waits to learn "nothing new" (owner web log 1.8.3,
 * 17-112 s). Counted, never timed: the bench below is 189 walks and asserts the number of barriers.
 */
import { createMlsServiceStub } from '$lib/mls-client/test/fixtures/mlsServiceStub';
import { toBase64 } from '$lib/utils/hex';
import { replayConversationHistory, resetSeenCipherCacheForTests } from './history';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

const USER = 'user-1';
const CONVERSATIONS = 189;

const row = (n: number) => ({
  id: `${1786655250946 + n}-0`,
  sender_id: 'peer',
  sender_device_id: 'peer-device',
  content: toBase64(new Uint8Array([n, 2, 3])),
  timestamp: String(1786655250946 + n),
});

beforeEach(() => {
  localStorage.clear();
  resetSeenCipherCacheForTests();
  vi.clearAllMocks();
});

/** Walks `groupCount` conversations serially, each primed with `rowsOf(index)`. */
const walkAll = async (groupCount: number, rowsOf: (i: number) => ReturnType<typeof row>[]) => {
  const order: string[] = [];
  const mlsService = createMlsServiceStub({
    getLocalGroups: vi
      .fn()
      .mockReturnValue(Array.from({ length: groupCount }, (_, i) => `group-${i}`)),
    getDeviceId: vi.fn().mockReturnValue('device-test'),
    waitForGroupReplayBarrier: vi.fn().mockImplementation(async () => {
      order.push('barrier');
    }),
    createDecryptSession: vi.fn().mockImplementation(async () => {
      order.push('session');
      return {
        decryptPage: vi.fn().mockResolvedValue([{ ok: true, plaintext: null }]),
        finish: vi.fn().mockResolvedValue(undefined),
      };
    }),
    fetchHistory: vi.fn().mockResolvedValue({ rows: [] }),
  });
  for (let i = 0; i < groupCount; i++) {
    await replayConversationHistory({
      mlsService,
      id: `group-${i}`,
      contactName: 'peer',
      userId: USER,
      deviceKey: () => 'device-key',
      storage: null,
      getConversation: () => undefined,
      setConversation: () => undefined,
      messageReactions: new ReactionsByConversation(),
      log: () => undefined,
      primedFirstPage: { rows: rowsOf(i) },
    });
  }
  return { mlsService, order };
};

describe('the delivery-queue barrier of an archive replay', () => {
  it('is not taken by a walk whose first page is empty (189 conversations, nothing new)', async () => {
    const { mlsService } = await walkAll(CONVERSATIONS, () => []);

    expect(mlsService.waitForGroupReplayBarrier).not.toHaveBeenCalled();
  });

  it('is still taken once, before the session opens, by a walk that has a row', async () => {
    const { mlsService, order } = await walkAll(1, () => [row(1)]);

    expect(mlsService.waitForGroupReplayBarrier).toHaveBeenCalledTimes(1);
    expect(order.slice(0, 2)).toEqual(['barrier', 'session']);
  });

  it('is paid only by the walks that have something: 3 of 189', async () => {
    const { mlsService } = await walkAll(CONVERSATIONS, (i) => (i % 63 === 0 ? [row(i)] : []));

    expect(mlsService.waitForGroupReplayBarrier).toHaveBeenCalledTimes(3);
  });
});
