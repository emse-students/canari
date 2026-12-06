// @vitest-environment happy-dom
/**
 * ROWS BEFORE RATCHET, THE WALK DECRYPTING IN PLACE (2026-12-06, the last hole of the reviews of
 * #3851).
 *
 * A sequential decrypt session (Tauri, the web fallback) advances the LIVE ratchet at `decryptPage`,
 * and the walk wrote its rows once, at its end: a checkpoint taken mid-walk exported advances whose
 * rows existed only in memory, and a kill there lost them (the next replay found the frames spent).
 * Now the page is a live decrypt: marked owed before its decrypt (`oweRow`) and settled once its
 * frames are in the walk's buffers, which every checkpoint stores before it exports
 * (`addRowBuffer`). Every replayed system event is applied under the mark: none awaits a request
 * (a notice names from what is held, a bundle's windows are read before the mark).
 *
 * The checkpoint below is the order `persistCheckpoint` keeps: hold the owed rows, store every row
 * buffer, then export - what is stored at the export is what a kill right after it keeps.
 */
const names = vi.hoisted(() => ({ release: null as null | (() => void), hang: false }));
vi.mock('$lib/utils/users/displayName', () => ({
  resolveDisplayNames: vi.fn(async () => {
    if (names.hang) await new Promise<void>((resolve) => (names.release = resolve));
    return (id: string) => id;
  }),
  knownDisplayNameOrId: vi.fn((id: string) => id),
}));
vi.mock('$lib/utils/chat/historyReconcile', () => ({
  escalateReconciliation: vi.fn().mockResolvedValue(true),
}));

import type { StoredMessage } from '$lib/db/types';
import type { HistoryPage } from '$lib/mls-client/historyTypes';
import type { MlsBatchProcessResult } from '$lib/mls-client/IMlsService';
import { RowHoldRefusedError, RowsOwedLedger } from '$lib/mls-client/rowsOwed';
import { ConversationRefusedError, RowRefusedError } from '$lib/db/rowWriteFailure';
import { createMlsServiceStub } from '$lib/mls-client/test/fixtures/mlsServiceStub';
import { encodeAppMessage, mkSystem, mkText } from '$lib/proto/codec';
import { hydrateStateLedgers, resetStateLedgersForTests } from '$lib/mls-client/stateLedgers';
import { toBase64 } from '$lib/utils/hex';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';
import {
  REPLAY_EVENTS_UNDER_THE_MARK,
  replayConversationHistory,
  resetSeenCipherCacheForTests,
} from './history';
import { forgetConversationMoves, recordConversationMove } from './conversationMoves';
import { deleteConversationOwningWriters } from '$lib/db/conversationDeletion';
import { resolveDisplayNames } from '$lib/utils/users/displayName';
import { readSource } from '../../../test/sourceTree';

const USER = 'user-walk';
const GROUP = 'group-walk';
const HEAD = '1786655259999-0';

const archiveRow = (n: number) => ({
  id: `178665525094${n}-0`,
  sender_id: 'peer',
  content: toBase64(new Uint8Array([0x40 + n, 0x41, 0x42, n])),
  timestamp: String(1786655250940 + n),
});
const text = (messageId: string): MlsBatchProcessResult => ({
  ok: true,
  plaintext: encodeAppMessage({ ...mkText(`body ${messageId}`), messageId }),
});
const systemFrame = (event: string, data: object, messageId: string): MlsBatchProcessResult => ({
  ok: true,
  plaintext: encodeAppMessage({
    ...mkSystem(event, JSON.stringify(data)),
    messageId,
    sentAt: 1786655250941,
  }),
});
const departure = (): MlsBatchProcessResult => ({
  ok: true,
  plaintext: encodeAppMessage({
    ...mkSystem('memberLeft', JSON.stringify({ userId: 'peer' })),
    messageId: 'notice-1',
    sentAt: 1786655250941,
  }),
});

/** A promise and its resolution, for the steps the case drives. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets every pending turn run: the walk reaches its next real wait. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A store of rows by id, with the reads and writes the walk makes. */
function fakeStore() {
  const rows = new Map<string, StoredMessage>();
  const storage = {
    getMessagesByIds: vi.fn(async (_c: string, ids: readonly string[]) => ({
      rows: new Map(ids.filter((i) => rows.has(i)).map((i) => [i, rows.get(i)!])),
      unreadable: new Set<string>(),
    })),
    saveMessagesIfAbsent: vi.fn(async (list: StoredMessage[]) => {
      for (const row of list) if (!rows.has(row.id)) rows.set(row.id, row);
      return new Set(list.map((row) => row.id));
    }),
    mergeMessages: vi.fn(
      async (
        _c: string,
        ids: readonly string[],
        merge: (row: StoredMessage) => StoredMessage | null
      ) => {
        for (const i of ids) {
          const current = rows.get(i);
          const next = current ? merge(current) : null;
          if (next) rows.set(i, next);
        }
        return new Set(ids);
      }
    ),
    getPendingMutations: vi.fn().mockResolvedValue({ entries: [], removedUnreadable: 0 }),
    /** This device's "deleted here" record: none unless a case writes one. */
    wasConversationDeleted: vi.fn(async (_id: string) => false),
  };
  return { rows, storage };
}

/**
 * One walk over a first page of `pageRows`, whose next page is the case's to answer, with a real
 * owed-rows ledger and the row buffers it registers.
 */
function startWalk(opts: {
  pageRows: ReturnType<typeof archiveRow>[];
  decryptPage: () => Promise<MlsBatchProcessResult[]>;
  advancesLiveState: boolean;
  /** A message the conversation shows and the store holds before the walk. */
  shown?: boolean;
  saveConversation?: (contactName: string) => Promise<void>;
  /** This device's own withheld windows, as the server answers them (default: counted, none). */
  getGroupWithheld?: () => Promise<ReadonlyMap<string, readonly never[]>>;
}) {
  const ledger = new RowsOwedLedger();
  const buffers: Array<() => Promise<void>> = [];
  const { rows, storage } = fakeStore();
  let conversation: unknown = undefined;
  if (opts.shown) {
    rows.set('m-0', {
      id: 'm-0',
      conversationId: GROUP,
      senderId: 'peer',
      content: 'hello',
      timestamp: 1786655250000,
    } as StoredMessage);
    conversation = {
      id: GROUP,
      name: 'peer',
      messages: [
        {
          id: 'm-0',
          senderId: 'peer',
          content: 'hello',
          timestamp: new Date(1786655250000),
          isOwn: false,
        },
      ],
    };
  }
  const nextPage = deferred<HistoryPage>();
  const oweRow = vi.fn(() => ledger.owe());
  const addRowBuffer = vi.fn((store: () => Promise<void>) => {
    buffers.push(store);
    return () => {
      const at = buffers.indexOf(store);
      if (at >= 0) buffers.splice(at, 1);
    };
  });
  const decryptPage = vi.fn(opts.decryptPage);
  const mlsService = createMlsServiceStub({
    getLocalGroups: vi.fn().mockReturnValue([GROUP]),
    oweRow,
    addRowBuffer,
    createDecryptSession: vi.fn().mockResolvedValue({
      advancesLiveState: opts.advancesLiveState,
      decryptPage,
      finish: vi.fn().mockResolvedValue(true),
    }),
    fetchHistory: vi.fn(() => nextPage.promise),
    getGroupWithheld: vi.fn(
      opts.getGroupWithheld ?? (async () => new Map([[USER.toLowerCase(), [] as never[]]]))
    ),
  });
  const walk = replayConversationHistory({
    mlsService,
    id: GROUP,
    contactName: 'peer',
    userId: USER,
    deviceKey: () => 'device-key',
    storage: storage as never,
    getConversation: () => conversation as never,
    setConversation: (_name, next) => {
      conversation = next;
    },
    ...(opts.saveConversation ? { saveConversation: opts.saveConversation } : {}),
    messageReactions: new ReactionsByConversation(),
    log: () => undefined,
    primedFirstPage: { rows: opts.pageRows, head: HEAD },
  });
  /** `persistCheckpoint`'s order: the owed rows, then every row buffer, then the export. */
  const checkpoint = async (): Promise<Set<string>> => {
    const release = await ledger.hold();
    try {
      for (const store of buffers.slice()) await store();
      return new Set(rows.keys()); // what the export claims, and a kill right after it keeps
    } finally {
      release();
    }
  };
  return {
    /** The conversation leaves memory - a deletion, a leave or a purge. */
    forget: () => {
      conversation = undefined;
    },
    walk,
    nextPage,
    checkpoint,
    buffers,
    rows,
    storage,
    ledger,
    oweRow,
    addRowBuffer,
    decryptPage,
  };
}

beforeEach(() => {
  resetSeenCipherCacheForTests();
  resetStateLedgersForTests();
  hydrateStateLedgers(USER, {});
  names.hang = false;
  names.release = null;
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('a walk decrypting in place - rows before ratchet', () => {
  it('a checkpoint mid-walk stores the rows of the pages already decrypted before it exports', async () => {
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [text('m-1')],
      advancesLiveState: true,
    });
    // Page 1 is decrypted - its advance is in the live state - and the walk awaits page 2.
    await vi.waitFor(() => expect(w.decryptPage).toHaveBeenCalled());
    await settle();

    const atExport = await w.checkpoint();

    expect(atExport.has('m-1')).toBe(true);

    w.nextPage.resolve({ rows: [] });
    await w.walk;
    // Written, so the buffer leaves every checkpoint.
    expect(w.buffers).toHaveLength(0);
  });

  it('a checkpoint asked while the page decrypts waits for it, then stores its rows', async () => {
    const page = deferred<MlsBatchProcessResult[]>();
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: () => page.promise,
      advancesLiveState: true,
    });
    await vi.waitFor(() => expect(w.decryptPage).toHaveBeenCalled());
    expect(w.ledger.owedCount).toBe(1);

    let exported: Set<string> | null = null;
    const taken = w.checkpoint().then((rows) => (exported = rows));
    await settle();
    // The export would claim an advance whose row is nowhere yet: it waits.
    expect(exported).toBeNull();

    page.resolve([text('m-1')]);
    await taken;
    expect(exported!.has('m-1')).toBe(true);

    w.nextPage.resolve({ rows: [] });
    await w.walk;
  });

  it('a notice is in the store at a checkpoint taken while a name lookup would hang: it awaits none', async () => {
    names.hang = true;
    const page = deferred<MlsBatchProcessResult[]>();
    const w = startWalk({
      pageRows: [archiveRow(1), archiveRow(2)],
      decryptPage: () => page.promise,
      advancesLiveState: true,
    });
    await vi.waitFor(() => expect(w.decryptPage).toHaveBeenCalled());

    // Asked while the page decrypts: it waits for the page's mark, which settles once the notice is
    // in the walk's buffers - drawn from the names held, never a lookup.
    let exported: Set<string> | null = null;
    const taken = w.checkpoint().then((rows) => (exported = rows));
    page.resolve([departure(), text('m-2')]);
    await taken;

    expect(exported!.has('notice-1')).toBe(true);
    expect(exported!.has('m-2')).toBe(true);
    expect(resolveDisplayNames).not.toHaveBeenCalled();

    w.nextPage.resolve({ rows: [] });
    await w.walk;
  });

  it('a replayed bundle is applied under the mark: its rows are in the store at a checkpoint asked during the page', async () => {
    const page = deferred<MlsBatchProcessResult[]>();
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: () => page.promise,
      advancesLiveState: true,
    });
    await vi.waitFor(() => expect(w.decryptPage).toHaveBeenCalled());

    let exported: Set<string> | null = null;
    const taken = w.checkpoint().then((rows) => (exported = rows));
    page.resolve([
      systemFrame(
        'history_bundle',
        {
          messages: [
            { id: 'b-1', senderId: 'peer', content: 'restored', timestamp: 1786655250000 },
          ],
        },
        'bundle-1'
      ),
    ]);
    await taken;

    expect(exported!.has('b-1')).toBe(true);

    w.nextPage.resolve({ rows: [] });
    await w.walk;
  });

  it('applies under the mark every event the replay handles - none of them awaits a request', () => {
    // AN ASSERTED SEAM: every event `applyReplaySystemEvent` branches on, read from its source. One
    // added there without being read for a request and a checkpoint, and listed, fails here - left
    // off the list it would be applied past the mark, and a kill after a checkpoint taken in between
    // would lose its row on this device.
    const source = readSource('src/lib/utils/chat/historySystemEvents.ts');
    const handled = new Set(
      [...source.matchAll(/parsed\.system\.event === '([A-Za-z_]+)'/g)].map((m) => m[1])
    );
    for (const ignored of ['history_digest', 'history_pull']) handled.add(ignored);
    expect(handled.size).toBeGreaterThan(15);
    expect([...handled].filter((event) => !REPLAY_EVENTS_UNDER_THE_MARK.has(event))).toEqual([]);
  });

  it('reads its own windows ONCE per walk, however many pages it decrypts', async () => {
    const getGroupWithheld = vi.fn(async () => new Map([[USER.toLowerCase(), [] as never[]]]));
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [text('m-1')],
      advancesLiveState: true,
      getGroupWithheld,
    });
    await vi.waitFor(() => expect(w.decryptPage).toHaveBeenCalledTimes(1));
    w.nextPage.resolve({ rows: [archiveRow(2)] });
    await w.walk;

    expect(w.decryptPage).toHaveBeenCalledTimes(2);
    expect(getGroupWithheld).toHaveBeenCalledTimes(1);
  });

  it('reads its own windows BEFORE the page mark: a hanging read holds no checkpoint', async () => {
    const windows = deferred<ReadonlyMap<string, readonly never[]>>();
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [
        systemFrame(
          'history_bundle',
          {
            messages: [
              { id: 'b-1', senderId: 'peer', content: 'restored', timestamp: 1786655250000 },
            ],
          },
          'bundle-1'
        ),
      ],
      advancesLiveState: true,
      getGroupWithheld: () => windows.promise,
    });
    await settle();
    await settle();

    // The read hangs, and no mark stands: the checkpoint is not held by a request.
    expect(w.ledger.owedCount).toBe(0);
    let exported: Set<string> | null = null;
    void w.checkpoint().then((rows) => (exported = rows));
    await settle();
    expect(exported).not.toBeNull();

    windows.resolve(new Map([[USER.toLowerCase(), []]]));
    w.nextPage.resolve({ rows: [] });
    await w.walk;
    expect(w.rows.has('b-1')).toBe(true);
  });

  it('a walk that throws after decrypting in place still writes what it decrypted', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [text('m-1')],
      advancesLiveState: true,
    });
    await vi.waitFor(() => expect(w.decryptPage).toHaveBeenCalled());
    await settle();

    w.nextPage.reject(new Error('page 2 unreachable'));
    await w.walk;

    expect(w.rows.has('m-1')).toBe(true);
    expect(w.buffers).toHaveLength(0);
  });

  it('a worker session, whose advance is installed only at its end, takes no mark and registers no buffer', async () => {
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [text('m-1')],
      advancesLiveState: false,
    });
    await vi.waitFor(() => expect(w.decryptPage).toHaveBeenCalled());
    w.nextPage.resolve({ rows: [] });
    await w.walk;

    expect(w.oweRow).not.toHaveBeenCalled();
    expect(w.addRowBuffer).not.toHaveBeenCalled();
    expect(w.rows.has('m-1')).toBe(true);
  });
});

/**
 * THE POST-SAVE PASS AND THE CONVERSATION ROW ARE ROWS TOO (review of #4505): a deletion, an edit, a
 * reaction or a read watermark the walk replayed is the effect of a frame whose advance the state
 * holds. Their write used to be logged and dropped - the walk went on, and the next checkpoint
 * exported past them. A failure now keeps the walk's buffers registered with every checkpoint, which
 * retries them first and is refused until they land.
 */
describe('a walk whose mutations or conversation row could not be written', () => {
  it('keeps a failed post-save pass for the checkpoints, and the next one stores it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [systemFrame('delete_message', { messageId: 'm-0' }, 'del-1')],
      advancesLiveState: true,
      shown: true,
    });
    const merge = w.storage.mergeMessages.getMockImplementation()!;
    w.storage.mergeMessages
      .mockRejectedValueOnce(new Error('store busy'))
      .mockRejectedValueOnce(new Error('store busy'));
    w.nextPage.resolve({ rows: [] });
    await w.walk;

    expect(w.rows.get('m-0')?.isDeleted).toBeFalsy();
    expect(w.buffers).toHaveLength(1);

    w.storage.mergeMessages.mockImplementation(merge);
    await w.checkpoint();

    expect(w.rows.get('m-0')?.isDeleted).toBe(true);
    expect(w.buffers).toHaveLength(0);
  });

  it('saves a merged read state until the save lands, though memory already holds it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const saveConversation = vi
      .fn<(contactName: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('store busy'))
      .mockRejectedValueOnce(new Error('store busy'))
      .mockResolvedValue(undefined);
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [systemFrame('read_receipt', { messageIds: ['m-0'] }, 'rr-1')],
      advancesLiveState: true,
      shown: true,
      saveConversation,
    });
    w.nextPage.resolve({ rows: [] });
    await w.walk;
    expect(w.buffers).toHaveLength(1);

    await w.checkpoint();

    expect(saveConversation).toHaveBeenCalledTimes(3);
    expect(w.buffers).toHaveLength(0);
  });

  it('a worker walk whose write fails registers its buffers too: the install hands its advance over', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [systemFrame('delete_message', { messageId: 'm-0' }, 'del-1')],
      advancesLiveState: false,
      shown: true,
    });
    w.storage.mergeMessages.mockRejectedValue(new Error('store closed'));
    w.nextPage.resolve({ rows: [] });
    await w.walk;

    expect(w.buffers).toHaveLength(1);
    await expect(w.checkpoint()).rejects.toBeInstanceOf(RowHoldRefusedError);
  });
});

/** A refusal of the row itself, as the store types it at the throw. */
const poison = (rowId: string) =>
  new RowRefusedError(rowId, Object.assign(new Error('refused'), { name: 'DataError' }));

/**
 * A DETERMINISTIC REFUSAL IS DROPPED, NEVER KEPT (review of #4505): kept, a row the store refuses for
 * what it is refused every checkpoint for good - no commit, no join - and a reload built it again.
 */
describe('a walk whose write the store refuses for what it is', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('drops a poison row of the known-row merge, and the checkpoints pass', async () => {
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [text('m-0')],
      advancesLiveState: true,
      shown: true,
    });
    w.storage.mergeMessages.mockImplementation(async () => {
      throw poison('m-0');
    });
    w.nextPage.resolve({ rows: [] });
    await w.walk;

    expect(w.buffers).toHaveLength(0);
    await expect(w.checkpoint()).resolves.toBeDefined();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('POISON ROW m-0'),
      expect.anything()
    );
  });

  it('drops a poison row of the post-save merge, and the checkpoints pass', async () => {
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [systemFrame('delete_message', { messageId: 'm-0' }, 'del-1')],
      advancesLiveState: true,
      shown: true,
    });
    w.storage.mergeMessages.mockImplementation(async () => {
      throw poison('m-0');
    });
    w.nextPage.resolve({ rows: [] });
    await w.walk;

    expect(w.buffers).toHaveLength(0);
    await expect(w.checkpoint()).resolves.toBeDefined();
  });

  it('drops a conversation row the store refuses, and the checkpoints pass', async () => {
    const saveConversation = vi.fn(async () => {
      throw new ConversationRefusedError(GROUP, 'SQLITE_CONSTRAINT', new Error('refused'));
    });
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [systemFrame('read_receipt', { messageIds: ['m-0'] }, 'rr-1')],
      advancesLiveState: true,
      shown: true,
      saveConversation,
    });
    w.nextPage.resolve({ rows: [] });
    await w.walk;

    expect(saveConversation).toHaveBeenCalledTimes(1);
    expect(w.buffers).toHaveLength(0);
  });
});

describe('a walk buffer kept for the checkpoints', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('says its failure ONCE for the episode, and its end in one line', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [systemFrame('delete_message', { messageId: 'm-0' }, 'del-1')],
      advancesLiveState: true,
      shown: true,
    });
    const merge = w.storage.mergeMessages.getMockImplementation()!;
    w.storage.mergeMessages.mockRejectedValue(new Error('store busy'));
    w.nextPage.resolve({ rows: [] });
    await w.walk;
    await expect(w.checkpoint()).rejects.toBeInstanceOf(RowHoldRefusedError);
    await expect(w.checkpoint()).rejects.toBeInstanceOf(RowHoldRefusedError);

    const walkLines = () =>
      error.mock.calls.filter((call) => String(call[0]).startsWith('[HISTORY]'));
    expect(walkLines()).toHaveLength(1);

    w.storage.mergeMessages.mockImplementation(merge);
    await w.checkpoint();
    expect(info).toHaveBeenCalledWith(expect.stringContaining('checkpoints resume'));
    expect(walkLines()).toHaveLength(1);
  });

  /** A walk whose page write fails until the case lets it through, its conversation gone by then. */
  async function walkKeptThenGone(gone: (w: ReturnType<typeof startWalk>) => void) {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const w = startWalk({
      pageRows: [archiveRow(1), archiveRow(2)],
      decryptPage: async () => [
        text('m-new'),
        systemFrame('delete_message', { messageId: 'm-0' }, 'del-1'),
      ],
      advancesLiveState: true,
      shown: true,
    });
    const merge = w.storage.mergeMessages.getMockImplementation()!;
    const save = w.storage.saveMessagesIfAbsent.getMockImplementation()!;
    w.storage.mergeMessages.mockRejectedValue(new Error('store busy'));
    w.storage.saveMessagesIfAbsent.mockRejectedValue(new Error('store busy'));
    w.nextPage.resolve({ rows: [] });
    await w.walk;
    expect(w.buffers).toHaveLength(1);

    gone(w);
    w.storage.mergeMessages.mockClear();
    w.storage.mergeMessages.mockImplementation(merge);
    w.storage.saveMessagesIfAbsent.mockImplementation(save);
    await w.checkpoint();
    return w;
  }

  it('is dropped, not written back, once this device recorded the conversation deleted', async () => {
    const w = await walkKeptThenGone((walk) => {
      walk.forget();
      walk.storage.wasConversationDeleted.mockResolvedValue(true);
    });

    expect(w.storage.mergeMessages).not.toHaveBeenCalled();
    expect(w.rows.has('m-new')).toBe(false);
    expect(w.rows.get('m-0')?.isDeleted).toBeFalsy();
    expect(w.buffers).toHaveLength(0);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('1 unwritten row(s)'));
  });

  it('writes its rows when its DM moved onto the joined group mid-walk - routed, never dropped', async () => {
    const w = await walkKeptThenGone((walk) => {
      walk.forget();
      recordConversationMove('peer', 'joined-group');
      walk.storage.wasConversationDeleted.mockClear();
    });
    forgetConversationMoves();

    expect(w.rows.has('m-new')).toBe(true);
    expect(w.rows.get('m-0')?.isDeleted).toBe(true);
    expect(w.storage.wasConversationDeleted).not.toHaveBeenCalled();
    expect(w.buffers).toHaveLength(0);
  });

  it('writes its rows when its conversation is merely absent from memory, no removal recorded', async () => {
    const w = await walkKeptThenGone((walk) => walk.forget());

    expect(w.rows.has('m-new')).toBe(true);
    expect(w.rows.get('m-0')?.isDeleted).toBe(true);
    expect(w.buffers).toHaveLength(0);
  });
});

describe('what the page mark covers, and what a write repeats', () => {
  it('a read receipt is applied under the mark: a checkpoint asked during the page stores it', async () => {
    const page = deferred<MlsBatchProcessResult[]>();
    const saveConversation = vi.fn(async () => {});
    const w = startWalk({
      pageRows: [archiveRow(1), archiveRow(2)],
      decryptPage: () => page.promise,
      advancesLiveState: true,
      shown: true,
      saveConversation,
    });
    await vi.waitFor(() => expect(w.decryptPage).toHaveBeenCalled());

    const taken = w.checkpoint();
    page.resolve([departure(), systemFrame('read_receipt', { messageIds: ['m-0'] }, 'rr-1')]);
    await taken;
    expect(saveConversation).toHaveBeenCalledTimes(1);

    w.nextPage.resolve({ rows: [] });
    await w.walk;
  });

  it('the post-save pass merges a row again only when its values changed', async () => {
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [systemFrame('delete_message', { messageId: 'm-0' }, 'del-1')],
      advancesLiveState: true,
      shown: true,
    });
    await vi.waitFor(() => expect(w.decryptPage).toHaveBeenCalled());
    await settle();
    await w.checkpoint();
    expect(w.storage.mergeMessages).toHaveBeenCalledTimes(1);

    w.nextPage.resolve({ rows: [] });
    await w.walk;
    expect(w.storage.mergeMessages).toHaveBeenCalledTimes(1);
    expect(w.rows.get('m-0')?.isDeleted).toBe(true);
  });
});

/**
 * THE DELETION OWNS THE WALK'S WRITES (third review of #4505): a deletion committed between the
 * walk's "deleted here" check and its write brought the rows back under a deleted conversation.
 */
describe('a deletion of the conversation interleaved with the walk write', () => {
  it('waits for the write that already checked, so its rows are deleted with the rest', async () => {
    const check = deferred<boolean>();
    let deletedHere = false;
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [text('m-new')],
      advancesLiveState: true,
      shown: true,
    });
    w.storage.wasConversationDeleted.mockImplementationOnce(() => check.promise);
    w.storage.wasConversationDeleted.mockImplementation(async () => deletedHere);
    w.nextPage.resolve({ rows: [] });
    await vi.waitFor(() => expect(w.storage.wasConversationDeleted).toHaveBeenCalled());

    // The deletion lands while the write sits between its check and its rows.
    const deletion = deleteConversationOwningWriters(GROUP, async () => {
      w.rows.clear();
      deletedHere = true;
    });
    check.resolve(false);
    await deletion;
    await w.walk;

    expect(deletedHere).toBe(true);
    expect(w.rows.has('m-new')).toBe(false);
  });

  it('refuses a write that starts during the deletion, and drops its rows once it committed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const commit = deferred<void>();
    let deletedHere = false;
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [text('m-new')],
      advancesLiveState: true,
      shown: true,
    });
    w.storage.wasConversationDeleted.mockImplementation(async () => deletedHere);
    await vi.waitFor(() => expect(w.decryptPage).toHaveBeenCalled());
    await settle();

    const deletion = deleteConversationOwningWriters(GROUP, async () => {
      await commit.promise;
      w.rows.clear();
      deletedHere = true;
    });
    await expect(w.checkpoint()).rejects.toBeInstanceOf(RowHoldRefusedError);
    expect(w.rows.has('m-new')).toBe(false);
    // An ordinary deletion is no store failure: said at INFO, never in the ERROR episode.
    expect(info).toHaveBeenCalledWith(expect.stringContaining('waits for the deletion'));
    expect(
      error.mock.calls.filter((call) => String(call[0]).includes('could not be written'))
    ).toHaveLength(0);

    commit.resolve();
    await deletion;
    await w.checkpoint();
    w.nextPage.resolve({ rows: [] });
    await w.walk;

    expect(w.rows.has('m-new')).toBe(false);
    expect(w.buffers).toHaveLength(0);
  });
});

describe('what names the walk to a deletion, and a stale checkpoint snapshot', () => {
  it('a deletion named by the conversation KEY, not the group id, still waits for the write', async () => {
    const check = deferred<boolean>();
    const deleted = new Set<string>();
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [text('m-new')],
      advancesLiveState: true,
      shown: true,
    });
    w.storage.wasConversationDeleted.mockImplementationOnce(() => check.promise);
    w.storage.wasConversationDeleted.mockImplementation(async (key: string) => deleted.has(key));
    w.nextPage.resolve({ rows: [] });
    await vi.waitFor(() => expect(w.storage.wasConversationDeleted).toHaveBeenCalled());

    // Callers delete by the map key ('peer'); the walk writes under GROUP.
    const deletion = deleteConversationOwningWriters('peer', async () => {
      w.rows.clear();
      deleted.add('peer');
    });
    check.resolve(false);
    await deletion;
    await w.walk;

    expect(w.rows.has('m-new')).toBe(false);
  });

  it('a buffer released is a no-op when a checkpoint snapshot still calls it', async () => {
    const w = startWalk({
      pageRows: [archiveRow(1)],
      decryptPage: async () => [text('m-new')],
      advancesLiveState: true,
      shown: true,
    });
    await vi.waitFor(() => expect(w.buffers).toHaveLength(1));
    const stale = w.buffers[0];
    w.nextPage.resolve({ rows: [] });
    await w.walk;
    expect(w.buffers).toHaveLength(0);

    w.storage.getMessagesByIds.mockClear();
    w.storage.wasConversationDeleted.mockClear();
    await stale();
    expect(w.storage.getMessagesByIds).not.toHaveBeenCalled();
    expect(w.storage.wasConversationDeleted).not.toHaveBeenCalled();
  });
});
