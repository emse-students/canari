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

import { BaseMlsService } from './BaseMlsService';
import { sealedFrame } from '$lib/mls-client/test/sealedFrame';
import type { AuthoredFrame } from '$lib/mls-client/mlsDeliveryApi';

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

  constructor() {
    super('web');
    (this as unknown as { delivery: unknown }).delivery = {
      postApplicationMessage: async () => {},
    };
  }

  protected async groupsWithPendingCommit(): Promise<string[]> {
    return [];
  }
  protected async encryptForSend(
    _groupId: string,
    _messageBytes: Uint8Array
  ): Promise<AuthoredFrame> {
    this.encryptCalls++;
    return { sealed: sealedFrame(0), authorProof: new Uint8Array([4]) };
  }
  async isGroupActive(): Promise<boolean> {
    return false;
  }
  get handedOff(): boolean {
    return this.isHandedOff;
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
