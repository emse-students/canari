// @vitest-environment happy-dom
// Same import-cycle break as the other BaseMlsService specs (auth store -> composables ->
// mlsService -> subclasses -> BaseMlsService).
vi.mock('$lib/services/TauriMlsService', () => ({ TauriMlsService: class {} }));
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));
// The IndexedDB path of the version guard, never the native file.
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => false }));

vi.mock('$lib/utils/chat/historySeenLedger', () => ({
  forgetSeenCipherCaches: vi.fn(),
  stagePendingHistoryMarks: vi.fn(() => 0),
  noteFrameConsumed: vi.fn(),
}));

// The send ledger's `emitted` counts live in IndexedDB (KILL-2): what a follower must not touch is
// observed at the ledger's own seam, the functions that would reset, read, forget or count it.
const ledger = vi.hoisted(() => ({
  resetSendRatchetLedger: vi.fn(async () => {}),
  sendRatchetEntries: vi.fn(async () => []),
  forgetSendRatchetEntries: vi.fn(async () => {}),
  readEmitted: vi.fn(async () => ({})),
}));
vi.mock('$lib/mls-client/sendRatchetLedger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/mls-client/sendRatchetLedger')>()),
  ...ledger,
}));

// THE ROLE OF THE TAB WHOSE CODE IS RUNNING. Both tabs share this one `BaseMlsService` module, so
// the role is set before each tab acts - exactly the fact each real document reads from its own
// election.
const role = vi.hoisted(() => ({
  now: 'undecided' as 'leader' | 'follower' | 'undecided',
  releasedForUnload: false,
}));
vi.mock('$lib/mls-client/tabLeader', () => ({
  getTabLeadership: () => role.now,
  leaderLockReleasedForUnload: () => role.releasedForUnload,
}));

import { CheckpointTurns } from '$lib/mls-client/checkpointTurns';
import { BaseMlsService } from './BaseMlsService';
import { RowsOwedLedger } from '$lib/mls-client/rowsOwed';
import { noteMlsStateLoaded, resetStateAuthorityForTests } from '$lib/mls-client/stateAuthority';
import type * as HexModule from '$lib/utils/hex';
import { installFakeMlsIndexedDb } from '$lib/utils/fakeMlsIndexedDb.test-helper';
import { MLS_STATE_VERSION_KEY as VERSION_KEY, MlsStateWriteRefusedError } from '$lib/utils/hex';

/**
 * A FOLLOWER TAB NEVER WRITES THE ACCOUNT'S MLS STATE - the owner's two-tab report on web `1.6.10`
 * (2026-11-11). A second tab loaded the state as a follower, closed a history window and
 * checkpointed its copy, tagged one above the version it loaded; the leader's next checkpoint
 * reached the same number and was refused as a collision (the guard compared counters across
 * documents until 2026-12-05), and while the follower's counter ran
 * ahead every leader write was refused as stale - the disk held the follower's copy, behind every
 * frame and commit the leader had applied.
 *
 * TWO DOCUMENTS, ONE DISK. Each tab gets its OWN instance of `utils/hex` (its own snapshot counter
 * and its own writer id and adopted record - all per document in a browser), over ONE IndexedDB.
 */
function installSharedIndexedDb(): Map<string, unknown> {
  return installFakeMlsIndexedDb().store;
}

/** One tab: its own `hex` module instance, and a document whose checkpoint writes through it. */
async function openTab(storedVersion: number) {
  vi.resetModules();
  const hex: typeof HexModule = await import('$lib/utils/hex');
  // What `loadMlsState` does on a load: the counter starts from the stored version.
  hex.seedMlsSnapshotSeq(storedVersion);
  const doc = {
    userId: 'u',
    currentDeviceKeyB64: 'k',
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
    rowsOwed: new RowsOwedLedger(),
    bulkIngestObservers: [],
    writeCheckpoint: vi.fn(async (_key: string, latch: HexModule.MlsStateWriteLatch) => {
      const outcome = await hex.saveMlsStateEncrypted(
        'u',
        hex.tagMlsSnapshot(new Uint8Array([storedVersion % 256]), 'checkpoint'),
        latch
      );
      // The class `BaseMlsService` itself imported: the per-tab `hex` instance has its own.
      if (outcome === 'stale')
        throw new MlsStateWriteRefusedError('stale', hex.mlsStaleRefusalCause('u'));
      if (outcome === 'ended') throw new MlsStateWriteRefusedError(outcome);
    }),
    // A live session: a stale refusal ends the document and reloads it (observed, never run).
    stateWritesEnded: false,
    initSettled: true,
    endDocumentAfterRefusedRotation: vi.fn(),
  };
  const persist = () =>
    (
      BaseMlsService.prototype as unknown as { persistCheckpoint(): Promise<void> }
    ).persistCheckpoint.call(doc);
  return { doc, persist, hex };
}

describe('BaseMlsService.persistCheckpoint in two tabs of one account', () => {
  let store: Map<string, unknown>;
  let infoLines: string[];

  beforeEach(() => {
    store = installSharedIndexedDb();
    resetStateAuthorityForTests();
    ledger.readEmitted.mockClear();
    infoLines = [];
    vi.spyOn(console, 'info').mockImplementation((line: string) => void infoLines.push(line));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    role.now = 'undecided';
    role.releasedForUnload = false;
  });

  it("a follower's checkpoint writes nothing, so the leader's next write is never refused", async () => {
    const leader = await openTab(0);
    role.now = 'leader';
    await leader.persist();
    const loaded = store.get(VERSION_KEY) as number;

    // The second tab loads that state as a follower (the incident's boot: restore, history window).
    const follower = await openTab(loaded);
    role.now = 'follower';
    noteMlsStateLoaded(false);
    await expect(follower.persist()).rejects.toMatchObject({
      name: 'MlsStateWriteRefusedError',
      outcome: 'follower-tab',
    });
    // Refused BEFORE anything is captured: no export, no write, nothing declared durable.
    expect(follower.doc.writeCheckpoint).not.toHaveBeenCalled();
    expect(store.get(VERSION_KEY)).toBe(loaded);
    expect(leader.doc.writeCheckpoint).toHaveBeenCalledTimes(1); // the leader's, only

    // The leader moves on: its next number is the one the follower's write used to take.
    role.now = 'leader';
    noteMlsStateLoaded(true);
    await leader.persist();
    expect(store.get(VERSION_KEY)).toBe(loaded + 1);
    expect(leader.doc.writeCheckpoint).toHaveBeenCalledTimes(2);
  });

  it('a follower promoted in place writes nothing until its reload', async () => {
    const tab = await openTab(5);
    noteMlsStateLoaded(false);
    role.now = 'leader'; // promoted: it leads, on the copy it loaded as a follower
    await expect(tab.persist()).rejects.toMatchObject({ outcome: 'follower-tab' });
    expect(tab.doc.writeCheckpoint).not.toHaveBeenCalled();
  });

  it('says the refusal once per page, at info, never as a failure', async () => {
    const tab = await openTab(5);
    role.now = 'follower';
    await expect(tab.persist()).rejects.toBeInstanceOf(Error);
    await expect(tab.persist()).rejects.toBeInstanceOf(Error);
    const said = infoLines.filter((l) => l.includes('does not own the MLS state'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('(follower)');
  });

  it("a leader that released its lock to unload says so, and writes nothing over its successor's read", async () => {
    const tab = await openTab(5);
    noteMlsStateLoaded(true);
    // Its departure (`pagehide` after `beforeunload`): the lock is released and it reads as a follower.
    role.now = 'follower';
    role.releasedForUnload = true;
    await expect(tab.persist()).rejects.toMatchObject({ outcome: 'follower-tab' });
    expect(tab.doc.writeCheckpoint).not.toHaveBeenCalled();
    expect(infoLines.some((l) => l.includes('released the leader lock to unload'))).toBe(true);
    expect(infoLines.some((l) => l.includes('(follower)'))).toBe(false);
  });

  it('a document that has not been elected (a native shell, a test) still writes', async () => {
    const tab = await openTab(7);
    await tab.persist();
    expect(tab.doc.writeCheckpoint).toHaveBeenCalledTimes(1);
    expect(store.get(VERSION_KEY)).toBe(8);
  });
});

/**
 * A CHECKPOINT REFUSED AS STALE ENDS THE DOCUMENT AND RELOADS IT (2026-12-05). The refusal is
 * permanent - the stored state is not one this client descends from, and no later capture of it can
 * be - so a leader that kept running would be a page that saves nothing and looks alive. The two
 * ways a leader meets it, each through the real guard.
 */
describe('BaseMlsService.persistCheckpoint refused as stale', () => {
  let store: Map<string, unknown>;
  let errors: string[];
  let warnings: string[];

  beforeEach(() => {
    store = installSharedIndexedDb();
    resetStateAuthorityForTests();
    errors = [];
    vi.spyOn(console, 'error').mockImplementation((line: string) => void errors.push(String(line)));
    warnings = [];
    vi.spyOn(console, 'warn').mockImplementation(
      (line: string) => void warnings.push(String(line))
    );
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    role.now = 'leader';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    role.now = 'undecided';
  });

  async function expectEnded(
    tab: Awaited<ReturnType<typeof openTab>>,
    cause: 'restore' | 'another-writer'
  ): Promise<void> {
    await expect(tab.persist()).rejects.toMatchObject({ outcome: 'stale', staleCause: cause });
    expect(tab.doc.stateWritesEnded).toBe(true);
    expect(tab.doc.endDocumentAfterRefusedRotation).toHaveBeenCalledTimes(1);
    // A restore is MEANT to refuse every live client: said at warn. Another writer: at error.
    const said = cause === 'restore' ? warnings : errors;
    expect(said.some((l) => l.includes('checkpoint refused as stale'))).toBe(true);
    if (cause === 'restore') expect(errors).toEqual([]);
    // Latched: the next write is refused before anything is captured, and reloads nothing again.
    await expect(tab.persist()).rejects.toMatchObject({ outcome: 'ended' });
    expect(tab.doc.endDocumentAfterRefusedRotation).toHaveBeenCalledTimes(1);
  }

  it("(a) another document's untagged write - a backup restore - under a live leader", async () => {
    const leader = await openTab(0);
    await leader.persist();
    const other = await openTab(0);
    expect(await other.hex.saveMlsStateEncrypted('u', new Uint8Array([9, 9]))).toBe('written');

    await expectEnded(leader, 'restore');
    expect(store.get(VERSION_KEY)).toBe(1);
  });

  it("(b) a former leader's late put landing before the new leader's first write", async () => {
    const former = await openTab(0);
    await former.persist();
    // The new leader loads that state (a promotion reloads) and installs its client over it.
    const leader = await openTab(0);
    const read = (await leader.hex.loadMlsState('u'))!;
    leader.hex.adoptLoadedMlsState('u', read);
    // The former leader's put, sealed before it knew it had lost the lead, lands first.
    await former.persist();

    await expectEnded(leader, 'another-writer');
  });

  it('a refusal during the init fails the init and reloads nothing: the login releases the client', async () => {
    const leader = await openTab(0);
    leader.doc.initSettled = false;
    await leader.persist();
    const other = await openTab(0);
    await other.hex.saveMlsStateEncrypted('u', new Uint8Array([9, 9]));
    await expect(leader.persist()).rejects.toMatchObject({ outcome: 'stale' });
    expect(leader.doc.stateWritesEnded).toBe(true);
    expect(leader.doc.endDocumentAfterRefusedRotation).not.toHaveBeenCalled();
  });
});

describe('BaseMlsService in a follower tab sends nothing and judges no ledger', () => {
  afterEach(() => {
    role.now = 'undecided';
    resetStateAuthorityForTests();
    vi.restoreAllMocks();
  });

  it('refuses a frame before the catch-up wait, the settle or the encrypt, and accuses the caller', async () => {
    role.now = 'follower';
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line: string) => void errors.push(line));
    const doc = {
      waitForCatchUpIdle: vi.fn(),
      settleBeforeSend: vi.fn(),
      emitFrame: vi.fn(),
    };
    const send = (
      BaseMlsService.prototype as unknown as {
        sendMessage(groupId: string, bytes: Uint8Array): Promise<unknown>;
      }
    ).sendMessage.call(doc, 'group-123456789', new Uint8Array([1]));

    await expect(send).rejects.toMatchObject({ name: 'FollowerTabSendError' });
    expect(doc.waitForCatchUpIdle).not.toHaveBeenCalled();
    expect(doc.settleBeforeSend).not.toHaveBeenCalled();
    expect(doc.emitFrame).not.toHaveBeenCalled();
    expect(errors.some((l) => l.includes('not routed to the leader tab'))).toBe(true);
  });

  it('a tab promoted in place refuses a frame as reload-owed, at warn - not the routing defect', async () => {
    noteMlsStateLoaded(false);
    role.now = 'leader'; // promoted: it leads, on the copy it loaded as a follower
    const errors: string[] = [];
    const warnings: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line: string) => void errors.push(line));
    vi.spyOn(console, 'warn').mockImplementation((line: string) => void warnings.push(line));
    const doc = { waitForCatchUpIdle: vi.fn(), settleBeforeSend: vi.fn(), emitFrame: vi.fn() };
    const send = (
      BaseMlsService.prototype as unknown as {
        sendMessage(groupId: string, bytes: Uint8Array): Promise<unknown>;
      }
    ).sendMessage.call(doc, 'group-123456789', new Uint8Array([1]));

    await expect(send).rejects.toMatchObject({
      name: 'FollowerTabSendError',
      refusal: 'reload-owed',
    });
    expect(doc.emitFrame).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
    expect(warnings.some((l) => l.includes('reloads'))).toBe(true);
  });

  it('leaves the shared send ledger to the leader: no reset, no forget, no burn', async () => {
    role.now = 'follower';
    Object.values(ledger).forEach((fn) => fn.mockClear());
    const doc = {
      userId: 'u',
      freshStart: true,
      owedSendBurns: new Map([['g', new Map([[1, 2]])]]),
      unprovenSendRatchets: new Set(['k']),
      restoredEpochOf: vi.fn(),
      skipSendGenerations: vi.fn(),
      persistCheckpoint: vi.fn(),
    };
    await (
      BaseMlsService.prototype as unknown as { reconcileSendRatchets(): Promise<void> }
    ).reconcileSendRatchets.call(doc);

    // A fresh start in the leader resets the ledger; this copy's fresh start resets, reads and
    // forgets nothing of the leader's counts.
    expect(ledger.resetSendRatchetLedger).not.toHaveBeenCalled();
    expect(ledger.sendRatchetEntries).not.toHaveBeenCalled();
    expect(ledger.forgetSendRatchetEntries).not.toHaveBeenCalled();
    expect(doc.restoredEpochOf).not.toHaveBeenCalled();
    expect(doc.skipSendGenerations).not.toHaveBeenCalled();
    expect(doc.persistCheckpoint).not.toHaveBeenCalled();
    // Its own in-memory debts are dropped: this copy never sends.
    expect(doc.owedSendBurns.size).toBe(0);
  });
});
