// Break the app-wide import cycle (auth store -> composables -> mlsService -> subclasses ->
// BaseMlsService) that otherwise loads the concrete services before BaseMlsService is defined.
vi.mock('$lib/services/TauriMlsService', () => ({ TauriMlsService: class {} }));
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));

const scheduleOutboundMlsPersist = vi.fn();
vi.mock('$lib/mls-client/mlsStatePersisterRegistry', () => ({
  scheduleOutboundMlsPersist: () => scheduleOutboundMlsPersist(),
  flushActiveMlsStateEncrypted: vi.fn(),
}));
vi.mock('$lib/mls-client/sendRatchetLedger', () => ({
  MAX_BURN_GENERATIONS: 2000,
  noteFrameEmitted: async () => {},
  forgetSendRatchetEntries: vi.fn().mockResolvedValue(undefined),
  readEmitted: async () => ({}),
  sendRatchetDebt: vi.fn(),
  sendRatchetEntries: async () => [],
  sendRatchetKey: (groupId: string, epoch: number) => `${groupId}@${epoch}`,
  resetSendRatchetLedger: vi.fn().mockResolvedValue(undefined),
  stagePersisted: vi.fn(),
}));

const sequentialOpened = vi.fn();
vi.mock('$lib/mls-client/mlsDecryptSession', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/mls-client/mlsDecryptSession')>()),
  createSequentialDecryptSession: async () => {
    sequentialOpened();
    return { decryptPage: async () => [], finish: async () => true };
  },
}));

import { BaseMlsService } from './BaseMlsService';
import { sealedFrame } from '$lib/mls-client/test/sealedFrame';
import type { AuthoredFrame } from '$lib/mls-client/mlsDeliveryApi';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * THE HAND-OFF OF THE MLS STATE TO THE BACKGROUND ENGINES (review of #4249).
 *
 * The leave's checkpoint exports the state the native drain and the push engine start from. Any
 * ratchet advance this client makes after that export - a send through ANY caller, a frame's decrypt,
 * a commit - spends a generation the native side may spend too. `holdForHandOff` reuses the client's
 * own two serialisations (the MLS mutex, the catch-up gate): what is in flight settles before it
 * resolves, and what comes later is parked until `releaseHandOff`.
 */
abstract class HandOffHarness extends BaseMlsService {
  encryptCalls = 0;
  /** Set by a test to hold an encrypt in flight - a send past the gate when a hand-off begins. */
  encryptHeld: Promise<void> | null = null;

  constructor() {
    super('web', testServiceEnvironment());
    (this as unknown as { delivery: unknown }).delivery = {
      postApplicationMessage: async () => {},
      createRemoteGroup: async () => {
        this.remoteCreates++;
        return 'g-remote';
      },
    };
  }

  protected async groupsWithPendingCommit(): Promise<string[]> {
    return [];
  }
  createCalls = 0;
  remoteCreates = 0;
  protected async createGroupImpl(): Promise<void> {
    this.createCalls++;
  }
  protected async encryptForSend(
    _groupId: string,
    _messageBytes: Uint8Array
  ): Promise<AuthoredFrame> {
    this.encryptCalls++;
    if (this.encryptHeld) await this.encryptHeld;
    return { sealed: sealedFrame(0), authorProof: new Uint8Array([4]) };
  }
  async isGroupActive(): Promise<boolean> {
    return false;
  }
  get handedOff(): boolean {
    return this.isHandedOff;
  }

  /** Which manager the state lives in: the return's reload replaces it (`recharger_mls_au_resume`). */
  manager = 0;
  override async reloadStateFromDisk(): Promise<void> {
    this.manager++;
    await super.reloadStateFromDisk();
  }

  /**
   * One commit as the client runs it: staged under the mutex, its request on the network under a
   * LOAN of that mutex (`lendMlsLockWhile`), then merged once the mutex is taken back - each step
   * recording the manager it touched.
   */
  commitUnderLoan(groupId: string, answer: Promise<void>, log: string[]): Promise<void> {
    return this.runCommitUnderMlsLock(groupId, async () => {
      log.push(`staged on manager ${this.manager}`);
      await this.lendMlsLockDuring(groupId, () => answer);
      log.push(`merged on manager ${this.manager}`);
    });
  }
}

const FakeMlsService = HandOffHarness as unknown as new () => HandOffHarness;

/** Enough macrotask-free turns for a parked operation to have moved, had it not been parked. */
async function turns(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

describe('BaseMlsService.holdForHandOff - nothing advances the ratchet between the export and the reload', () => {
  beforeEach(() => {
    scheduleOutboundMlsPersist.mockClear();
  });

  it('a send raised after the hand-off waits for the take-back, then goes', async () => {
    const svc = new FakeMlsService();
    await svc.holdForHandOff();
    const sending = svc.sendMessage('g1', new Uint8Array([9]));
    await turns();
    expect(svc.encryptCalls).toBe(0);
    svc.releaseHandOff('test');
    await sending;
    expect(svc.encryptCalls).toBe(1);
  });

  it('a NEW group is not created while the state is handed off: it waits for the take-back', async () => {
    // 2026-12-09: a DM was created in full while the state was on the background engines; the
    // group was absent from the checkpoint they started from, and the return's reload read the page
    // as diverged (`epoch-regression`).
    const svc = new FakeMlsService();
    await svc.holdForHandOff();
    const creating = svc.createGroup('g-new');
    await turns();
    expect(svc.createCalls).toBe(0);
    svc.releaseHandOff('test');
    await creating;
    expect(svc.createCalls).toBe(1);
  });

  it('the server row of a new group is not written while handed off either: a kill while parked leaves nothing', async () => {
    // Parked only at `createGroup`, the server row (`createRemoteGroup`, the start flow's first step)
    // would already stand with no local state and no seat.
    const svc = new FakeMlsService();
    await svc.holdForHandOff();
    const creating = svc.createRemoteGroup('alice::bob', false);
    await turns();
    expect(svc.remoteCreates).toBe(0);
    svc.releaseHandOff('test');
    expect(await creating).toBe('g-remote');
    expect(svc.remoteCreates).toBe(1);
  });

  it('an operation under the MLS mutex raised after the hand-off waits for the take-back', async () => {
    const svc = new FakeMlsService();
    await svc.holdForHandOff();
    let ran = false;
    const op = svc.runUnderMlsLock(async () => {
      ran = true;
    });
    await turns();
    expect(ran).toBe(false);
    svc.releaseHandOff('test');
    await op;
    expect(ran).toBe(true);
  });

  it('one in flight settles BEFORE the hand-off resolves - it is in the export', async () => {
    const svc = new FakeMlsService();
    let finish!: () => void;
    const order: string[] = [];
    const op = svc.runUnderMlsLock(async () => {
      await new Promise<void>((resolve) => (finish = resolve));
      order.push('operation settled');
    });
    await turns();
    const handing = svc.holdForHandOff().then(() => order.push('handed off'));
    await turns();
    expect(order).toEqual([]);
    finish();
    await Promise.all([op, handing]);
    expect(order).toEqual(['operation settled', 'handed off']);
    svc.releaseHandOff('test');
  });

  // REVIEW OF #4249: the hold was published only after the sends past the gate had finished, and a
  // sequential session (which decides on `handOff`, not at the gate) could open in between.
  it('a sequential decrypt session opened while the hand-off still acquires waits for the take-back', async () => {
    const svc = new FakeMlsService();
    let finishEncrypt!: () => void;
    svc.encryptHeld = new Promise<void>((resolve) => (finishEncrypt = resolve));
    sequentialOpened.mockClear();
    const sending = svc.sendMessage('g1', new Uint8Array([9]));
    await turns();
    expect(svc.encryptCalls).toBe(1);
    let handedOff = false;
    const handing = svc.holdForHandOff().then(() => (handedOff = true));
    await turns();
    // Still acquiring: the send past the gate has not finished its encrypt.
    expect(handedOff).toBe(false);
    const opening = svc.createDecryptSession('g2');
    finishEncrypt();
    await Promise.all([sending, handing]);
    await turns();
    expect(sequentialOpened).not.toHaveBeenCalled();
    svc.releaseHandOff('test');
    const session = await opening;
    expect(sequentialOpened).toHaveBeenCalledTimes(1);
    await session.finish();
  });

  it('a client destroyed while the hand-off acquires is left holding nothing', async () => {
    const svc = new FakeMlsService();
    let finish!: () => void;
    const op = svc.runUnderMlsLock(() => new Promise<void>((resolve) => (finish = resolve)));
    await turns();
    const handing = svc.holdForHandOff();
    await turns();
    (svc as unknown as { socketRetired: boolean }).socketRetired = true;
    finish();
    await Promise.all([op, handing]);
    expect(svc.handedOff).toBe(false);
    // Nothing parked: the mutex is free.
    await svc.runUnderMlsLock(async () => {});
  });

  // REVIEW OF #4249: a commit lends the mutex while its request is on the network, so the hand-off
  // could be thought to slip in through the loan, and the return's reload swap the manager under a
  // commit that then merges into the new one. Only a frame of ANOTHER group may borrow a loan; the
  // hold is an exclusive acquirer, so the commit merges first, on the manager it staged on.
  it('a commit whose request is on the network under a loan merges before the hand-off, never on the reloaded manager', async () => {
    const svc = new FakeMlsService();
    const log: string[] = [];
    let answer!: () => void;
    const commit = svc.commitUnderLoan(
      'g1',
      new Promise<void>((resolve) => (answer = resolve)),
      log
    );
    await turns();
    expect(log).toEqual(['staged on manager 0']);
    const handing = svc.holdForHandOff().then(() => log.push('handed off'));
    await turns();
    // The loan is open, and still the hold waits: it is no borrower.
    expect(svc.handedOff).toBe(false);
    expect(log).toEqual(['staged on manager 0']);
    answer();
    await Promise.all([commit, handing]);
    // The return's reload, which the chain runs only after the leave has handed off.
    await svc.reloadStateFromDisk();
    expect(log).toEqual(['staged on manager 0', 'merged on manager 0', 'handed off']);
    expect(svc.manager).toBe(1);
    expect(svc.handedOff).toBe(false);
  });

  it('is idempotent: two leaves share one hold, and one take-back ends it', async () => {
    const svc = new FakeMlsService();
    await Promise.all([svc.holdForHandOff(), svc.holdForHandOff()]);
    expect(svc.handedOff).toBe(true);
    svc.releaseHandOff('test');
    expect(svc.handedOff).toBe(false);
    // Nothing is left parked: an operation runs at once.
    await svc.runUnderMlsLock(async () => {});
    svc.releaseHandOff('again');
  });
});
