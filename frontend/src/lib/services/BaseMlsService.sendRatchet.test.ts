// @vitest-environment happy-dom
// Same import-cycle break as the other BaseMlsService specs (auth store -> composables ->
// mlsService -> subclasses -> BaseMlsService).
vi.mock('$lib/services/TauriMlsService', () => ({ TauriMlsService: class {} }));
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));
vi.mock('$lib/mls-client/mlsStatePersisterRegistry', () => ({
  persistMlsStructuralCheckpoint: vi.fn(),
  scheduleOutboundMlsPersist: vi.fn(),
  noteInboundMlsFrame: vi.fn(),
}));
/** What a case may make happen INSIDE the send's durable count, and whether this tab still leads. */
const tab = vi.hoisted(() => ({ leads: true, duringCount: null as null | (() => void) }));
vi.mock('$lib/mls-client/stateAuthority', async (original) => ({
  ...(await original<typeof import('$lib/mls-client/stateAuthority')>()),
  refusesCommitsHere: () => !tab.leads,
  promotedSinceLoad: () => false,
}));
vi.mock('$lib/mls-client/sendRatchetLedger', async (original) => {
  const real = await original<typeof import('$lib/mls-client/sendRatchetLedger')>();
  return {
    ...real,
    noteFrameEmitted: async (...args: Parameters<typeof real.noteFrameEmitted>) => {
      await real.noteFrameEmitted(...args);
      tab.duringCount?.();
    },
  };
});

import { CheckpointTurns } from '$lib/mls-client/checkpointTurns';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import type { Mock } from 'vitest';
import { closeMlsDb } from '$lib/utils/hex';
import { hydrateStateLedgers, resetStateLedgersForTests } from '$lib/mls-client/stateLedgers';
import type { StateLedgerChanges } from '$lib/mls-client/stateLedgers';
import { BaseMlsService } from './BaseMlsService';
import { RowsOwedLedger } from '$lib/mls-client/rowsOwed';
import {
  noteFrameEmitted,
  OwedSendBurnFailedError,
  sendRatchetEntries,
} from '$lib/mls-client/sendRatchetLedger';
import { sealedFrame } from '$lib/mls-client/test/sealedFrame';
import type { AuthoredFrame } from '$lib/mls-client/mlsDeliveryApi';
import { DELIVERY } from '$lib/mls-client/frameDelivery';
import { FollowerTabSendError } from '$lib/mls-client/commitSubmission';

/**
 * THE REPAIR THAT RUNS BEFORE ANYTHING CAN SEND, AND THE EPOCH IT RUNS IN.
 *
 * A checkpoint is not awaited on the send path, so a reload can restore an `mls.bin` that is behind
 * frames already on the wire; re-issuing one of those generations is `SecretReuseError` and the peer
 * refuses the frame. `reconcileSendRatchets` burns the difference at load, from a count kept outside
 * the snapshot - and a generation belongs to ONE epoch's ratchet, so the burn must land in the epoch
 * the frames were counted in.
 *
 * The platform is a MODEL of an openmls send ratchet - one generation counter per epoch, a merge
 * starting the next epoch at 0, the same secrets for the same staged commit merged twice - and the
 * peer remembers every (epoch, generation) it consumed. `mls-core/tests/burn_spent_generations.rs`
 * pins the model's premises against two real clients.
 *
 * The checkpoint writes the ledgers it is handed INTO the state it writes (KILL-2, 2026-10-26), so
 * the disk here holds both, and a session opens by reading the ledgers back from it.
 */

const U = 'u';
const G = 'g-1';

/**
 * The author proof the model returns WITH a sealed frame, derived from that frame's bytes: a proof
 * that travels with the wrong frame (one sealed, dropped and sealed again) no longer matches.
 */
function proofOf(sealed: Uint8Array): Uint8Array {
  return Uint8Array.from([0xa5, ...sealed]);
}

/** What a checkpoint holds of the model, and what a reload restores. */
interface ModelState {
  epoch: number;
  next: Record<number, number>;
}

/** The state on disk: the ratchet and the ledgers the same write carried. */
interface Disk {
  state: ModelState;
  ledgers: Record<string, string>;
}

/** A disk holding a state at epoch 4 that nothing has been sent from. */
const freshDisk = (): Disk => ({ state: { epoch: 4, next: {} }, ledgers: {} });

/** One device's MLS client as the ratchet sees it. */
class RatchetModel {
  /** The ledgers the client carries: applied by each checkpoint, exported with the ratchet. */
  ledgers: Record<string, string>;
  constructor(
    public state: ModelState = { epoch: 4, next: {} },
    ledgers: Record<string, string> = {}
  ) {
    this.ledgers = { ...ledgers };
  }
  /** Reopens what `disk` holds, as a reload would. */
  static restore(disk: Disk): RatchetModel {
    return new RatchetModel(
      { epoch: disk.state.epoch, next: { ...disk.state.next } },
      disk.ledgers
    );
  }
  snapshot(): ModelState {
    return { epoch: this.state.epoch, next: { ...this.state.next } };
  }
  seal(): Uint8Array {
    const { epoch } = this.state;
    const gen = this.state.next[epoch] ?? 0;
    this.state.next[epoch] = gen + 1;
    const tail = new Uint8Array(4);
    new DataView(tail.buffer).setUint32(0, gen);
    return sealedFrame(epoch, G, tail);
  }
  burn(count: number): void {
    const { epoch } = this.state;
    this.state.next[epoch] = (this.state.next[epoch] ?? 0) + count;
  }
  /** The staged commit merges: a new epoch, its ratchet at generation 0. */
  merge(): void {
    this.state.epoch += 1;
    this.state.next[this.state.epoch] = 0;
  }
}

/** The peer: every (epoch, generation) it consumed, and every frame that re-used one. */
class Peer {
  readonly consumed = new Set<string>();
  readonly reused: string[] = [];
  receive(frame: Uint8Array): void {
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const idLength = frame[4];
    const epoch = Number(view.getBigUint64(5 + idLength));
    const gen = view.getUint32(5 + idLength + 8);
    const key = `${epoch}:${gen}`;
    if (this.consumed.has(key)) this.reused.push(key);
    this.consumed.add(key);
  }
}

/**
 * One app session over `model`: the real `reconcileSendRatchets` and `sendMessage`, the platform
 * primitives answered by the model, and a checkpoint that makes the model durable and commits the
 * ledger the way `persistCheckpoint` does.
 */
function session(model: RatchetModel, peer: Peer, disk: Disk) {
  // The opening: this document's view of the ledgers is what the opened state carries.
  hydrateStateLedgers(U, model.ledgers);
  const svc = Object.create(BaseMlsService.prototype) as Record<string, unknown>;
  Object.assign(svc, {
    userId: U,
    deviceId: 'd',
    freshStart: false,
    liveMutations: 0,
    owedSendBurns: new Map(),
    appliedAwaitingAck: new Map<string, number>(),
    ackOwedFromState: new Set<string>(),
    unprovenSendRatchets: new Set(),
    owedBurnInFlight: new Map(),
    unresolvedGroups: new Set<string>(),
    catchUpGate: null,
    sendsPastGate: 0,
    sendsPastGateDrained: [],
    getLocalGroups: () => [G],
    freshEpoch: vi.fn(async () => model.state.epoch),
    getEpoch: () => model.state.epoch,
    encryptForSend: vi.fn(async () => {
      const sealed = model.seal();
      return { sealed, authorProof: proofOf(sealed) };
    }),
    skipSendGenerations: vi.fn(async (_g: string, count: number) => {
      model.burn(count);
      return count;
    }),
    // The REAL checkpoint, over a write that makes the model durable: what it leaves out of the
    // ledger it commits is half of what these cases test.
    stateWritesEnded: false,
    currentDeviceKeyB64: 'k',
    writeCheckpoint: vi.fn(async (_k: string, _latch: unknown, ledgers?: StateLedgerChanges) => {
      for (const [key, value] of Object.entries(ledgers ?? {})) {
        if (value === null) delete model.ledgers[key];
        else model.ledgers[key] = value;
      }
      disk.state = model.snapshot();
      disk.ledgers = { ...model.ledgers };
    }),
    holdRowsForExport: BaseMlsService.prototype['holdRowsForExport'],
    checkpointBody: BaseMlsService.prototype['checkpointBody'],
    checkpointTurns: new CheckpointTurns(),
    rowsOwed: new RowsOwedLedger(),
    bulkIngestObservers: [],
    persistCheckpoint: vi.fn((options?: { endsDocumentOnRefusal?: boolean }): Promise<void> =>
      BaseMlsService.prototype.persistCheckpoint.call(svc as never, options)
    ),
    waitForCatchUpIdle: async () => {},
    scheduleLeafRefresh: () => {},
    delivery: {
      postApplicationMessage: vi.fn(async (_g: string, proto: string) => {
        peer.receive(Uint8Array.from(atob(proto), (c) => c.charCodeAt(0)));
        return null;
      }),
    },
  });
  const typed = svc as unknown as {
    reconcileSendRatchets(): Promise<void>;
    sendMessage(g: string, b: Uint8Array, id?: string, d?: unknown): Promise<unknown>;
    skipSendGenerations: Mock<(groupId: string, count: number) => Promise<number>>;
    persistCheckpoint: Mock<() => Promise<void>>;
    delivery: { postApplicationMessage: Mock<(...a: unknown[]) => Promise<unknown>> };
    encryptForSend: Mock<(...a: unknown[]) => Promise<AuthoredFrame>>;
  };
  return {
    svc: typed,
    send: () => typed.sendMessage(G, new Uint8Array([1]), undefined, DELIVERY.visible),
  };
}

describe('BaseMlsService.reconcileSendRatchets', () => {
  beforeEach(async () => {
    localStorage.clear();
    await closeMlsDb();
    globalThis.indexedDB = new IDBFactory();
    resetStateLedgersForTests();
    tab.leads = true;
    tab.duringCount = null;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  /**
   * THE REVIEW'S CASE (2026-10-23): a commit staged and checkpointed, sent, merged; frames sent in
   * the epoch it created; a crash before any checkpoint holds the merge. The reload restores the
   * STAGE, the settle merges it again - the same epoch, its ratchet back at generation 0 - and the
   * peers have consumed generations 0 and 1 there. Burnt in the restored epoch, as the ledger did
   * when it counted per group, the burn moved a ratchet nobody reads and the next frame re-issued
   * generation 0.
   */
  it('a merge after the reload starts its epoch at 0, so the frames sent there are burnt THERE', async () => {
    const peer = new Peer();
    const disk = freshDisk();
    const before = new RatchetModel();
    const first = session(before, peer, disk);
    await first.send(); // epoch 4, generation 0
    await first.svc.persistCheckpoint(); // the checkpoint awaited before the commit's first request
    before.merge(); // accepted and merged - no checkpoint after it
    await first.send(); // epoch 5, generation 0
    await first.send(); // epoch 5, generation 1
    // The crash: everything after the stage checkpoint is gone from the state, not from the ledger.

    const after = RatchetModel.restore(disk);
    const second = session(after, peer, disk);
    await second.svc.reconcileSendRatchets();
    after.merge(); // the settle: the resubmission is answered a duplicate, and the stage merges
    await second.send();

    expect(peer.reused).toEqual([]);
  });

  it('burns what the restored epoch is behind at load, and checkpoints to close the ledger', async () => {
    const peer = new Peer();
    const disk = freshDisk();
    const before = new RatchetModel();
    const first = session(before, peer, disk);
    await first.send();
    await first.send();

    const after = RatchetModel.restore(disk);
    const second = session(after, peer, disk);
    await second.svc.reconcileSendRatchets();

    expect(second.svc.skipSendGenerations).toHaveBeenCalledWith(G, 2);
    expect(second.svc.persistCheckpoint).toHaveBeenCalledTimes(1);
    await second.send();
    expect(peer.reused).toEqual([]);
  });

  /**
   * KILL-2 (2026-10-26), ENUMERATED RATHER THAN SAMPLED: the same session killed after EVERY step,
   * and each reload sends again. What makes this hold is that the count a send needs is on disk
   * before it posts (`noteFrameEmitted` is awaited), and the count a checkpoint declares rides IN the
   * write that holds the ratchet - so no kill point leaves a declaration without its ratchet.
   */
  it('re-issues no generation whichever step the kill lands after', async () => {
    const steps = ['send', 'checkpoint', 'send', 'send', 'merge', 'send', 'checkpoint', 'send'];
    for (let killAfter = 0; killAfter <= steps.length; killAfter++) {
      await closeMlsDb();
      globalThis.indexedDB = new IDBFactory();
      resetStateLedgersForTests();
      const peer = new Peer();
      const disk = freshDisk();
      const before = new RatchetModel();
      const first = session(before, peer, disk);
      for (const step of steps.slice(0, killAfter)) {
        if (step === 'send') await first.send();
        else if (step === 'checkpoint') await first.svc.persistCheckpoint();
        else before.merge();
      }

      const after = RatchetModel.restore(disk);
      const second = session(after, peer, disk);
      await second.svc.reconcileSendRatchets();
      // The settle: a merge the restored state lost is merged again, from the same stage.
      while (after.state.epoch < before.state.epoch) after.merge();
      await second.send();
      await second.send();

      expect({ killAfter, reused: peer.reused }).toEqual({ killAfter, reused: [] });
    }
  });

  /**
   * An incoming commit is not held off by the send barrier, so the group can reach an epoch that
   * still owes a burn between the burn and the encrypt. That frame is never posted: the burn is spent
   * and the frame sealed again.
   */
  it('never posts a frame sealed at an epoch that still owed a burn', async () => {
    const peer = new Peer();
    const disk = freshDisk();
    const before = new RatchetModel();
    const first = session(before, peer, disk);
    await first.svc.persistCheckpoint();
    before.merge();
    await first.send(); // epoch 5, generations 0 and 1
    await first.send();

    const after = RatchetModel.restore(disk);
    const second = session(after, peer, disk);
    await second.svc.reconcileSendRatchets();
    // The incoming commit lands between the epoch read and the first encrypt.
    const seal = second.svc.encryptForSend.getMockImplementation()!;
    second.svc.encryptForSend.mockImplementationOnce(async (...a: unknown[]) => {
      after.merge();
      return seal(...a);
    });
    const sent = (await second.send()) as { sealed: Uint8Array; authorProof: Uint8Array };

    expect(peer.reused).toEqual([]);
    expect(second.svc.delivery.postApplicationMessage).toHaveBeenCalledTimes(1);
    // The frame returned, and its author proof, are the RESEALED one - the frame actually posted,
    // never the dropped first seal's.
    expect(second.svc.encryptForSend).toHaveBeenCalledTimes(2);
    const posted = second.svc.delivery.postApplicationMessage.mock.calls[0][1] as string;
    const postedBytes = Uint8Array.from(atob(posted), (c) => c.charCodeAt(0));
    expect(sent.sealed).toEqual(postedBytes);
    expect(sent.authorProof).toEqual(proofOf(postedBytes));
  });

  /**
   * THE FINAL CHECK'S CASE (2026-10-23): the burn owed to E+1 lives in memory only, so a checkpoint
   * landing between the settle's merge and the first send must not declare that ratchet durable. It
   * did: the state it wrote is at E+1 without the burn, the ledger read "nothing unpersisted", and the
   * third session re-issued generation 0.
   */
  it('a checkpoint between the merge and the first send keeps the owed burn for the next load', async () => {
    const peer = new Peer();
    const disk = freshDisk();
    const before = new RatchetModel();
    const first = session(before, peer, disk);
    await first.svc.persistCheckpoint(); // the stage checkpoint, at epoch 4
    before.merge();
    await first.send(); // epoch 5, generations 0 and 1 - then the crash
    await first.send();

    const middle = RatchetModel.restore(disk);
    const second = session(middle, peer, disk);
    await second.svc.reconcileSendRatchets(); // owes 2 at epoch 5
    middle.merge(); // the settle merges the stage again
    await second.svc.persistCheckpoint(); // the persister lands before any send - then a crash

    const last = RatchetModel.restore(disk);
    const third = session(last, peer, disk);
    await third.svc.reconcileSendRatchets();
    await third.send();

    expect(peer.reused).toEqual([]);
  });

  /**
   * A listing that does not describe the state gives no epoch to judge by, and that is no reason to
   * skip the repair: the debt is burnt where the state is, as the per-group ledger always did, said
   * with the count of groups, and never declared durable this session.
   */
  it('burns blind, and says so, when the held groups cannot be listed', async () => {
    const peer = new Peer();
    const disk = freshDisk();
    const before = new RatchetModel();
    const first = session(before, peer, disk);
    await first.send();
    await first.send();

    const after = RatchetModel.restore(disk);
    const second = session(after, peer, disk);
    (second.svc as unknown as { heldGroupsKnown: () => boolean }).heldGroupsKnown = () => false;
    await second.svc.reconcileSendRatchets();

    expect(second.svc.skipSendGenerations).toHaveBeenCalledWith(G, 2);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('of 1 group(s) could not be read')
    );
    // Its own checkpoint does not close the ledger: the next load judges it with an epoch.
    expect(await sendRatchetEntries(U)).toHaveLength(1);
    await second.send();
    expect(peer.reused).toEqual([]);
  });

  /**
   * Two sends that both find a burn owed: the first used to take the entry and await the platform,
   * the second saw nothing owed and sealed generation 0 before the burn landed.
   */
  it('two concurrent sends wait for the one owed burn', async () => {
    const peer = new Peer();
    const disk = freshDisk();
    const before = new RatchetModel();
    const first = session(before, peer, disk);
    await first.svc.persistCheckpoint();
    before.merge();
    await first.send();
    await first.send();

    const after = RatchetModel.restore(disk);
    const second = session(after, peer, disk);
    await second.svc.reconcileSendRatchets();
    after.merge();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    second.svc.skipSendGenerations.mockImplementation(async (_g: string, count: number) => {
      await gate;
      after.burn(count);
      return count;
    });
    const sends = Promise.all([second.send(), second.send()]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await sends;

    expect(second.svc.skipSendGenerations).toHaveBeenCalledTimes(1);
    expect(peer.reused).toEqual([]);
  });

  /** A burn that fails refuses the send rather than sealing over a consumed generation. */
  it('refuses the send when the owed burn fails, and burns it on the next', async () => {
    const peer = new Peer();
    const disk = freshDisk();
    const before = new RatchetModel();
    const first = session(before, peer, disk);
    await first.svc.persistCheckpoint();
    before.merge();
    await first.send();

    const after = RatchetModel.restore(disk);
    const second = session(after, peer, disk);
    await second.svc.reconcileSendRatchets();
    after.merge();
    second.svc.skipSendGenerations.mockRejectedValueOnce(new Error('burn failed'));

    await expect(second.send()).rejects.toBeInstanceOf(OwedSendBurnFailedError);
    expect(second.svc.delivery.postApplicationMessage).not.toHaveBeenCalled();
    await second.send();
    expect(peer.reused).toEqual([]);
  });

  it('forgets epochs the restored state is past, and groups it does not hold', async () => {
    await noteFrameEmitted(U, G, 2);
    await noteFrameEmitted(U, 'g-gone', 7);
    const peer = new Peer();
    const disk = freshDisk();
    const { svc } = session(new RatchetModel(), peer, disk);

    await svc.reconcileSendRatchets();

    expect(svc.skipSendGenerations).not.toHaveBeenCalled();
    expect(await sendRatchetEntries(U)).toEqual([]);
  });

  it('burns nothing, and touches no disk, when the snapshot is up to date', async () => {
    const { svc } = session(new RatchetModel(), new Peer(), freshDisk());
    await svc.reconcileSendRatchets();

    expect(svc.skipSendGenerations).not.toHaveBeenCalled();
    expect(svc.persistCheckpoint).not.toHaveBeenCalled();
  });

  /**
   * The ledger can name a conversation the platform cannot burn in. Isolated per group, or one dead
   * entry costs every other conversation its repair.
   */
  it('repairs the other groups when one of them cannot be burnt', async () => {
    await noteFrameEmitted(U, 'g-broken', 4);
    await noteFrameEmitted(U, G, 4);
    const { svc } = session(new RatchetModel(), new Peer(), freshDisk());
    (svc as unknown as { getLocalGroups: () => string[] }).getLocalGroups = () => [G, 'g-broken'];
    svc.skipSendGenerations.mockImplementation(async (groupId: string) => {
      if (groupId === 'g-broken') throw new Error('Burn error after 0/1 generation(s)');
      return 1;
    });

    await svc.reconcileSendRatchets();

    expect(svc.skipSendGenerations).toHaveBeenCalledWith(G, 1);
    expect(svc.persistCheckpoint).toHaveBeenCalled();
  });

  /**
   * A fresh start has no history to repair, and any surviving count describes a device that no
   * longer exists: its ratchets begin at generation zero, so burning against them would skip
   * generations no peer is waiting for.
   */
  it('drops the ledger instead of replaying it on a fresh start', async () => {
    await noteFrameEmitted(U, G, 4);
    const { svc } = session(new RatchetModel(), new Peer(), freshDisk());
    (svc as unknown as { freshStart: boolean }).freshStart = true;

    await svc.reconcileSendRatchets();

    expect(svc.skipSendGenerations).not.toHaveBeenCalled();
    expect(await sendRatchetEntries(U)).toEqual([]);
  });

  /**
   * THE LEAD LEAVES WHILE THE SEND'S COUNT IS WRITTEN (#3321's hand-over, a freeze). The count is an
   * awaited IndexedDB write, so a task gap sits between the encrypt and the post, and the leader
   * taking over reloads a state that does not hold this frame's advance. Posted anyway, the frame
   * spends a generation the new leader will seal again. It must not leave.
   */
  it('does not post a frame whose lead left while its count was written', async () => {
    const peer = new Peer();
    const disk = freshDisk();
    const model = new RatchetModel();
    const first = session(model, peer, disk);
    tab.duringCount = () => {
      tab.leads = false;
    };
    const refused = await first.send().catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(FollowerTabSendError);
    expect((refused as FollowerTabSendError).refusal).toBe('lead-lost');
    expect(first.svc.delivery.postApplicationMessage).not.toHaveBeenCalled();
    // The new leader, on the state on disk: its first frame spends no generation a peer consumed.
    tab.leads = true;
    tab.duringCount = null;
    const leader = session(RatchetModel.restore(disk), peer, disk);
    await leader.svc.reconcileSendRatchets();
    await leader.send();
    expect(peer.reused).toEqual([]);
  });
});
