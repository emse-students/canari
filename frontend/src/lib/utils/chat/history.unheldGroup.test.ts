// @vitest-environment happy-dom
/**
 * AN ARCHIVE REPLAY OF A GROUP THIS DEVICE DOES NOT HOLD CONSUMES NOTHING (principle 2).
 *
 * The scenario it closes: a device admitted at epoch N, a peer sends M1 at N, the device's first
 * replay runs before its Welcome has landed. Every frame was refused (`Group not found`) and the
 * walk's `finally` consumed each refusal - row marked seen, stream cursor past it - so the replay the
 * landing fires started AFTER M1, which then existed here only if a peer re-sent it. Now that first
 * replay fetches nothing, opens no session, consumes nothing and says so once; the replay after the
 * landing reads M1 and stores its row (the landing's trigger is pinned by
 * `welcomeProcessedReplay.test.ts`). And a held set that is UNKNOWN is not read as "not held" either
 * way: the walk is not run, and the line accuses.
 */
import { createMlsServiceStub } from '$lib/mls-client/test/fixtures/mlsServiceStub';
import { encodeAppMessage, mkText } from '$lib/proto/codec';
import { toBase64 } from '$lib/utils/hex';
import {
  hasHistoryFrameBeenConsumed,
  readHistoryStreamCursor,
  replayConversationHistory,
  resetSeenCipherCacheForTests,
} from './history';
import { frameFingerprint } from '$lib/mls-client/inboundFrameLedger';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

const USER = 'user-1';
const GROUP = 'group-admitted-at-n';
const M1_ID = '1786655250946-0';
const m1Bytes = new Uint8Array([0x4d, 0x31, 0x00, 0x01, 0x02]);
const m1Plaintext = encodeAppMessage({
  ...mkText('M1, sent at the admission epoch'),
  messageId: 'm-1',
});
const m1Row = {
  id: M1_ID,
  sender_id: 'peer',
  sender_device_id: 'peer-device',
  content: toBase64(m1Bytes),
  timestamp: String(1786655250946),
};

beforeEach(() => {
  localStorage.clear();
  resetSeenCipherCacheForTests();
  vi.clearAllMocks();
});

/** A device whose MLS state holds `held` - the join has landed exactly when GROUP is in it. */
function device(held: string[], heldKnown = true) {
  // Before the landing mls-core refuses every frame of the group, as it did in the field.
  const decryptPage = vi.fn(async (frames: Uint8Array[]) =>
    frames.map(() =>
      held.includes(GROUP)
        ? { ok: true, plaintext: m1Plaintext, sender: 'peer:peer-device' }
        : { ok: false, error: 'Group not found' }
    )
  );
  const finish = vi.fn().mockResolvedValue(true);
  const createDecryptSession = vi.fn().mockResolvedValue({ decryptPage, finish });
  const fetchHistory = vi.fn(async (_id: string, after?: string) => ({
    rows: after === M1_ID ? [] : [m1Row],
    head: M1_ID,
  }));
  const waitForGroupReplayBarrier = vi.fn().mockResolvedValue(undefined);
  const mlsService = createMlsServiceStub({
    getLocalGroups: vi.fn().mockReturnValue(held),
    heldGroupsKnown: vi.fn().mockReturnValue(heldKnown),
    getDeviceId: vi.fn().mockReturnValue('this-device'),
    createDecryptSession,
    fetchHistory,
    waitForGroupReplayBarrier,
  });
  return { mlsService, decryptPage, createDecryptSession, fetchHistory, waitForGroupReplayBarrier };
}

/** A store that keeps what the walk writes: the rows it adds are what a reader will see. */
function store() {
  const written: Array<{ id: string; content: string }> = [];
  return {
    written,
    storage: {
      getMessages: vi.fn().mockResolvedValue([]),
      countMessages: vi.fn(async () => written.length),
      saveMessages: vi.fn(),
      saveMessagesIfAbsent: vi.fn(async (rows: Array<{ id: string; content: string }>) => {
        written.push(...rows);
        return new Set();
      }),
      getPendingMutations: vi.fn().mockResolvedValue({ entries: [], unreadable: 0 }),
    },
  };
}

async function replay(
  mlsService: ReturnType<typeof device>['mlsService'],
  storage: ReturnType<typeof store>['storage'] | null = null,
  log = vi.fn()
) {
  const commit = await replayConversationHistory({
    mlsService,
    id: GROUP,
    contactName: GROUP,
    userId: USER,
    deviceKey: () => 'device-key',
    storage: storage as never,
    getConversation: () => undefined,
    setConversation: () => undefined,
    messageReactions: new ReactionsByConversation(),
    log,
  });
  // What `withMlsBulkIngest` does once the covering checkpoint landed.
  commit?.();
  return { commit, log };
}

describe('the archive replay of a group this device does not hold', () => {
  it('fetches nothing, opens no session, consumes nothing, and says so once', async () => {
    const before = device([]);

    const { commit, log } = await replay(before.mlsService);

    expect(commit).toBeUndefined();
    expect(before.fetchHistory).not.toHaveBeenCalled();
    expect(before.waitForGroupReplayBarrier).not.toHaveBeenCalled();
    expect(before.createDecryptSession).not.toHaveBeenCalled();
    expect(readHistoryStreamCursor(USER, GROUP)).toBeUndefined();
    expect(hasHistoryFrameBeenConsumed(USER, GROUP, frameFingerprint(m1Bytes))).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).toContain('held: false');
  });

  it('leaves M1 to the replay after the join lands, which reads it and stores its row', async () => {
    await replay(device([]).mlsService);

    // The Welcome landed: the group is held now.
    const after = device([GROUP]);
    const { storage, written } = store();
    await replay(after.mlsService, storage);

    // The walk starts from no cursor, so M1 is fetched and offered to MLS...
    expect(after.fetchHistory.mock.calls[0][1]).toBeUndefined();
    expect(after.decryptPage).toHaveBeenCalledTimes(1);
    expect(after.decryptPage.mock.calls[0][0]).toEqual([m1Bytes]);
    // ...read, recorded spent, and its message row stored.
    expect(hasHistoryFrameBeenConsumed(USER, GROUP, frameFingerprint(m1Bytes))).toBe(true);
    expect(written.map((row) => row.id)).toEqual(['m-1']);
  });

  it('moves the cursor past a decrypted row in the same walk', async () => {
    const held = device([GROUP]);

    await replay(held.mlsService, store().storage);

    // Not on the next replay through the already-seen check: this walk's own commit carries it.
    expect(readHistoryStreamCursor(USER, GROUP)).toBe(M1_ID);
  });
});

describe('the archive replay while the held set is unknown', () => {
  it('is not run, consumes nothing, and accuses the listing - never "held: false"', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // The listing failed: the cache is empty, which says nothing about what is held.
    const unknown = device([], false);

    const { commit, log } = await replay(unknown.mlsService);

    expect(commit).toBeUndefined();
    expect(unknown.fetchHistory).not.toHaveBeenCalled();
    expect(unknown.createDecryptSession).not.toHaveBeenCalled();
    expect(readHistoryStreamCursor(USER, GROUP)).toBeUndefined();
    expect(log).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toContain('held: unknown - the group listing failed');
    error.mockRestore();
  });
});
