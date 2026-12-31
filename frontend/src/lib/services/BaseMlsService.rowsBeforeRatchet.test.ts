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

const stagePendingHistoryMarks = vi.hoisted(() => vi.fn(() => 0));
vi.mock('$lib/utils/chat/historySeenLedger', () => ({
  stagePendingHistoryMarks,
  forgetSeenCipherCaches: vi.fn(),
  noteFrameConsumed: vi.fn(),
}));

import { CheckpointTurns } from '$lib/mls-client/checkpointTurns';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { closeMlsDb } from '$lib/utils/hex';
import { MlsCheckpointNotWrittenError } from '$lib/utils/hex';
import { hydrateStateLedgers, resetStateLedgersForTests } from '$lib/mls-client/stateLedgers';
import { BaseMlsService } from './BaseMlsService';
import { RowsOwedLedger } from '$lib/mls-client/rowsOwed';
import { leadHoldsInFlight, resetLeadHoldsForTests } from '$lib/mls-client/leadHolds';

/**
 * ROWS BEFORE RATCHET (P1, second review of #3321): a checkpoint stores the rows held in memory for
 * frames already applied BEFORE it exports their ratchet advance, and keeps the hold until its write
 * settled. A kill between an export and the window's close used to lose those messages for good.
 */
const U = 'u';

function makeCtx(observers: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    userId: U,
    currentDeviceKeyB64: 'k',
    inboundApplied: 0,
    durableApplied: 0,
    bulkIngestObservers: observers,
    writeCheckpoint: vi.fn().mockResolvedValue(undefined),
    // The re-seal a device-key change runs (`changeDeviceKey`).
    changeDeviceKeyImpl: vi.fn().mockResolvedValue(undefined),
    owedSendBurns: new Map(),
    unprovenSendRatchets: new Set(),
    sendRatchetsNotDurable: BaseMlsService.prototype['sendRatchetsNotDurable'],
    stageCheckpointLedgers: BaseMlsService.prototype['stageCheckpointLedgers'],
    ackOwedFromState: new Set<string>(),
    appliedAwaitingAck: new Map<string, number>(),
    emittedForCheckpoint: BaseMlsService.prototype['emittedForCheckpoint'],
    holdRowsForExport: BaseMlsService.prototype['holdRowsForExport'],
    checkpointBody: BaseMlsService.prototype['checkpointBody'],
    checkpointTurns: new CheckpointTurns(),
    parkWhileHandedOff: async () => {},
    enterHandOffGate: async () => () => {},
    withinHandOffGate: async (_op: string, fn: () => Promise<unknown>) => fn(),
    rowsOwed: new RowsOwedLedger(),
    ...overrides,
  };
}

const persist = (ctx: unknown): Promise<void> =>
  (
    BaseMlsService.prototype as unknown as { persistCheckpoint(): Promise<void> }
  ).persistCheckpoint.call(ctx);

describe('BaseMlsService.persistCheckpoint - rows before ratchet', () => {
  beforeEach(async () => {
    await closeMlsDb();
    globalThis.indexedDB = new IDBFactory();
    resetStateLedgersForTests();
    hydrateStateLedgers(U, {});
    tab.leads = true;
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('stores the held rows BEFORE the export, and releases the hold only once the write settled', async () => {
    const order: string[] = [];
    const observer = {
      onBulkIngestStart: vi.fn(),
      onBulkIngestEnd: vi.fn(),
      holdRowsForCheckpoint: vi.fn(async () => {
        await Promise.resolve();
        order.push('rows stored');
        return () => order.push('released');
      }),
    };
    const ctx = makeCtx([observer], {
      writeCheckpoint: vi.fn(async () => {
        order.push('export');
        await Promise.resolve();
        order.push('written');
      }),
    });

    await persist(ctx);

    expect(order).toEqual(['rows stored', 'export', 'written', 'released']);
  });

  // SECOND REVIEW OF #4053: the tab's lead is held from the EXPORT to the put, not across the row
  // waits before it - those end when the row writes settle, and nothing about a session ending makes
  // that sooner. A checkpoint that must not be refused runs inside an outer hold, which covers them.
  it('holds the tab lead from its export until its put settled - not while it waits on the rows', async () => {
    resetLeadHoldsForTests();
    let storeRows!: () => void;
    const during: Record<string, number> = {};
    const observer = {
      onBulkIngestStart: vi.fn(),
      onBulkIngestEnd: vi.fn(),
      holdRowsForCheckpoint: vi.fn(async () => {
        during.rowWait = leadHoldsInFlight();
        await new Promise<void>((r) => (storeRows = r));
        return () => {};
      }),
    };
    const ctx = makeCtx([observer], {
      writeCheckpoint: vi.fn(async () => {
        during.put = leadHoldsInFlight();
      }),
    });

    const written = persist(ctx);
    await vi.waitFor(() => expect(during.rowWait).toBeDefined());
    // No outer hold here: a session ending now gives the lead up, whatever the rows take.
    expect(during.rowWait).toBe(0);
    expect(leadHoldsInFlight()).toBe(0);

    storeRows();
    await written;
    expect(during.put).toBe(1);
    expect(leadHoldsInFlight()).toBe(0);
  });

  it('releases the hold when the write FAILS too', async () => {
    const release = vi.fn();
    const observer = {
      onBulkIngestStart: vi.fn(),
      onBulkIngestEnd: vi.fn(),
      holdRowsForCheckpoint: vi.fn(async () => release),
    };
    const ctx = makeCtx([observer], {
      writeCheckpoint: vi.fn().mockRejectedValue(new Error('quota exceeded')),
    });

    await expect(persist(ctx)).rejects.toThrow('quota exceeded');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('REFUSES the checkpoint when the rows could not be stored: the state stays behind them, nothing exported', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const firstRelease = vi.fn();
    const ctx = makeCtx([
      {
        onBulkIngestStart: vi.fn(),
        onBulkIngestEnd: vi.fn(),
        holdRowsForCheckpoint: async () => firstRelease,
      },
      {
        onBulkIngestStart: vi.fn(),
        onBulkIngestEnd: vi.fn(),
        holdRowsForCheckpoint: async () => {
          throw new Error('store closed');
        },
      },
    ]);

    await expect(persist(ctx)).rejects.toBeInstanceOf(MlsCheckpointNotWrittenError);
    expect(ctx.writeCheckpoint).not.toHaveBeenCalled();
    // The hold already taken is given back: the other observer buffers again.
    expect(firstRelease).toHaveBeenCalledTimes(1);
  });

  it('an observer that holds no rows (the persister) is not asked', async () => {
    const ctx = makeCtx([{ onBulkIngestStart: vi.fn(), onBulkIngestEnd: vi.fn() }]);
    await persist(ctx);
    expect(ctx.writeCheckpoint).toHaveBeenCalledTimes(1);
  });
  /** Lets every pending continuation run, so "not yet" below means blocked, not slow. */
  const drainMicrotasks = async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };

  it('THE DECRYPT HALF: waits for a frame between its decrypt and its row, THEN stores the buffered rows, THEN exports', async () => {
    const order: string[] = [];
    const rowsOwed = new RowsOwedLedger();
    // A handler that decrypted and has not stored its row yet.
    const settleRow = await rowsOwed.owe();
    const observer = {
      onBulkIngestStart: vi.fn(),
      onBulkIngestEnd: vi.fn(),
      holdRowsForCheckpoint: vi.fn(async () => {
        order.push('buffered rows stored');
        return () => order.push('rows released');
      }),
    };
    const ctx = makeCtx([observer], {
      rowsOwed,
      writeCheckpoint: vi.fn(async () => {
        order.push('export');
      }),
    });

    const checkpoint = persist(ctx);
    // The hold is taken once the send counts are read (IndexedDB): polled, never timed.
    await vi.waitFor(() => expect(rowsOwed['holds']).toBe(1));
    await drainMicrotasks();
    // Nothing is exported, nor are the buffers asked, while the row is owed.
    expect(order).toEqual([]);
    order.push('row written');
    settleRow();
    await checkpoint;

    expect(order).toEqual(['row written', 'buffered rows stored', 'export', 'rows released']);
  });

  it('THE DECRYPT HALF: a frame that asks to decrypt while the checkpoint runs waits until its write settled', async () => {
    const rowsOwed = new RowsOwedLedger();
    let finishWrite!: () => void;
    const ctx = makeCtx([], {
      rowsOwed,
      writeCheckpoint: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishWrite = resolve;
          })
      ),
    });

    const checkpoint = persist(ctx);
    // The send counts are read from IndexedDB first: polled, never timed.
    await vi.waitFor(() => expect(ctx.writeCheckpoint).toHaveBeenCalledTimes(1));
    let decrypting = false;
    const mark = rowsOwed.owe().then((settleRow) => {
      decrypting = true;
      return settleRow;
    });
    await drainMicrotasks();
    // NATIVE (no capture at the call): on native the export runs inside the command: the decrypt waits for the whole write.
    expect(decrypting).toBe(false);
    finishWrite();
    await checkpoint;
    await drainMicrotasks();
    expect(decrypting).toBe(true);
    (await mark)();
  });

  it('THE DECRYPT HALF, ON THE WEB: the decrypts resume at the CAPTURE, never behind a slow seal and put', async () => {
    const rowsOwed = new RowsOwedLedger();
    let finishWrite!: () => void;
    const ctx = makeCtx([], {
      rowsOwed,
      // The web's `save_state` runs in the call's synchronous part.
      checkpointCapturesAtCall: true,
      writeCheckpoint: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishWrite = resolve;
          })
      ),
    });

    const checkpoint = persist(ctx);
    await vi.waitFor(() => expect(ctx.writeCheckpoint).toHaveBeenCalledTimes(1));
    let decrypting = false;
    const mark = rowsOwed.owe().then((settleRow) => {
      decrypting = true;
      return settleRow;
    });
    await drainMicrotasks();
    // The write is still sealing: the decrypt went through all the same.
    expect(decrypting).toBe(true);
    (await mark)();
    finishWrite();
    await checkpoint;
  });

  it('THE DECRYPT HALF: reopens the gate when the checkpoint is refused or fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const rowsOwed = new RowsOwedLedger();
    const ctx = makeCtx(
      [
        {
          onBulkIngestStart: vi.fn(),
          onBulkIngestEnd: vi.fn(),
          holdRowsForCheckpoint: async () => {
            throw new Error('store closed');
          },
        },
      ],
      { rowsOwed }
    );

    await expect(persist(ctx)).rejects.toBeInstanceOf(MlsCheckpointNotWrittenError);
    const settleRow = await rowsOwed.owe();
    expect(rowsOwed.owedCount).toBe(1);
    settleRow();
  });
});

/**
 * ROWS BEFORE RATCHET, THE WALK DECRYPTING IN PLACE (2026-12-06): an archive walk whose session
 * advances the live state registers its buffered rows (`addRowBuffer`), and every checkpoint stores
 * them in the observers' step - after the owed rows, before the export, refused when they fail.
 */
describe('BaseMlsService.addRowBuffer - a walk decrypting in place', () => {
  const addRowBuffer = (ctx: unknown, store: () => Promise<void>): (() => void) =>
    (
      BaseMlsService.prototype as unknown as {
        addRowBuffer(store: () => Promise<void>): () => void;
      }
    ).addRowBuffer.call(ctx, store);

  beforeEach(async () => {
    await closeMlsDb();
    globalThis.indexedDB = new IDBFactory();
    resetStateLedgersForTests();
    hydrateStateLedgers(U, {});
    tab.leads = true;
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('is stored after the owed rows settled and before the export', async () => {
    const order: string[] = [];
    const rowsOwed = new RowsOwedLedger();
    const ctx = makeCtx([], {
      rowsOwed,
      writeCheckpoint: vi.fn(async () => {
        order.push('export');
      }),
    });
    addRowBuffer(ctx, async () => {
      order.push('walk rows stored');
    });
    const settlePage = await rowsOwed.owe();

    const written = persist(ctx);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(order).toEqual([]);
    order.push('page settled');
    settlePage();
    await written;

    expect(order).toEqual(['page settled', 'walk rows stored', 'export']);
  });

  it('refuses the checkpoint at rows when the walk rows cannot be stored, and unregisters', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = makeCtx([]);
    const unregister = addRowBuffer(ctx, async () => {
      throw new Error('store closed');
    });

    await expect(persist(ctx)).rejects.toBeInstanceOf(MlsCheckpointNotWrittenError);
    expect(ctx.writeCheckpoint).not.toHaveBeenCalled();

    unregister();
    await persist(ctx);
    expect(ctx.writeCheckpoint).toHaveBeenCalledTimes(1);
  });

  it('a buffer that unregisters itself inside its hold skips no observer after it', async () => {
    const ctx = makeCtx([]);
    let unregister: () => void = () => {};
    unregister = addRowBuffer(ctx, async () => {
      unregister();
    });
    const after = {
      onBulkIngestStart: vi.fn(),
      onBulkIngestEnd: vi.fn(),
      holdRowsForCheckpoint: vi.fn(async () => () => {}),
    };
    ctx.bulkIngestObservers.push(after);

    await persist(ctx);

    expect(after.holdRowsForCheckpoint).toHaveBeenCalledTimes(1);
    expect(ctx.bulkIngestObservers).toEqual([after]);
  });
});

/**
 * ROWS BEFORE RATCHET, THE RE-SEAL (review of #3851): a device-key change exports the live state to
 * re-seal it, so it takes the two holds a checkpoint takes, in the same order, and is refused as a
 * checkpoint is when a row cannot be stored.
 */
describe('BaseMlsService.changeDeviceKey - rows before ratchet', () => {
  const drainMicrotasks = async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };
  const changeKey = (ctx: unknown, key: string): Promise<void> =>
    (
      BaseMlsService.prototype as unknown as { changeDeviceKey(k: string): Promise<void> }
    ).changeDeviceKey.call(ctx, key);

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('waits for an owed row, THEN stores the buffered rows, THEN re-seals - and releases after it settled', async () => {
    const order: string[] = [];
    const rowsOwed = new RowsOwedLedger();
    // A handler that decrypted and has not stored its row yet.
    const settleRow = await rowsOwed.owe();
    const observer = {
      onBulkIngestStart: vi.fn(),
      onBulkIngestEnd: vi.fn(),
      holdRowsForCheckpoint: vi.fn(async () => {
        order.push('buffered rows stored');
        return () => order.push('rows released');
      }),
    };
    const ctx = makeCtx([observer], {
      rowsOwed,
      changeDeviceKeyImpl: vi.fn(async () => {
        order.push('re-seal');
      }),
    });

    const change = changeKey(ctx, 'new-key');
    await drainMicrotasks();
    // Nothing is re-sealed, nor are the buffers asked, while the row is owed.
    expect(order).toEqual([]);
    order.push('row written');
    settleRow();
    await change;

    expect(order).toEqual(['row written', 'buffered rows stored', 're-seal', 'rows released']);
    expect(ctx.currentDeviceKeyB64).toBe('new-key');
    // The decrypt gate is open again.
    expect(rowsOwed['holds']).toBe(0);
  });

  it('a decrypt asked during the re-seal waits until it settled', async () => {
    const rowsOwed = new RowsOwedLedger();
    let finishReseal!: () => void;
    const ctx = makeCtx([], {
      rowsOwed,
      changeDeviceKeyImpl: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishReseal = resolve;
          })
      ),
    });

    const change = changeKey(ctx, 'new-key');
    await vi.waitFor(() => expect(ctx.changeDeviceKeyImpl).toHaveBeenCalledTimes(1));
    let decrypting = false;
    const mark = rowsOwed.owe().then((settleRow) => {
      decrypting = true;
      return settleRow;
    });
    await drainMicrotasks();
    expect(decrypting).toBe(false);
    finishReseal();
    await change;
    await drainMicrotasks();
    expect(decrypting).toBe(true);
    (await mark)();
  });

  it('is REFUSED while a row cannot be stored: nothing re-sealed, the key does not move, the gate reopens', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const rowsOwed = new RowsOwedLedger();
    const ctx = makeCtx(
      [
        {
          onBulkIngestStart: vi.fn(),
          onBulkIngestEnd: vi.fn(),
          holdRowsForCheckpoint: async () => {
            throw new Error('store closed');
          },
        },
      ],
      { rowsOwed, changeDeviceKeyImpl: vi.fn() }
    );

    await expect(changeKey(ctx, 'new-key')).rejects.toBeInstanceOf(MlsCheckpointNotWrittenError);
    expect(ctx.changeDeviceKeyImpl).not.toHaveBeenCalled();
    expect(ctx.currentDeviceKeyB64).toBe('k');
    expect(rowsOwed['holds']).toBe(0);
  });

  it('releases both holds when the re-seal itself fails, and keeps the old key', async () => {
    const rowsOwed = new RowsOwedLedger();
    const release = vi.fn();
    const ctx = makeCtx(
      [
        {
          onBulkIngestStart: vi.fn(),
          onBulkIngestEnd: vi.fn(),
          holdRowsForCheckpoint: async () => release,
        },
      ],
      { rowsOwed, changeDeviceKeyImpl: vi.fn().mockRejectedValue(new Error('write refused')) }
    );

    await expect(changeKey(ctx, 'new-key')).rejects.toThrow('write refused');
    expect(release).toHaveBeenCalledTimes(1);
    expect(rowsOwed['holds']).toBe(0);
    expect(ctx.currentDeviceKeyB64).toBe('k');
  });
});
