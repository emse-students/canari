// Break the app-wide import cycle (auth store -> composables -> mlsService -> subclasses ->
// BaseMlsService) that otherwise loads the concrete services before BaseMlsService is defined.
vi.mock('$lib/services/TauriMlsService', () => ({ TauriMlsService: class {} }));
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));

const scheduleOutboundMlsPersist = vi.fn();
vi.mock('$lib/mls-client/mlsStatePersisterRegistry', () => ({
  scheduleOutboundMlsPersist: () => scheduleOutboundMlsPersist(),
  flushActiveMlsStateEncrypted: vi.fn(),
}));

/**
 * The ledger is mocked to TRACE, not to be silenced: where its write lands in the order is the
 * whole of the guarantee this file pins, so it has to appear in the same sequence as the encrypt
 * and the post rather than be asserted separately afterwards.
 */
const ledgerTrace: string[] = [];
vi.mock('$lib/mls-client/sendRatchetLedger', () => ({
  MAX_BURN_GENERATIONS: 2000,
  noteFrameEmitted: async () => {
    ledgerTrace.push('ledger');
    atLedger.hook?.();
  },
  forgetSendRatchetEntries: vi.fn().mockResolvedValue(undefined),
  readEmitted: async () => ({}),
  sendRatchetDebt: vi.fn(),
  sendRatchetEntries: async () => [],
  sendRatchetKey: (groupId: string, epoch: number) => `${groupId}@${epoch}`,
  resetSendRatchetLedger: vi.fn().mockResolvedValue(undefined),
  stagePersisted: vi.fn(),
}));

/** Whether this document's copy is the leader's - flipped by a test to model a freeze mid-send. */
let notTheLeaderCopy = false;
/** Whether this document LED and lost the lead (as opposed to a copy loaded as a follower). */
let lostTheLead = false;
vi.mock('$lib/mls-client/stateAuthority', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/mls-client/stateAuthority')>()),
  refusesCommitsHere: () => notTheLeaderCopy,
  lostLeadSinceLoad: () => lostTheLead,
}));
/** Where the send ledger's write lets a test lose the lead - the await between count and post. */
const atLedger = { hook: null as null | (() => void) };

import { BaseMlsService } from './BaseMlsService';
import { FollowerTabSendError } from '$lib/mls-client/commitSubmission';
import { DELIVERY } from '$lib/mls-client/frameDelivery';
import { runAsEpochAdvance } from '$lib/utils/chat/epochSendBarrier';
import { sealedFrame } from '$lib/mls-client/test/sealedFrame';
import type { AuthoredFrame } from '$lib/mls-client/mlsDeliveryApi';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * The three rules that must hold around EVERY send, asserted on the seam that now owns them.
 *
 * They used to be the caller's responsibility, and the checkpoint was written at two of the
 * eighteen call sites that reach a send. The other sixteen - read receipts, reactions, edits,
 * deletes, pins, group control, calls - advanced this device's send ratchet and persisted nothing,
 * so `mls.bin` sat structurally behind the live client and any state replacement rewound it.
 *
 * What is pinned here is that a caller can no longer opt out by forgetting: the order is fixed in
 * `BaseMlsService.sendMessage`, and a platform only supplies `encryptForSend`.
 */
abstract class SendSeamHarness extends BaseMlsService {
  /** Everything the seam did, in the order it did it - the assertion subject. */
  readonly trace: string[] = [];
  /** The arguments of every post the seam made, to pin what it hands the delivery API. */
  readonly posts: unknown[][] = [];
  encryptCalls = 0;

  constructor() {
    super('web', testServiceEnvironment());
    // The seam posts through the delivery API; stub just the one method it reaches.
    (this as unknown as { delivery: unknown }).delivery = {
      postApplicationMessage: async (...args: unknown[]) => {
        this.posts.push(args);
        this.trace.push('post');
        ledgerTrace.push('post');
      },
    };
  }

  /** No staged commit is kept in this state: a send asks, and finds nothing to settle. */
  protected async groupsWithPendingCommit(): Promise<string[]> {
    return [];
  }
  protected async encryptForSend(
    _groupId: string,
    _messageBytes: Uint8Array
  ): Promise<AuthoredFrame> {
    this.encryptCalls++;
    this.trace.push('encrypt');
    return { sealed: sealedFrame(0), authorProof: new Uint8Array([4]) };
  }

  /** The leaf refresh a durable send schedules reads this first; no group is held here. */
  async isGroupActive(): Promise<boolean> {
    return false;
  }

  /** Exposes the protected counter every replacement seam compares against. */
  get mutations(): number {
    return this.liveMutations;
  }

  /** Opens a catch-up window from the test, as a real off-thread session does. */
  openCatchUp(groupId = 'g-seam', holdsMutex = false): void {
    this.beginCatchUp(groupId, holdsMutex);
  }
  /** The scheduler whose mutex the drain, a commit and a web catch-up take. */
  get scheduler(): { acquireMlsLock: (holder?: string) => Promise<() => void> } {
    return this.messageScheduler;
  }
  closeCatchUp(groupId = 'g-seam'): void {
    this.endCatchUp(groupId);
  }
  /** Opens one the way `createDecryptSession` does: gate closed, sends past it waited out. */
  openCatchUpAfterSends(groupId = 'g-seam'): Promise<void> {
    return this.beginCatchUpAfterSends(groupId);
  }
}

/**
 * Concrete only through a cast: the class carries two dozen abstract members that the send seam
 * never reaches, and stubbing each one would say nothing about the seam while hiding it in noise.
 */
const FakeMlsService = SendSeamHarness as unknown as new () => SendSeamHarness;

describe('BaseMlsService.sendMessage - the one seam every send passes through', () => {
  beforeEach(() => {
    scheduleOutboundMlsPersist.mockClear();
    ledgerTrace.length = 0;
  });

  it('checkpoints the ratchet advance, without the caller asking', async () => {
    const svc = new FakeMlsService();
    await svc.sendMessage('g1', new Uint8Array([9]), undefined, DELIVERY.transport);
    expect(scheduleOutboundMlsPersist).toHaveBeenCalledTimes(1);
  });

  it('counts the advance so a replacement seam can refuse a state that predates it', async () => {
    const svc = new FakeMlsService();
    const before = svc.mutations;
    await svc.sendMessage('g1', new Uint8Array([9]));
    expect(svc.mutations).toBe(before + 1);
  });

  it('encrypts before it posts - the peer must never consume a generation we have not counted', async () => {
    const svc = new FakeMlsService();
    await svc.sendMessage('g1', new Uint8Array([9]));
    expect(svc.trace).toEqual(['encrypt', 'post']);
  });

  it('does not encrypt while a catch-up is open, and proceeds once it closes', async () => {
    const svc = new FakeMlsService();
    svc.openCatchUp();
    const inFlight = svc.sendMessage('g1', new Uint8Array([9]));
    // The gate is the fix: encrypting here would advance a ratchet the catch-up is about to
    // replace with a copy taken before it, and the frame would be emitted at a generation the
    // swap then hands back out.
    await Promise.resolve();
    expect(svc.encryptCalls).toBe(0);
    svc.closeCatchUp();
    await inFlight;
    expect(svc.encryptCalls).toBe(1);
  });

  /**
   * THE CHECKPOINT IS NOT THE GUARANTEE, AND THIS IS.
   *
   * `scheduleOutboundMlsPersist` above only SHORTENS the window: it marks the state dirty and
   * queues the write on a microtask, so a page torn down inside it restores an `mls.bin` behind
   * frames that have already left. What closes the window is the send ledger - a synchronous
   * `localStorage` write, taken the instant the ratchet moves and BEFORE the frame goes on the
   * wire, which `reconcileSendRatchets` reads on the next `init` and burns.
   *
   * So the order is the assertion, and only this order works. Recording after the POST leaves
   * every failed POST as a silent under-count, which is the direction that re-issues a spent
   * generation - the exact fault measured on the phone on 2026-08-14, twice.
   *
   * Nothing pinned it until now, which is how a docblock came to promise the guarantee lived in an
   * awaited native checkpoint that was never written and is not needed.
   */
  it('records the frame in the send ledger BEFORE it posts - that, not the checkpoint, is the guarantee', async () => {
    const svc = new FakeMlsService();
    await svc.sendMessage('g1', new Uint8Array([9]));
    expect(ledgerTrace).toEqual(['ledger', 'post']);
  });

  // THE ID THE SERVER KEEPS ITS RECEIPT BY: it went missing once (`_messageId`, never read), so no
  // receipt was ever written and every sealed group picture statement was refused. It must reach
  // the post as the FOURTH argument, through `emitFrame`.
  it('hands the caller messageId to the post as its fourth argument', async () => {
    const svc = new FakeMlsService();
    await svc.sendMessage('g1', new Uint8Array([9]), 'frame-1', DELIVERY.transport);
    expect(svc.posts).toHaveLength(1);
    expect(svc.posts[0][0]).toBe('g1');
    expect(svc.posts[0][2]).toBe(DELIVERY.transport);
    expect(svc.posts[0][3]).toBe('frame-1');
  });

  it('names nothing when the caller gave no id', async () => {
    const svc = new FakeMlsService();
    await svc.sendMessage('g1', new Uint8Array([9]));
    expect(svc.posts[0][3]).toBeUndefined();
  });

  it('defaults to the visible delivery when a caller passes none', async () => {
    const svc = new FakeMlsService();
    await svc.sendMessage('g1', new Uint8Array([9]));
    expect(svc.trace).toContain('post');
  });
});

/**
 * A SEND BEGUN WHILE THIS DOCUMENT LED, RESUMED AFTER IT STOPPED (owner's log, 2026-11-10): the
 * browser froze the leader tab, the freeze released the lock (`tabLeader.ts`) and another tab took
 * the lead; when this page resumes, a send that was waiting must not seal on a copy now behind the
 * leader's - the peers would drop the frame as a replayed generation, silently (WP-MULTITAB-1).
 */
describe('BaseMlsService.sendMessage - the lead that left during the send', () => {
  afterEach(() => {
    notTheLeaderCopy = false;
  });

  it('refuses at the encrypt, and nothing is sealed or posted', async () => {
    const svc = new FakeMlsService();
    svc.openCatchUp();
    const inFlight = svc.sendMessage('g1', new Uint8Array([9]));
    await Promise.resolve();
    // The freeze: this document is a follower from here on.
    notTheLeaderCopy = true;
    svc.closeCatchUp();

    await expect(inFlight).rejects.toBeInstanceOf(FollowerTabSendError);
    // Classified at the throw: an expected lead loss, never the routing defect `follower` accuses.
    await expect(inFlight).rejects.toMatchObject({ refusal: 'lead-lost' });
    expect(svc.encryptCalls).toBe(0);
    expect(svc.trace).toEqual([]);
  });
});

/**
 * THE LEAD LOST AT EACH AWAIT OF A SEND (review of #2515): a send run for a follower by the leader,
 * or a seed a leader's seal distributes, meets the loss as `FollowerTabSendError('lead-lost')` -
 * typed at the throw, never the routing defect `follower` accuses at error, never anything posted -
 * wherever it lands before the post; and as a SENT frame when it lands during the post. Each case
 * below loses the lead at one await, in the order the send reaches them.
 */
describe('BaseMlsService.sendMessage - the lead lost at each await', () => {
  /** The freeze: this document led, and is a follower from here on. */
  const loseTheLead = () => {
    notTheLeaderCopy = true;
    lostTheLead = true;
  };
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    error = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    notTheLeaderCopy = false;
    lostTheLead = false;
    atLedger.hook = null;
  });

  const refusedUnposted = async (svc: SendSeamHarness, inFlight: Promise<unknown>) => {
    await expect(inFlight).rejects.toBeInstanceOf(FollowerTabSendError);
    await expect(inFlight).rejects.toMatchObject({ refusal: 'lead-lost' });
    expect(svc.trace).not.toContain('post');
    expect(error).not.toHaveBeenCalled();
  };

  it("before it began (the executor's open, the gate): refused at the entry, nothing encrypted", async () => {
    const svc = new FakeMlsService();
    loseTheLead();
    await refusedUnposted(svc, svc.sendMessage('g1', new Uint8Array([9])));
    expect(svc.encryptCalls).toBe(0);
  });

  it('during the wait for a catch-up: refused before the encrypt', async () => {
    const svc = new FakeMlsService();
    svc.openCatchUp();
    const inFlight = svc.sendMessage('g1', new Uint8Array([9]));
    await Promise.resolve();
    loseTheLead();
    svc.closeCatchUp();
    await refusedUnposted(svc, inFlight);
    expect(svc.encryptCalls).toBe(0);
  });

  it("during a kept commit's settlement: refused as lead-lost, not as an unknown outcome", async () => {
    abstract class Settling extends SendSeamHarness {
      protected async groupsWithPendingCommit(): Promise<string[]> {
        return ['g1'];
      }
      async settleUnresolvedCommits(): Promise<void> {
        loseTheLead();
      }
    }
    const svc = new (Settling as unknown as new () => SendSeamHarness)();
    await refusedUnposted(svc, svc.sendMessage('g1', new Uint8Array([9])));
    expect(svc.encryptCalls).toBe(0);
  });

  it("during the wait on an epoch advance's barrier: refused before the encrypt", async () => {
    const svc = new FakeMlsService();
    let release: () => void = () => {};
    const advance = runAsEpochAdvance('g1', () => new Promise<void>((r) => (release = r)));
    const inFlight = svc.sendMessage('g1', new Uint8Array([9]));
    for (let i = 0; i < 5; i++) await Promise.resolve();
    loseTheLead();
    release();
    await advance;
    await refusedUnposted(svc, inFlight);
    expect(svc.encryptCalls).toBe(0);
  });

  it('during the durable count: sealed and counted, never posted', async () => {
    const svc = new FakeMlsService();
    atLedger.hook = loseTheLead;
    await refusedUnposted(svc, svc.sendMessage('g1', new Uint8Array([9])));
    expect(svc.encryptCalls).toBe(1);
  });

  it('during the post: the frame is on the wire - the send resolves', async () => {
    const svc = new FakeMlsService();
    (svc as unknown as { delivery: unknown }).delivery = {
      postApplicationMessage: async () => {
        svc.trace.push('post');
        loseTheLead();
        return 5;
      },
    };
    await expect(svc.sendMessage('g1', new Uint8Array([9]))).resolves.toMatchObject({
      receivedAt: 5,
    });
    expect(error).not.toHaveBeenCalled();
  });
});

/**
 * A SEND ALREADY PAST THE GATE WHEN A CATCH-UP OPENS (2026-11-24, 17 `state DISCARDED` lines in one
 * restore of a new web device). The gate stopped a send from REACHING its encrypt during a catch-up;
 * a send that passed it just before had not encrypted yet, and its encrypt landed after the snapshot.
 * The catch-up now waits out the sends between the gate and their encrypt - only that local window,
 * never a settle or a post - and passing the gate is counted in the same step as the check, so no
 * catch-up can open between the two.
 */
describe('BaseMlsService.sendMessage - the sends already past the catch-up gate', () => {
  it('a catch-up opening while a send is inside its encrypt resolves only after that encrypt - and before the post', async () => {
    let encrypted!: () => void;
    abstract class Parked extends SendSeamHarness {
      /** The encrypt is held: the send is past the gate and inside the counted window. */
      protected async encryptForSend(groupId: string, bytes: Uint8Array): Promise<AuthoredFrame> {
        await new Promise<void>((resolve) => (encrypted = resolve));
        return super.encryptForSend(groupId, bytes);
      }
    }
    const svc = new (Parked as unknown as new () => SendSeamHarness)();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    let posted!: () => void;
    (svc as unknown as { delivery: unknown }).delivery = {
      postApplicationMessage: async () => {
        await new Promise<void>((resolve) => (posted = resolve));
        svc.trace.push('post');
      },
    };
    const send = svc.sendMessage('g1', new Uint8Array([9]), undefined, DELIVERY.transport);
    for (let i = 0; i < 10; i++) await Promise.resolve();

    let opened = false;
    const opening = svc.openCatchUpAfterSends().then(() => {
      opened = true;
      svc.trace.push('catch-up open');
    });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    // The snapshot point is not reached while the send it would race has not encrypted.
    expect(opened).toBe(false);

    encrypted();
    await opening;
    // ...and it is reached with the post still on the network: only local work is waited for.
    expect(svc.trace).toEqual(['encrypt', 'catch-up open']);
    posted();
    await send;
    expect(svc.trace).toEqual(['encrypt', 'catch-up open', 'post']);
    svc.closeCatchUp();
  });

  it('a send still settling a kept commit is not counted: the catch-up opens at once and the send waits at the gate', async () => {
    let settle!: (groups: string[]) => void;
    abstract class Settling extends SendSeamHarness {
      /** The send is held before the gate, where it may take the MLS mutex. */
      protected groupsWithPendingCommit(): Promise<string[]> {
        return new Promise((resolve) => (settle = resolve));
      }
    }
    const svc = new (Settling as unknown as new () => SendSeamHarness)();
    const send = svc.sendMessage('g1', new Uint8Array([9]), undefined, DELIVERY.transport);
    for (let i = 0; i < 5; i++) await Promise.resolve();

    let opened = false;
    void svc.openCatchUpAfterSends().then(() => (opened = true));
    await Promise.resolve();
    expect(opened).toBe(true);

    settle([]);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(svc.encryptCalls).toBe(0);
    svc.closeCatchUp();
    await send;
    expect(svc.encryptCalls).toBe(1);
  });

  it('a catch-up with no send past the gate opens at once', async () => {
    const svc = new FakeMlsService();
    let opened = false;
    void svc.openCatchUpAfterSends().then(() => (opened = true));
    await Promise.resolve();
    expect(opened).toBe(true);
    svc.closeCatchUp();
  });

  it('a gate closed again in the instant it opened holds the waiting send - the passage is not a check-then-act', async () => {
    const svc = new FakeMlsService();
    svc.openCatchUp();
    const send = svc.sendMessage('g1', new Uint8Array([9]), undefined, DELIVERY.transport);
    await Promise.resolve();
    // The first catch-up ends and the next one begins in the same synchronous step - before the
    // waiting send resumes. It must find the gate closed again rather than run under the second.
    svc.closeCatchUp();
    svc.openCatchUp('g-next');
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(svc.encryptCalls).toBe(0);
    svc.closeCatchUp('g-next');
    await send;
    expect(svc.encryptCalls).toBe(1);
  });

  it('a send waiting at the gate is not registered with the epoch barrier: a commit of its group does not wait for the catch-up', async () => {
    const svc = new FakeMlsService();
    // The sequential path: the catch-up holds no mutex, so a commit of g1 can run during it.
    svc.openCatchUp();
    const send = svc.sendMessage('g1', new Uint8Array([9]), undefined, DELIVERY.transport);
    for (let i = 0; i < 10; i++) await Promise.resolve();

    let committed = false;
    const commit = runAsEpochAdvance('g1', async () => {
      committed = true;
    });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    // A send registered and THEN parked at the gate would hold this commit for the whole catch-up.
    expect(committed).toBe(true);
    await commit;
    expect(svc.encryptCalls).toBe(0);

    svc.closeCatchUp();
    await send;
    expect(svc.encryptCalls).toBe(1);
  });

  it('a send meeting the gate of a mutex-holding catch-up while something else holds the mutex is accused at error', async () => {
    const svc = new FakeMlsService();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The broken order the check exists for: a frame holds the mutex while a catch-up claiming to
    // hold it has closed the gate.
    const releaseFrame = await svc.scheduler.acquireMlsLock('frame of g1');
    svc.openCatchUp('g-seam', true);
    const send = svc.sendMessage('g1', new Uint8Array([9]), undefined, DELIVERY.transport);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('the lock order the gate relies on is broken')
    );
    svc.closeCatchUp();
    releaseFrame();
    await send;
    error.mockRestore();
  });

  it('a send meeting the gate of a catch-up that holds the mutex, as it should, is not accused', async () => {
    const svc = new FakeMlsService();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const releaseCatchUp = await svc.scheduler.acquireMlsLock('catch-up of g-seam');
    svc.openCatchUp('g-seam', true);
    const send = svc.sendMessage('g1', new Uint8Array([9]), undefined, DELIVERY.transport);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    svc.closeCatchUp();
    releaseCatchUp();
    await send;
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});
