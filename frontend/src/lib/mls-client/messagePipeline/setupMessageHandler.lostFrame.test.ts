// @vitest-environment happy-dom
/**
 * A frame lost to a rewound sender must trigger a RECONCILIATION, and nothing durable may stop it.
 *
 * The defect this pins shipped and was measured on prod (2026-08-10): the receiver logged twelve
 * `LOST frame` lines and solicited nothing, because `handleConsumedGeneration` opened with
 * `if (isAwaitingHistory(...)) return`. That marker was DURABLE - it survived reloads and sessions
 * and was cleared only by an empty diff - so the reasoning "while it stands, this group is already
 * being reconciled" quietly became "a group that has ever been broken never asks again from this
 * path", and recovery fell back to the fifteen-minute sweep.
 *
 * The marker is gone. Deciding whether asking would duplicate one belongs to `reconcileGroup` alone,
 * which coalesces a burst and forgets it - nothing survives the session to gate a later edge.
 */
vi.mock('$lib/utils/hex', () => ({
  saveMlsState: vi.fn().mockResolvedValue(undefined),
  saveMlsStateEncrypted: vi.fn().mockResolvedValue(undefined),
  purgeLegacyPlainMlsState: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('$lib/utils/chat/recovery', () => ({
  requestReAdd: vi.fn().mockResolvedValue(undefined),
  cancelReAdd: vi.fn(),
  // Default `false`: the pipeline asks this about every Remove commit, and the suite's subject is
  // the eviction path. The re-admission case has its own tests in `eviction.test.ts`.
  reAddIsInFlight: vi.fn(() => false),
  resetReAddCooldowns: vi.fn(),
}));

vi.mock('$lib/crypto/ChannelKeyVault', () => ({
  channelKeyManager: {
    getVault: vi.fn(() => ({ rotateKey: vi.fn().mockResolvedValue(undefined) })),
    decryptMessage: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
  },
}));

vi.mock('$lib/services/ChannelService', () => ({
  ChannelService: class MockChannelService {
    markKeyDistributionReceived = vi.fn().mockResolvedValue(undefined);
    ackKeyDistribution = vi.fn().mockResolvedValue(undefined);
    getChannelKeyBootstrap = vi.fn();
    sendMessage = vi.fn().mockResolvedValue(undefined);
  },
}));

vi.mock('$lib/utils/chat/historyReconcile', () => ({
  raiseReconcile: vi.fn().mockResolvedValue(true),
  isReconcileRaised: vi.fn().mockReturnValue(false),
}));

import { setupMessageHandler } from './setupMessageHandler';
import { raiseReconcile as reconcileGroup } from '$lib/utils/chat/historyReconcile';
import { requestReAdd } from '$lib/utils/chat/recovery';
import { noteGroupTreeChanged } from '$lib/utils/chat/groupTreeMembers';
import { frameFingerprint } from '../inboundFrameLedger';
import {
  hasHistoryFrameBeenConsumed,
  markHistoryFrameConsumed,
  resetSeenCipherCacheForTests,
} from '$lib/utils/chat/history';
import { encodeAppMessage, mkCallHangup, mkText } from '$lib/proto/codec';
import { createMlsServiceStub } from '../test/fixtures/mlsServiceStub';
import {
  createTestConversations,
  createTestMessageReactions,
  emptyConversation,
} from '../test/fixtures/conversationMap';

const groupId = '22222222-2222-4222-8222-222222222222';

/** The exact OpenMLS wording `classifyIncomingDecryptError` keys on. */
const SECRET_REUSE = 'ValidationError(UnableToDecrypt(SecretTreeError(SecretReuseError)))';

function baseDeps(overrides: Record<string, unknown> = {}) {
  return {
    mlsService: createMlsServiceStub({
      getUserGroups: vi.fn().mockResolvedValue([{ groupId, name: 'Test', isGroup: true }]),
      // The group is KNOWN locally - this is the rewound-sender case, not a missing Welcome.
      getLocalGroups: vi.fn().mockReturnValue([groupId]),
      processIncomingMessage: vi.fn().mockRejectedValue(new Error(SECRET_REUSE)),
    }),
    storage: null,
    userId: 'user-a',
    deviceKey: () => 'device-key',
    historyBaseUrl: 'https://hist',
    conversations: createTestConversations([
      [groupId, emptyConversation(groupId, { lifecycle: 'active' })],
    ]),
    messageReactions: createTestMessageReactions(),
    recoveryTimers: new Map(),
    getSelectedContact: () => null,
    setSelectedContact: vi.fn(),
    saveConversation: vi.fn().mockResolvedValue(undefined),
    addMessageToChat: vi.fn().mockResolvedValue(undefined),
    loadHistoryForConversation: vi.fn().mockResolvedValue(undefined),
    log: vi.fn(),
    ...overrides,
  };
}

/** Feeds one inbound application frame and returns what the handler answered. */
async function deliver(
  deps: ReturnType<typeof baseDeps>,
  body: number[],
  meta?: { queuedCreatedAt?: number; queuedMessageId?: string }
): Promise<boolean> {
  setupMessageHandler(deps as never);
  const onMsg = (deps.mlsService as never as { onMessage: { mock: { calls: unknown[][] } } })
    .onMessage.mock.calls[0][0] as (
    a: string,
    b: Uint8Array,
    c?: string,
    d?: boolean,
    e?: Uint8Array,
    f?: boolean,
    g?: unknown
  ) => Promise<boolean>;
  return onMsg('peer-user', new Uint8Array(body), groupId, false, undefined, false, meta);
}

/**
 * The other half of the same question, and the one that was missing (WP-FALSELOSS-2).
 *
 * A frame can have its generation consumed by the ARCHIVE REPLAY as well as by live delivery, and
 * the two leave their marks in different places: the replay in the durable per-group set, live
 * delivery in that same set AND in an in-memory ring. Consulting only the ring - which is what this
 * handler did - means a frame the replay decrypted seconds earlier arrives on the wire, matches
 * nothing, and is reported LOST for a message the user is looking at.
 */
describe('a frame this device has already read', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetSeenCipherCacheForTests();
  });

  it('is a silent duplicate, and asks for no repair, when the archive replay consumed it', async () => {
    const body = [5, 6, 7];
    // Exactly what the replay writes when a frame of its page decrypts: the frame's own bytes, in
    // the durable set. It is keyed on the bytes because no identifier survives both paths.
    markHistoryFrameConsumed('user-a', groupId, frameFingerprint(new Uint8Array(body)));
    const deps = baseDeps();

    expect(await deliver(deps, body)).toBe(true);

    expect(vi.mocked(reconcileGroup)).not.toHaveBeenCalled();
  });

  it('still reconciles when the mark belongs to a DIFFERENT frame - the trigger is not being suppressed', async () => {
    // The distinction the whole ledger exists to make, and the reason this is not a mute button: a
    // consumed generation with bytes nobody has read is a real loss, and it must still ask.
    markHistoryFrameConsumed('user-a', groupId, frameFingerprint(new Uint8Array([1, 1, 1])));
    const deps = baseDeps();

    expect(await deliver(deps, [5, 6, 7])).toBe(true);

    expect(vi.mocked(reconcileGroup)).toHaveBeenCalledWith(
      deps.mlsService,
      groupId,
      expect.any(Function)
    );
  });

  /**
   * BOTH LINES MUST NAME THE FRAME, or the pair cannot be compared after the fact.
   *
   * A spent generation has two possible causes and the log cannot tell them apart from the
   * generation number alone, because that number is identical in both: a frame some path here
   * consumed without recording it (ours), or two different ciphertexts genuinely sent at one
   * generation (the sender's ratchet rewound, theirs). The fingerprint is the discriminator - same
   * value on both lines means a ledger gap, two values at one generation means reuse.
   *
   * Pinned because it reads as decoration and would be trimmed as noise. On 2026-08-14 its absence
   * cost a live console tail on the right browser at the right second, which is not something a
   * later reader, or a user, can go back and take.
   */
  it('names the frame on both the duplicate line and the lost line', async () => {
    const body = [5, 6, 7];
    const fingerprint = frameFingerprint(new Uint8Array(body));

    const dup = baseDeps();
    markHistoryFrameConsumed('user-a', groupId, fingerprint);
    await deliver(dup, body);

    // The ledger is process-wide, so the mark just written would make the second delivery a
    // duplicate too, and this test would pass while proving only half of what it claims.
    localStorage.clear();
    resetSeenCipherCacheForTests();

    const lost = baseDeps();
    await deliver(lost, body);

    const said = (deps: ReturnType<typeof baseDeps>, needle: string) =>
      vi
        .mocked(deps.log)
        .mock.calls.map(String)
        .find((line) => line.includes(needle));

    expect(said(dup, 'Duplicate delivery')).toContain(fingerprint);
    expect(said(lost, 'LOST frame')).toContain(fingerprint);
  });
});

describe('a frame lost to a rewound sender', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetSeenCipherCacheForTests();
  });

  it('reconciles the conversation, with nothing durable able to suppress it', async () => {
    const deps = baseDeps();

    expect(await deliver(deps, [9, 9, 9])).toBe(true);

    // The regression: with a marker consulted as "have I already asked", this was never reached.
    expect(vi.mocked(reconcileGroup)).toHaveBeenCalledWith(
      deps.mlsService,
      groupId,
      expect.any(Function)
    );
  });

  it('still ACKs the frame - it can never decrypt, so retrying it forever is dead weight', async () => {
    expect(await deliver(baseDeps(), [7, 7])).toBe(true);
  });
});

/**
 * The same policy, reached from the OTHER end of the ratchet.
 *
 * `mls-core` answered `Ok(None)` for an application frame from an epoch already past, which reads
 * as "no application payload" - indistinguishable from a commit echo - so none of the above ran
 * and the loss left no trace at all. Measured on prod 2026-08-11 (HEAL-W2): the message was ACKed
 * off the server, and the only line it produced was one a routine handshake also produces.
 */
describe('a frame from an epoch whose secrets are gone', () => {
  /** The marker `mls-core` emits, and the only thing the TS side ever sees of that decision. */
  const PAST_EPOCH = 'Process error: past epoch application frame [msg_epoch=1, group_epoch=4]';

  const pastEpochDeps = () =>
    baseDeps({
      mlsService: createMlsServiceStub({
        getUserGroups: vi.fn().mockResolvedValue([{ groupId, name: 'Test', isGroup: true }]),
        getLocalGroups: vi.fn().mockReturnValue([groupId]),
        processIncomingMessage: vi.fn().mockRejectedValue(new Error(PAST_EPOCH)),
      }),
    });

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetSeenCipherCacheForTests();
  });

  it('reconciles and ACKs, exactly like a consumed generation', async () => {
    const deps = pastEpochDeps();

    expect(await deliver(deps, [4, 4, 4])).toBe(true);

    expect(vi.mocked(reconcileGroup)).toHaveBeenCalledWith(
      deps.mlsService,
      groupId,
      expect.any(Function)
    );
  });

  /**
   * THE DEVICE'S OWN WITHHELD WINDOWS: a past-epoch frame the server queued inside one of them is
   * not a loss. One outside every window still is - including one from before a removal.
   */
  const withWindows = (windows: Array<{ from: number; until: number | null }>) =>
    baseDeps({
      mlsService: createMlsServiceStub({
        getUserGroups: vi.fn().mockResolvedValue([{ groupId, name: 'Test', isGroup: true }]),
        getLocalGroups: vi.fn().mockReturnValue([groupId]),
        processIncomingMessage: vi.fn().mockRejectedValue(new Error(PAST_EPOCH)),
        getGroupWithheld: vi.fn(async () => new Map([['user-a', windows]])),
      }),
    });

  it('does not reconcile for a frame queued inside a withheld window, but still ACKs it', async () => {
    const deps = withWindows([{ from: 0, until: 5000 }]);

    expect(await deliver(deps, [4, 4, 4], { queuedCreatedAt: 4000 })).toBe(true);

    expect(vi.mocked(reconcileGroup)).not.toHaveBeenCalled();
  });

  it('STILL reconciles for a frame from before a removal: the device was entitled then', async () => {
    // Member from the start, removed at 10000, re-admitted at 20000: the only window is
    // [10000, 20000), so a frame queued at 5000 is a genuine loss.
    const deps = withWindows([{ from: 10000, until: 20000 }]);

    expect(await deliver(deps, [4, 4, 4], { queuedCreatedAt: 5000 })).toBe(true);

    expect(vi.mocked(reconcileGroup)).toHaveBeenCalled();
  });

  it('excuses a frame queued inside an OPEN window (until: null)', async () => {
    const deps = withWindows([{ from: 1000, until: null }]);

    expect(await deliver(deps, [4, 4, 4], { queuedCreatedAt: 4000 })).toBe(true);

    expect(vi.mocked(reconcileGroup)).not.toHaveBeenCalled();
  });

  /**
   * THE DRAIN APPLIES FRAMES ONE BY ONE, so nothing is ever in flight together: sharing a read only
   * while it is in flight (the previous design, tested with Promise.all) shared nothing in the real
   * drain, and every past-epoch frame paid its own request (~80% of a 378 s catch-up). The read is
   * kept for the lifetime of the drain's window, SEQUENTIALLY as the drain applies it.
   */
  const handlerOf = (deps: ReturnType<typeof baseDeps>) => {
    setupMessageHandler(deps as never);
    const svc = deps.mlsService as never as {
      onMessage: { mock: { calls: unknown[][] } };
      addBulkIngestObserver: { mock: { calls: unknown[][] } };
    };
    const onMsg = svc.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;
    const observers = svc.addBulkIngestObserver.mock.calls.map(
      (c) =>
        c[0] as { onBulkIngestStart: (p: unknown) => void; onBulkIngestEnd: (p: unknown) => void }
    );
    // The handler registers the drain's own observer last.
    const drain = observers[observers.length - 1];
    return {
      frame: (n: number, queuedCreatedAt = 4000) =>
        onMsg('peer-user', new Uint8Array([n, n + 1, 7]), groupId, false, undefined, false, {
          queuedCreatedAt,
        }),
      startDrain: () => drain.onBulkIngestStart({}),
      endDrain: () => drain.onBulkIngestEnd({}),
    };
  };
  const withheldOf = (deps: ReturnType<typeof baseDeps>) =>
    (deps.mlsService as never as { getGroupWithheld: ReturnType<typeof vi.fn> }).getGroupWithheld;

  it('reads the windows ONCE for 50 SEQUENTIAL frames of one group inside a drain', async () => {
    const deps = withWindows([{ from: 0, until: 5000 }]);
    const h = handlerOf(deps);
    h.startDrain();

    for (let n = 0; n < 50; n++) expect(await h.frame(n * 2)).toBe(true);

    expect(withheldOf(deps)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reconcileGroup)).not.toHaveBeenCalled();
  });

  it('reads again once the drain is over: nothing outlives its window', async () => {
    const deps = withWindows([{ from: 0, until: 5000 }]);
    const h = handlerOf(deps);
    h.startDrain();
    await h.frame(1);
    h.endDrain();
    await h.frame(3);

    expect(withheldOf(deps)).toHaveBeenCalledTimes(2);
  });

  it('keeps nothing when no drain is open: a lone live frame reads afresh each time', async () => {
    const deps = withWindows([{ from: 0, until: 5000 }]);
    const h = handlerOf(deps);

    await h.frame(1);
    await h.frame(3);

    expect(withheldOf(deps)).toHaveBeenCalledTimes(2);
  });

  it('reads again after a membership event of that group, inside the same drain', async () => {
    const deps = withWindows([{ from: 0, until: 5000 }]);
    const h = handlerOf(deps);
    h.startDrain();
    await h.frame(1);
    noteGroupTreeChanged(groupId, 'a test commit');
    await h.frame(3);

    expect(withheldOf(deps)).toHaveBeenCalledTimes(2);
  });

  it('does not forget the windows of ANOTHER group on a membership event', async () => {
    const deps = withWindows([{ from: 0, until: 5000 }]);
    const h = handlerOf(deps);
    h.startDrain();
    await h.frame(1);
    noteGroupTreeChanged('33333333-3333-4333-8333-333333333333', 'a test commit');
    await h.frame(3);

    expect(withheldOf(deps)).toHaveBeenCalledTimes(1);
  });

  it('asks the ledgers BEFORE the windows: a frame already read makes no windows request', async () => {
    const body = [4, 5, 7];
    markHistoryFrameConsumed('user-a', groupId, frameFingerprint(new Uint8Array(body)));
    const deps = withWindows([{ from: 0, until: 5000 }]);
    const h = handlerOf(deps);
    h.startDrain();

    expect(await h.frame(4)).toBe(true);

    expect(withheldOf(deps)).not.toHaveBeenCalled();
    expect(vi.mocked(reconcileGroup)).not.toHaveBeenCalled();
  });

  it('names the path that WROTE the mark, not always "the archive replay"', async () => {
    const body = [4, 5, 7];
    markHistoryFrameConsumed(
      'user-a',
      groupId,
      frameFingerprint(new Uint8Array(body)),
      'live delivery'
    );
    const deps = withWindows([]);
    const h = handlerOf(deps);

    await h.frame(4);

    const line = vi
      .mocked(deps.log)
      .mock.calls.map(String)
      .find((l) => l.includes('Duplicate delivery'));
    expect(line).toContain('already read by live delivery');
    expect(line).not.toContain('archive replay');
  });

  it('counts the duplicates of a drain per group and says the total ONCE when the window closes', async () => {
    const deps = withWindows([]);
    for (let n = 0; n < 5; n++) {
      markHistoryFrameConsumed(
        'user-a',
        groupId,
        frameFingerprint(new Uint8Array([n * 2, n * 2 + 1, 7])),
        'live delivery'
      );
    }
    const h = handlerOf(deps);
    h.startDrain();
    for (let n = 0; n < 5; n++) await h.frame(n * 2);

    const lines = () => vi.mocked(deps.log).mock.calls.map(String);
    expect(lines().filter((l) => l.includes('Duplicate delivery'))).toHaveLength(0);

    h.endDrain();

    const totals = lines().filter((l) => l.includes('5 duplicate deliveries'));
    expect(totals).toHaveLength(1);
    expect(totals[0]).toContain('5 live delivery');
  });

  it('does NOT mark a frame excused by a withheld window: the replay excuses it itself and the seen ledger keeps its room', async () => {
    const deps = withWindows([{ from: 0, until: 5000 }]);
    const h = handlerOf(deps);
    await h.frame(8);

    expect(vi.mocked(reconcileGroup)).not.toHaveBeenCalled();
    expect(
      hasHistoryFrameBeenConsumed('user-a', groupId, frameFingerprint(new Uint8Array([8, 9, 7])))
    ).toBe(false);
  });

  /**
   * A GENUINE LOSS IS NEVER MARKED DURABLY: its reconcile request lives in memory only, so the archive
   * replay re-walking the frame in a later session is what raises it again if this session's request
   * died (nobody elected, the app closed). A mark would destroy request and evidence together.
   */
  it('does NOT mark a genuinely lost frame: a later session still sees it and raises the reconcile', async () => {
    const deps = withWindows([{ from: 0, until: 5000 }]);
    const h = handlerOf(deps);
    await h.frame(8, 6000);

    expect(vi.mocked(reconcileGroup)).toHaveBeenCalled();
    expect(
      hasHistoryFrameBeenConsumed('user-a', groupId, frameFingerprint(new Uint8Array([8, 9, 7])))
    ).toBe(false);
  });

  it('does not keep a FAILED windows read for the drain at first: the next frame asks once more, a second failure is kept', async () => {
    const deps = withWindows([{ from: 0, until: 5000 }]);
    const withheld = withheldOf(deps);
    withheld.mockRejectedValue(new Error('server down'));
    const h = handlerOf(deps);
    h.startDrain();

    for (let n = 0; n < 5; n++) await h.frame(n * 2);

    // First failure retried on the next frame, second failure kept: 2 requests for 5 frames.
    expect(withheld).toHaveBeenCalledTimes(2);
  });

  it('still reconciles for a frame queued after every window', async () => {
    const deps = withWindows([{ from: 0, until: 5000 }]);

    expect(await deliver(deps, [4, 4, 4], { queuedCreatedAt: 6000 })).toBe(true);

    expect(vi.mocked(reconcileGroup)).toHaveBeenCalled();
  });

  it('still reconciles when the windows cannot be read: a failed read excuses nothing', async () => {
    const deps = withWindows([]);
    (deps.mlsService as never as { getGroupWithheld: ReturnType<typeof vi.fn> }).getGroupWithheld =
      vi.fn().mockRejectedValue(new Error('boom'));

    expect(await deliver(deps, [4, 4, 4], { queuedCreatedAt: 4000 })).toBe(true);

    expect(vi.mocked(reconcileGroup)).toHaveBeenCalled();
  });

  it('never re-adds: the group is healthy, only this one frame is unreadable', async () => {
    // A re-add destroys a valid membership, and it would recover nothing - the plaintext is gone
    // locally whatever we do. Only a member still holding the message can produce it again.
    await deliver(pastEpochDeps(), [4, 4, 4]);
    expect(vi.mocked(requestReAdd)).not.toHaveBeenCalled();
  });
});

/**
 * WP-G2-1b: a frame whose envelope names a sender MLS did not verify is REFUSED. It decrypted, so
 * its generation is spent and it is recorded consumed - the replay must never call it a loss - and
 * nothing of it reaches the chat, nor asks for any repair: the group is fine, the envelope lied.
 */
describe('a frame refused for its sender', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetSeenCipherCacheForTests();
  });

  it('is acknowledged, recorded consumed, shown to nobody, and repairs nothing', async () => {
    const { SenderMismatchError } = await import('../verifiedSender');
    const { hasHistoryFrameBeenConsumed } = await import('$lib/utils/chat/history');
    const body = [9, 8, 7];
    const deps = baseDeps();
    vi.mocked(deps.mlsService.processIncomingMessage).mockRejectedValue(
      new SenderMismatchError(groupId, 'user')
    );

    expect(await deliver(deps, body)).toBe(true);

    expect(
      hasHistoryFrameBeenConsumed('user-a', groupId, frameFingerprint(new Uint8Array(body)))
    ).toBe(true);
    expect(deps.addMessageToChat).not.toHaveBeenCalled();
    expect(vi.mocked(reconcileGroup)).not.toHaveBeenCalled();
    expect(vi.mocked(requestReAdd)).not.toHaveBeenCalled();
  });
});

/**
 * A FRAME WHOSE DISPATCH THREW (review of #3851): it decrypted, so its generation is spent, and its
 * effect never landed. The server keeps it (not acknowledged), and its next copy fails
 * `SecretReuseError` - which must read as a LOSS and raise the reconcile, never as a duplicate.
 */
describe('a frame redelivered after its dispatch threw', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetSeenCipherCacheForTests();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const opened = (msg: Parameters<typeof encodeAppMessage>[0]) => ({
    plaintext: encodeAppMessage(msg),
    author: 'unsigned',
  });

  it('a frame carrying no message: its copy is a LOSS, reconciled once, and its durable mark is gone', async () => {
    const body = [8, 1, 4];
    const deps = baseDeps({
      onCallSignal: () => {
        throw new Error('call service torn down');
      },
    });
    vi.mocked(deps.mlsService.processIncomingMessage)
      .mockResolvedValueOnce(opened(mkCallHangup('call-1')) as never)
      .mockRejectedValue(new Error(SECRET_REUSE));

    // Withheld: the server keeps the frame.
    expect(await deliver(deps, body)).toBe(false);
    // The durable mark is taken back: a reload's copy is judged a loss too.
    expect(
      hasHistoryFrameBeenConsumed('user-a', groupId, frameFingerprint(new Uint8Array(body)))
    ).toBe(false);

    expect(await deliver(deps, body)).toBe(true);
    expect(vi.mocked(reconcileGroup)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deps.log).mock.calls.map(String).join(' | ')).toContain('its dispatch threw');
  });

  // THE CHECKPOINT-BEFORE-RETRACTION RACE (review of #4382): a checkpoint taken during the dispatch
  // made the mark durable; the retraction must be followed by one that writes it away, or a kill
  // before the next checkpoint brings the mark back and the copy is acked as a duplicate.
  it('a checkpoint taken during the dispatch is followed by one written after the retraction', async () => {
    const body = [8, 1, 6];
    const fp = frameFingerprint(new Uint8Array(body));
    const markAtCheckpoint: boolean[] = [];
    const deps = baseDeps({
      onCallSignal: () => {
        void deps.mlsService.persistCheckpoint();
        throw new Error('call service torn down');
      },
    });
    vi.mocked(deps.mlsService.persistCheckpoint).mockImplementation(async () => {
      markAtCheckpoint.push(hasHistoryFrameBeenConsumed('user-a', groupId, fp));
    });
    vi.mocked(deps.mlsService.processIncomingMessage).mockResolvedValueOnce(
      opened(mkCallHangup('call-2')) as never
    );

    expect(await deliver(deps, body)).toBe(false);
    await vi.waitFor(() => expect(markAtCheckpoint.length).toBeGreaterThanOrEqual(2));
    // The first saw the mark (the race); the last was taken after the retraction.
    expect(markAtCheckpoint[0]).toBe(true);
    expect(markAtCheckpoint.at(-1)).toBe(false);
  });

  it('a MESSAGE whose add threw keeps its marks - the messaging layer keeps its row, so its copy is a duplicate', async () => {
    const body = [8, 1, 5];
    const deps = baseDeps({
      addMessageToChat: vi.fn().mockRejectedValue(new Error('store closed')),
    });
    vi.mocked(deps.mlsService.processIncomingMessage)
      .mockResolvedValueOnce(opened(mkText('hello')) as never)
      .mockRejectedValue(new Error(SECRET_REUSE));

    expect(await deliver(deps, body)).toBe(false);
    expect(await deliver(deps, body)).toBe(true);

    expect(vi.mocked(reconcileGroup)).not.toHaveBeenCalled();
  });
});
