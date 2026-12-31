// @vitest-environment happy-dom
// Same import-cycle break as the other BaseMlsService specs (auth store -> composables ->
// mlsService -> subclasses -> BaseMlsService).
vi.mock('$lib/services/TauriMlsService', () => ({ TauriMlsService: class {} }));
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));
/** Whether this tab leads - read by the gate at the start and by the latch at the put. */
const tab = vi.hoisted(() => ({ leads: true }));
vi.mock('$lib/mls-client/stateAuthority', async (original) => ({
  ...(await original<typeof import('$lib/mls-client/stateAuthority')>()),
  refusesCommitsHere: () => !tab.leads,
}));

// The history marks are staged by `history.ts`; here they are a stand-in that stages ONE known mark,
// so a case can follow it into the write.
const stagePendingHistoryMarks = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/chat/historySeenLedger', () => ({
  stagePendingHistoryMarks,
  forgetSeenCipherCaches: vi.fn(),
  noteFrameConsumed: vi.fn(),
}));

import { CheckpointTurns } from '$lib/mls-client/checkpointTurns';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { closeMlsDb } from '$lib/utils/hex';
import { noteFrameEmitted } from '$lib/mls-client/sendRatchetLedger';
import {
  hydrateStateLedgers,
  readStateLedger,
  resetStateLedgersForTests,
  stageStateLedger,
  STATE_LEDGER,
  takeStagedStateLedgers,
  type StateLedgerChanges,
} from '$lib/mls-client/stateLedgers';
import { BaseMlsService } from './BaseMlsService';
import { RowsOwedLedger } from '$lib/mls-client/rowsOwed';
import { isEnrolmentPending, markEnrolmentPending } from '$lib/mls-client/enrolmentMark';

/**
 * ONE WRITE, AND THE LEDGERS THAT DESCRIBE THE STATE TRAVEL INSIDE IT (KILL-2, 2026-10-26).
 *
 * `persistCheckpoint` is the single place this device's state becomes durable, so it is the single
 * place that may declare something durable. Two ledgers depend on that declaration: the send ledger's
 * `persisted` counts and the history replay's marks. Until 2026-10-26 they were written to
 * `localStorage` AFTER the write - the survivable order of two stores, and a window as long as the
 * seconds `localStorage` waits before it reaches the disk. A browser killed in it kept the ratchet
 * and lost the marks, and the next walk accused a frame it had read of being lost.
 *
 * These cases defend the seam: the ledgers are staged BEFORE the write and handed TO it, in the same
 * call; a write that fails keeps them for the next one; and nothing is staged before the state opened.
 */
const U = 'u';
const SEEN = STATE_LEDGER.seen('g');

function makeCtx(overrides: Record<string, unknown> = {}) {
  return {
    userId: U,
    deviceId: 'd0',
    enrolmentResumed: false,
    currentDeviceKeyB64: 'k',
    writeCheckpoint: vi.fn().mockResolvedValue(undefined),
    // The re-seal a device-key change runs (`changeDeviceKey`).
    changeDeviceKeyImpl: vi.fn().mockResolvedValue(undefined),
    // The real exclusion of the ratchets whose repair is still owed (none here).
    owedSendBurns: new Map(),
    unprovenSendRatchets: new Set(),
    sendRatchetsNotDurable: BaseMlsService.prototype['sendRatchetsNotDurable'],
    stageCheckpointLedgers: BaseMlsService.prototype['stageCheckpointLedgers'],
    ackOwedFromState: new Set<string>(),
    appliedAwaitingAck: new Map<string, number>(),
    emittedForCheckpoint: BaseMlsService.prototype['emittedForCheckpoint'],
    // No bulk-ingest observer holds rows here (`BaseMlsService.rowsBeforeRatchet.test.ts` owns the hold).
    holdRowsForExport: BaseMlsService.prototype['holdRowsForExport'],
    checkpointBody: BaseMlsService.prototype['checkpointBody'],
    checkpointTurns: new CheckpointTurns(),
    parkWhileHandedOff: async () => {},
    enterHandOffGate: async () => () => {},
    withinHandOffGate: async (_op: string, fn: () => Promise<unknown>) => fn(),
    rowsOwed: new RowsOwedLedger(),
    bulkIngestObservers: [],
    ...overrides,
  };
}

const persist = (ctx: unknown): Promise<void> =>
  (
    BaseMlsService.prototype as unknown as { persistCheckpoint(): Promise<void> }
  ).persistCheckpoint.call(ctx);

/** The ledgers the write was handed - its third argument. */
const handed = (ctx: { writeCheckpoint: ReturnType<typeof vi.fn> }, call = 0) =>
  ctx.writeCheckpoint.mock.calls[call][2] as StateLedgerChanges | undefined;

describe('BaseMlsService.persistCheckpoint', () => {
  beforeEach(async () => {
    await closeMlsDb();
    globalThis.indexedDB = new IDBFactory();
    resetStateLedgersForTests();
    hydrateStateLedgers(U, {});
    tab.leads = true;
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    stagePendingHistoryMarks.mockImplementation((userId: string) => {
      stageStateLedger(userId, SEEN, JSON.stringify(['fp-read']));
      return 1;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('hands the marks and the send counts TO the write that makes the ratchet durable', async () => {
    await noteFrameEmitted(U, 'g', 3);
    const ctx = makeCtx();

    await persist(ctx);

    // With this document's write latch, read at the put (`BaseMlsService.deviceRevoked.test.ts`).
    expect(ctx.writeCheckpoint).toHaveBeenCalledWith(
      'k',
      expect.objectContaining({ isEnded: expect.any(Function) }),
      {
        [SEEN]: JSON.stringify(['fp-read']),
        [STATE_LEDGER.sendPersisted]: JSON.stringify({ 'g@3': 1 }),
      }
    );
    expect(stagePendingHistoryMarks).toHaveBeenCalledWith(U);
  });

  it('a checkpoint that LANDS clears the enrolment mark, and a failed one leaves it', async () => {
    markEnrolmentPending(U, 'd1');
    const failing = makeCtx({
      deviceId: 'd1',
      enrolmentResumed: true,
      writeCheckpoint: vi.fn().mockRejectedValue(new Error('disk full')),
    });
    await expect(persist(failing)).rejects.toThrow('disk full');
    expect(isEnrolmentPending(U, 'd1')).toBe(true);
    expect(failing.enrolmentResumed).toBe(true);

    const landing = makeCtx({ deviceId: 'd1', enrolmentResumed: true });
    await persist(landing);
    expect(isEnrolmentPending(U, 'd1')).toBe(false);
    expect(landing.enrolmentResumed).toBe(false);
  });

  it('stages them BEFORE the write starts - a mark made while it runs is not in it', async () => {
    // The native checkpoint releases the manager once it has exported (2026-10-13), so a replay page
    // can decrypt and mark while the seal and the write run. That mark describes an advance this
    // write does not hold; it stays staged for the next checkpoint.
    const ctx = makeCtx({
      writeCheckpoint: vi.fn().mockImplementation(async () => {
        stageStateLedger(U, STATE_LEDGER.seen('later'), '["fp-later"]');
      }),
    });

    await persist(ctx);

    expect(handed(ctx)).not.toHaveProperty(STATE_LEDGER.seen('later'));
    expect(takeStagedStateLedgers(U)).toEqual({ [STATE_LEDGER.seen('later')]: '["fp-later"]' });
  });

  it('keeps every ledger it handed to a write that FAILED, for the next checkpoint', async () => {
    // A failed write left the state where it was; the client may or may not have taken the values.
    // Re-applying one it took is a no-op, so the next checkpoint carries them all.
    stagePendingHistoryMarks.mockImplementationOnce((userId: string) => {
      stageStateLedger(userId, SEEN, JSON.stringify(['fp-read']));
      return 1;
    });
    stagePendingHistoryMarks.mockImplementation(() => 0);
    const failing = makeCtx({
      writeCheckpoint: vi.fn().mockRejectedValue(new Error('quota exceeded')),
    });

    await expect(persist(failing)).rejects.toThrow('quota exceeded');

    const next = makeCtx();
    await persist(next);
    expect(handed(next)).toEqual({ [SEEN]: JSON.stringify(['fp-read']) });
  });

  it('restages the CURRENT value, not the failed batch, when a key moved since', async () => {
    const failing = makeCtx({
      writeCheckpoint: vi.fn().mockImplementation(async () => {
        stageStateLedger(U, SEEN, JSON.stringify(['fp-read', 'fp-newer']));
        throw new Error('quota exceeded');
      }),
    });

    await expect(persist(failing)).rejects.toThrow('quota exceeded');

    expect(takeStagedStateLedgers(U)).toEqual({ [SEEN]: JSON.stringify(['fp-read', 'fp-newer']) });
  });

  it('stages nothing before the state opened - the load reads what the state carries', async () => {
    resetStateLedgersForTests();
    const ctx = makeCtx();

    await persist(ctx);

    expect(handed(ctx)).toBeUndefined();
    expect(stagePendingHistoryMarks).not.toHaveBeenCalled();
  });

  it('still writes the state when the send counts cannot be read, declaring no send durable', async () => {
    // Refusing the checkpoint over a counter would lose every ratchet advance since the last one;
    // declaring nothing costs the next load an over-burn, which is free.
    await closeMlsDb();
    const broken = new IDBFactory();
    broken.open = () => {
      throw new DOMException('Internal error', 'UnknownError');
    };
    globalThis.indexedDB = broken;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = makeCtx();

    await persist(ctx);

    expect(handed(ctx)).toEqual({ [SEEN]: JSON.stringify(['fp-read']) });
    expect(readStateLedger(U, STATE_LEDGER.sendPersisted)).toBeUndefined();
    expect(error).toHaveBeenCalled();
  });

  it('never declares durable a ratchet whose burn is still owed', async () => {
    await noteFrameEmitted(U, 'g', 5);
    const ctx = makeCtx({ owedSendBurns: new Map([['g', new Map([[5, 1]])]]) });

    await persist(ctx);

    expect(handed(ctx)).not.toHaveProperty(STATE_LEDGER.sendPersisted);
  });

  /**
   * #3321's coverage mark, with the ledgers inside the write: `durableApplied` (what an ack may rely
   * on) is the inbound count read BEFORE the export, raised only once THAT write landed.
   */
  it('raises the durable inbound mark to what the export held, only once the write landed', async () => {
    const ctx = makeCtx({ inboundApplied: 3, durableApplied: 1 });
    ctx.writeCheckpoint.mockImplementation(async () => {
      // A frame applied while the write seals is not in it.
      (ctx as unknown as { inboundApplied: number }).inboundApplied = 4;
    });
    await persist(ctx);
    expect((ctx as unknown as { durableApplied: number }).durableApplied).toBe(3);

    const failing = makeCtx({
      inboundApplied: 5,
      durableApplied: 3,
      writeCheckpoint: vi.fn().mockRejectedValue(new Error('quota exceeded')),
    });
    await expect(persist(failing)).rejects.toThrow('quota exceeded');
    expect((failing as unknown as { durableApplied: number }).durableApplied).toBe(3);
  });

  /**
   * A DEMOTED TAB WRITES NO LEDGER. The lead can leave while the write seals (#3321's hand-over): the
   * put reads `holdsNoLead` and refuses, the ledgers handed to it go back to the batch - dying with
   * the page the demotion reloads - and nothing is declared durable. Once demoted, nothing is staged.
   */
  it('refuses at the put when the lead left during the seal, and stages nothing once demoted', async () => {
    const ctx = makeCtx({ inboundApplied: 2, durableApplied: 0 });
    ctx.writeCheckpoint.mockImplementation(
      async (_k: string, latch: { holdsNoLead?: () => boolean }) => {
        tab.leads = false;
        if (latch.holdsNoLead?.()) throw new Error('follower-tab');
      }
    );
    await expect(persist(ctx)).rejects.toThrow('follower-tab');
    expect((ctx as unknown as { durableApplied: number }).durableApplied).toBe(0);
    // The marks went back to the batch, never into a write that landed.
    expect(takeStagedStateLedgers(U)).toHaveProperty(SEEN);

    stagePendingHistoryMarks.mockClear();
    const demoted = makeCtx({ followerStateWriteRefusalSaid: true });
    await expect(persist(demoted)).rejects.toMatchObject({ name: 'MlsStateWriteRefusedError' });
    expect(demoted.writeCheckpoint).not.toHaveBeenCalled();
    expect(stagePendingHistoryMarks).not.toHaveBeenCalled();
  });
});

/**
 * THE RE-SEAL IS A CHECKPOINT UNDER THE NEW KEY (review of #4375): the same body, so the same
 * ledgers in the same write - and an exclusive turn, so no checkpoint that read the OLD key lands
 * after it and leaves the state sealed under a key the vault no longer holds.
 */
describe('BaseMlsService.changeDeviceKey', () => {
  const changeKey = (ctx: unknown, key: string): Promise<void> =>
    (
      BaseMlsService.prototype as unknown as { changeDeviceKey(k: string): Promise<void> }
    ).changeDeviceKey.call(ctx, key);

  beforeEach(async () => {
    await closeMlsDb();
    globalThis.indexedDB = new IDBFactory();
    resetStateLedgersForTests();
    hydrateStateLedgers(U, {});
    tab.leads = true;
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    stagePendingHistoryMarks.mockImplementation((userId: string) => {
      stageStateLedger(userId, SEEN, JSON.stringify(['fp-read']));
      return 1;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('hands the staged ledgers to the re-seal, and restages them when it fails', async () => {
    const ctx = makeCtx({ changeDeviceKeyImpl: vi.fn().mockRejectedValue(new Error('refused')) });
    await expect(changeKey(ctx, 'new-key')).rejects.toThrow('refused');
    expect(ctx.changeDeviceKeyImpl.mock.calls[0][0]).toBe('new-key');
    expect(ctx.changeDeviceKeyImpl.mock.calls[0][2]).toEqual({
      [SEEN]: JSON.stringify(['fp-read']),
    });
    // The re-seal did not land: what it carried waits for the next write, the key did not move.
    expect(takeStagedStateLedgers(U)).toEqual({ [SEEN]: JSON.stringify(['fp-read']) });
    expect(ctx.currentDeviceKeyB64).toBe('k');
  });

  it('a checkpoint in flight settles BEFORE the re-seal, and one asked during it writes under the NEW key after it', async () => {
    const order: string[] = [];
    let landFirst!: () => void;
    let landReseal!: () => void;
    const ctx = makeCtx({
      writeCheckpoint: vi.fn(async (key: string) => {
        order.push(`checkpoint export under ${key}`);
        if (key === 'k') await new Promise<void>((r) => (landFirst = r));
        order.push(`checkpoint landed under ${key}`);
      }),
      changeDeviceKeyImpl: vi.fn(async (key: string) => {
        order.push(`re-seal under ${key}`);
        await new Promise<void>((r) => (landReseal = r));
        order.push('re-seal landed');
      }),
    });

    // P: a checkpoint holding the old key, its write in flight.
    const first = persist(ctx);
    await vi.waitFor(() => expect(order).toEqual(['checkpoint export under k']));
    // C: the re-seal waits for P.
    const reseal = changeKey(ctx, 'new-key');
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    expect(ctx.changeDeviceKeyImpl).not.toHaveBeenCalled();
    landFirst();
    await first;
    await vi.waitFor(() => expect(ctx.changeDeviceKeyImpl).toHaveBeenCalledTimes(1));
    // P2: asked while C writes - it waits, then reads the key C left.
    const second = persist(ctx);
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    expect(ctx.writeCheckpoint).toHaveBeenCalledTimes(1);
    landReseal();
    await reseal;
    await second;

    expect(order).toEqual([
      'checkpoint export under k',
      'checkpoint landed under k',
      're-seal under new-key',
      're-seal landed',
      'checkpoint export under new-key',
      'checkpoint landed under new-key',
    ]);
  });
});
