import { ConversationRefusedError, isRowRefusal, RowRefusedError } from './rowWriteFailure';
import { drainStoreWork, markStoreClosing, markStoreOpen } from './backgroundStoreWork';
import { IdbConnection, type IdbVersionChangeAnswer } from './idbConnection';
import { nameRankFields, nameSyncField, parseNameSync } from '$lib/utils/chat/groupName';
import { groupImageFields, parseImageRef } from '$lib/utils/chat/groupImage';
import { encryptData, decryptData, PayloadUnreadableError } from '../encryption';
import { appendLog } from '$lib/utils/sessionLog';
import { LocalizedError } from '$lib/utils/localizedError';
import { m } from '$lib/paraglide/messages';
import { normalizeConversationLifecycle } from '$lib/utils/chat/groupLifecycle';
import { deviceWindowMs, parseHistoryFloor } from '$lib/utils/chat/historyWindow';
import {
  invalidateAllHistoryStateKeys,
  invalidateHistoryStateKey,
} from '$lib/utils/chat/historyStateKey';
import { parseLocalReadSeed, parseReadWatermarks } from '$lib/utils/chat/readState';
import type {
  ConversationMeta,
  EncryptedGraineRow,
  GraineSessionRead,
  GraineWriteExpectation,
  EncryptedMessageRow,
  IStorage,
  MessageMove,
  MessageRowStanding,
  OutboxEntry,
  PageKey,
  OwedRekey,
  PendingGroupExit,
  SealedPayload,
  SealedPayloadSwap,
  SealedStore,
  StoredDistributionGroup,
  StoredGraineSession,
  StoredMessage,
  StoredMessagePatch,
  StoredRowsById,
  StoredMessageMerge,
  PendingMutation,
  PendingMutationLimits,
  PendingMutationRead,
  PendingMutationReseal,
  PendingMutationWrite,
} from './types';
import { FeedPageUnreadableError, StoreWriteRefusedError, isPendingGroupExitKind } from './types';
import {
  joinPendingMutation,
  pendingMessageTag,
  pendingMutationPrimaryKey,
  pendingMutationTags,
  splitPendingMutation,
} from './pendingMutationCodec';
import { casMergeMessages, type RevisedRow, type RevisedWrite } from './messageCas';
import { moveMessageRows } from './messageMove';
import {
  attachOutboxBlob,
  clearOutboxBlobsLast,
  deleteOutboxBlobQuietly,
  idbCommitted,
  OutboxBlobStore,
  outboxBlobReleased,
  writeOutboxWithBlob,
} from './outboxBlob';
import {
  decodeOutboxEntry,
  encodeOutboxSensitive,
  isOutboxClearPatch,
  mergeOutboxEntry,
  OutboxPayloadUnreadableError,
  outboxClearColumns,
  outboxKindHoldsBlob,
  OUTBOX_CLEAR_PATCH_KEYS,
  REEL_TAKE_RECORDS,
} from './outboxCodec';
import {
  byNewestSession,
  decodeGraineSession,
  encodeGraineSensitive,
  graineWriteRefusal,
  sealedIvB64,
  graineClearColumns,
  toEncryptedGraineRow,
  type GraineClearColumns,
} from './graineCodec';
import {
  compareStoredOrder,
  fromMessagePayload,
  mergeStoredMessage,
  singleConversationOf,
  storedOrderAt,
  toMessagePayload,
} from './messagePayload';
import { readStoredTimestampMs, storedTimeInWindow } from '$lib/utils/dates';
import { heldSalonAttachmentIds } from '$lib/utils/chat/salonUnsent';
import { MESSAGES_INCARNATION_KEY, newStoreIncarnation } from './storeIncarnation';
import {
  deriveOrderKeysInChunks,
  OrderKeyDerivations,
  type OrderKeyDerivation,
} from './orderKeyDerivation';

// ---------------------------------------------------------------------------
// IndexedDB implementation (Web / PWA)
// ---------------------------------------------------------------------------

/** The schema version `init` opens; every branch of its upgrade handler is written against it. */
const IDB_SCHEMA_VERSION = 16;

/** The key/value store the message store's incarnation lives in (v16, `storeIncarnation.ts`). */
const STORE_META = 'storeMeta';
/**
 * The `storeMeta` key prefix of a conversation this device DELETED (`wasConversationDeleted`): the
 * durable "deleted here" fact the outbox's lane pass reads. A record, not a store, so no schema
 * upgrade: `storeMeta` already exists on every database since v16.
 */
const DELETED_CONVERSATION_PREFIX = 'deleted-conversation:';
/**
 * The `storeMeta` key prefix of a DM re-key whose queued entries are not all moved (`recordOwedRekey`):
 * one record per old group, `{ key, toId, attempts }`, so concurrent writers never lose each other's.
 */
const OWED_REKEY_PREFIX = 'owed-rekey:';

/**
 * THE `messages` STORE IS KEYED BY ITS CONVERSATION (v15): a stored message is the pair
 * `[conversationId, id]`. A message id is chosen by the frame that carries it, so the same id may
 * name a row in two conversations, and each conversation keeps its own.
 */
const MESSAGE_KEY_PATH = ['conversationId', 'id'];

/** The index of the message id alone (v15): `findMessageConversations`. */
const MESSAGES_BY_ID = 'byId';

/** The v15 staging store, renamed `messages` once every row is copied into it. */
const MESSAGES_REKEY_STAGING = 'messagesRekey';

/** The store of mutations whose message is not here yet (`PendingMutation`), since v13. */
const PENDING_MUTATIONS = 'pendingMutations';

/**
 * Its eviction order within one sender of one conversation: `[conversationId, senderTag, tier, at]` -
 * reactions (tier 0) before deletions and edits (tier 1), oldest frame first, ties by primary key.
 */
const PENDING_BY_SENDER_TIER_AT = 'bySenderTierAt';

/**
 * The messages index pages were read from until v12: `[conversationId, timestamp]`, so one
 * conversation's rows are CONTIGUOUS and in `sentAt` order. `byConversation` orders a
 * conversation's rows by id, which is why a page used to read every row of the conversation and
 * sort them to keep fifty. Kept because the v11 step repairs string timestamps by walking it.
 */
const MESSAGES_BY_CONVERSATION_TIME = 'byConversationTime';

/**
 * The messages index a page is read from since v12: `[conversationId, orderAt, id]`, the key the
 * timeline sorts on (`storedOrderAt` - the server's receive time when the row knows it) with ties
 * broken by id, the pair a page boundary is drawn on. Every row has an `orderAt`: a row stored before
 * v12 or imported from a backup carries its `timestamp` there PROVISIONALLY, flagged
 * `orderPending` ({@link MESSAGES_BY_CONVERSATION_PENDING}, `$lib/db/orderKeyDerivation`).
 */
const MESSAGES_BY_CONVERSATION_ORDER = 'byConversationOrder';

/**
 * The provisional rows, `[conversationId, orderPending, id]`: only a row carrying `orderPending` has
 * an entry, so the index empties as the derivation keys the rows, and a save (which writes the row
 * without the flag) leaves it.
 */
const MESSAGES_BY_CONVERSATION_PENDING = 'byConversationPending';

/** The value of `orderPending` on a provisional row; the property is absent on every other row. */
const ORDER_PENDING = 1;

/**
 * One conversation's rows in {@link MESSAGES_BY_CONVERSATION_ORDER}. Bounded by numbers on both ends
 * because an IndexedDB key orders every number before every string: an unbounded range would hand a
 * row whose key was stored as a string to the reverse cursor FIRST, as the newest message. The v11
 * upgrade rewrote those timestamps ({@link normalizeStoredTimestamps}), every key is written from a
 * number since, and `importEncryptedRow` refuses a row it cannot read a number from.
 */
function conversationOrderRange(conversationId: string): IDBKeyRange {
  return IDBKeyRange.bound([conversationId, -Infinity], [conversationId, Infinity]);
}

/** One conversation's rows strictly below `before` on the pair `(orderAt, id)`. */
function conversationOrderBelow(conversationId: string, before: PageKey): IDBKeyRange {
  return IDBKeyRange.bound(
    [conversationId, -Infinity],
    [conversationId, before.orderAt, before.id],
    false,
    true
  );
}

/** One conversation's rows at or above `from` on the pair `(orderAt, id)`. */
function conversationOrderFrom(conversationId: string, from: PageKey): IDBKeyRange {
  return IDBKeyRange.bound([conversationId, from.orderAt, from.id], [conversationId, Infinity]);
}

/**
 * One conversation's provisional rows in {@link MESSAGES_BY_CONVERSATION_PENDING}, strictly after
 * the id `after` when given. The upper bound `[]` sorts above every string id.
 */
function conversationPendingRange(conversationId: string, after?: string): IDBKeyRange {
  return after === undefined
    ? IDBKeyRange.bound([conversationId, ORDER_PENDING], [conversationId, ORDER_PENDING, []])
    : IDBKeyRange.bound(
        [conversationId, ORDER_PENDING, after],
        [conversationId, ORDER_PENDING, []],
        true,
        false
      );
}

/**
 * Rewrites every stored timestamp that is not a number into one, inside the v11 upgrade.
 *
 * WHY THEY EXIST. `SqliteStorage.getAllEncryptedRows` handed its `timestamp` column to the backup
 * as the plugin returned it, and on Android an INTEGER column can come back as a STRING
 * (`readStoredTimestampMs`). A backup taken on a phone and restored in a browser therefore wrote
 * string timestamps here. The old page read sorted with `b.timestamp - a.timestamp`, which coerces,
 * so nothing showed; an index orders a string after every number, so the new read would not.
 *
 * Cheap on purpose: it walks the NEW index and jumps from each conversation's first numeric key
 * straight past its numbers (`continue([conversationId, ''])` - the lowest string key), so it reads
 * one entry per conversation plus the rows it repairs, never every row. A row whose timestamp
 * cannot be read as a time at all is left as it is and counted, and so is a row with no timestamp,
 * which no compound index can hold: neither can be placed in a conversation's order, and the
 * warning is the only trace a later reader would have that a page leaves them out.
 */
function normalizeStoredTimestamps(tx: IDBTransaction, then: () => void): void {
  const store = tx.objectStore('messages');
  let repaired = 0;
  let unreadable = 0;
  const cursorReq = store.index(MESSAGES_BY_CONVERSATION_TIME).openCursor();
  cursorReq.onerror = () => {
    console.error('[IDB] Migration v10->v11: timestamp cursor error', cursorReq.error);
    tx.abort();
  };
  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (!cursor) {
      reportUnplacedRows(store, repaired, unreadable);
      then();
      return;
    }
    const [conversationId, raw] = cursor.key as [string, unknown];
    if (typeof raw === 'number') {
      cursor.continue([conversationId, '']);
      return;
    }
    const ms = readStoredTimestampMs(raw);
    if (ms === undefined) {
      unreadable++;
    } else {
      cursor.update({ ...cursor.value, timestamp: ms });
      repaired++;
    }
    cursor.continue();
  };
}

/**
 * Keys every stored row that has no `orderAt` PROVISIONALLY, inside the v12 upgrade: its
 * `timestamp` as the key and the {@link ORDER_PENDING} flag, so every row is in the page index from
 * the first read on and the derivation finds it (`$lib/db/orderKeyDerivation`). Nothing is decrypted
 * - the device key is not known here. Runs AFTER the v11 repair when both are owed (`then`): two
 * cursors updating the same rows in one transaction would each write back the value it read, and the
 * later write would drop the other's change. A row whose timestamp cannot be read is left unkeyed
 * and counted: no index can place it, as the v11 step already reported.
 */
function keyStoredRowsProvisionally(tx: IDBTransaction): void {
  const store = tx.objectStore('messages');
  let keyed = 0;
  let unplaced = 0;
  const cursorReq = store.openCursor();
  cursorReq.onerror = () => {
    console.error('[IDB] Migration v11->v12: provisional key cursor error', cursorReq.error);
    tx.abort();
  };
  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (!cursor) {
      if (keyed > 0) {
        console.info(
          `[IDB] Migration v11->v12: ${keyed} message row(s) keyed provisionally on their sentAt - derived behind the page reads`
        );
      }
      if (unplaced > 0) {
        console.error(
          `[IDB] Migration v11->v12: ${unplaced} message row(s) with no readable timestamp left unkeyed - no page will show them`
        );
      }
      return;
    }
    const row = cursor.value;
    if (typeof row.orderAt !== 'number') {
      const timestamp = readStoredTimestampMs(row.timestamp);
      if (timestamp === undefined) {
        unplaced++;
      } else {
        cursor.update({ ...row, timestamp, orderAt: timestamp, orderPending: ORDER_PENDING });
        keyed++;
      }
    }
    cursor.continue();
  };
}

/**
 * A `messages` store keyed by `[conversationId, id]` ({@link MESSAGE_KEY_PATH}), with every index the
 * reads walk - created under `name`, the staging name of the v15 step.
 */
function createKeyedMessageStore(db: IDBDatabase, name: string): IDBObjectStore {
  const store = db.createObjectStore(name, { keyPath: MESSAGE_KEY_PATH });
  store.createIndex('byConversation', 'conversationId', { unique: false });
  // The id ALONE, which the key `[conversationId, id]` cannot serve (`findMessageConversations`).
  store.createIndex(MESSAGES_BY_ID, 'id', { unique: false });
  store.createIndex(MESSAGES_BY_CONVERSATION_TIME, ['conversationId', 'timestamp'], {
    unique: false,
  });
  store.createIndex(MESSAGES_BY_CONVERSATION_ORDER, ['conversationId', 'orderAt', 'id'], {
    unique: false,
  });
  store.createIndex(MESSAGES_BY_CONVERSATION_PENDING, ['conversationId', 'orderPending', 'id'], {
    unique: false,
  });
  return store;
}

/**
 * Writes the message store's incarnation inside the upgrade transaction (`storeIncarnation.ts`): a
 * new one when the store is new (`fresh`), otherwise one only if the database never had any - a
 * database older than v16 gets its first, once. Atomic with the upgrade, like everything in it.
 */
function recordMessageStoreIncarnation(db: IDBDatabase, tx: IDBTransaction, fresh: boolean): void {
  if (!db.objectStoreNames.contains(STORE_META))
    db.createObjectStore(STORE_META, { keyPath: 'key' });
  const meta = tx.objectStore(STORE_META);
  const record = { key: MESSAGES_INCARNATION_KEY, value: newStoreIncarnation() };
  if (fresh) {
    meta.put(record);
    return;
  }
  const held = meta.get(MESSAGES_INCARNATION_KEY);
  held.onsuccess = () => {
    if (!held.result) meta.put(record);
  };
}

/**
 * THE v14 -> v15 STEP: `messages` re-keyed by `[conversationId, id]`. An object store's key path
 * cannot change, so a staging store is created with the new one, every row is copied into it by a
 * cursor, the old store is deleted and the staging store renamed `messages` - then `then` runs (the
 * other row walks, which read the store by name and so meet the new one).
 *
 * RESUMABLE BY CONSTRUCTION: it runs inside the versionchange transaction, which is atomic - a kill
 * or an abort anywhere in it leaves the database at its old version with its old store untouched,
 * and the next open runs the whole step again. Nothing is decided from a clock; the version stamp
 * commits with the rows. A store whose key path is already the pair (a fresh database's) is left as
 * it is.
 *
 * A row the new key cannot hold (no string conversation or id - an IndexedDB key must be valid) was
 * never reachable by any read, every one of which goes through its conversation; it is counted and
 * said at error rather than aborting the upgrade, which would leave the store unopenable.
 */
function rekeyMessagesByConversation(db: IDBDatabase, tx: IDBTransaction, then: () => void): void {
  const old = tx.objectStore('messages');
  if (Array.isArray(old.keyPath)) {
    then();
    return;
  }
  const staging = createKeyedMessageStore(db, MESSAGES_REKEY_STAGING);
  let copied = 0;
  let unkeyable = 0;
  const walk = old.openCursor();
  walk.onerror = () => {
    console.error('[IDB] Migration v14->v15: message cursor error', walk.error);
    tx.abort();
  };
  walk.onsuccess = () => {
    const cursor = walk.result;
    if (cursor) {
      const row = cursor.value as { conversationId?: unknown; id?: unknown };
      // Every row with a conversation is kept: its id was the old store's key, so it is a valid key
      // whatever its type, and the pair is one too. Only a row with no string conversation has
      // nothing to be keyed under.
      if (typeof row.conversationId === 'string') {
        staging.put(row);
        copied++;
      } else {
        unkeyable++;
      }
      cursor.continue();
      return;
    }
    db.deleteObjectStore('messages');
    staging.name = 'messages';
    console.info(`[IDB] Migration v14->v15: ${copied} message row(s) keyed by (conversation, id)`);
    if (unkeyable > 0) {
      console.error(
        `[IDB] Migration v14->v15: ${unkeyable} message row(s) with no string conversation could not be keyed by one - not carried: no conversation read ever reached them`
      );
    }
    then();
  };
}

/**
 * THE v13 -> v14 STEP: every conversation's one-time LOCAL READ SEED (`ConversationMeta.localReadSeed`),
 * decided INSIDE the versionchange transaction - which is exclusive: no tab, no poll, no push-cache
 * write of this or any other bundle can touch the store until it commits (an older tab gets
 * `versionchange` and closes, {@link IndexedDbStorage.onVersionChange}; a blocked open is rejected
 * and logged). So "held before the upgrade" is a property of the store, not of an app-level order.
 *
 * PER ROW, from its OWN rows: the newest server time among them, read in the clear from the order
 * key (`orderAt` is `messageTime` - the server's time when the row knows it, its `sentAt` otherwise,
 * `messagePayload.ts`). A row whose `orderAt` equals its `timestamp` is undated (or still provisional)
 * and says nothing about the server's clock, so it is skipped: one phone running fast would otherwise
 * push the seed past messages not received yet. A conversation with no dated row gets 0 - nothing
 * held before the upgrade is covered, and everything that arrives counts. A row that already holds a
 * number keeps it, so the step is a no-op twice. Two walks in sequence, never two cursors at once.
 */
export function seedLocalReadPointsInUpgrade(tx: IDBTransaction): void {
  const names = tx.objectStoreNames;
  if (!names.contains('messages') || !names.contains('conversations')) {
    console.info('[IDB] Migration v13->v14: no conversations or no messages - nothing to seed');
    return;
  }
  const newest = new Map<string, number>();
  const walk = tx.objectStore('messages').openCursor();
  walk.onerror = () => {
    console.error('[IDB] Migration v13->v14: message cursor error', walk.error);
    tx.abort();
  };
  walk.onsuccess = () => {
    const cursor = walk.result;
    if (cursor) {
      const row = cursor.value as {
        conversationId?: unknown;
        orderAt?: unknown;
        orderPending?: unknown;
        timestamp?: unknown;
      };
      const at = row.orderAt;
      const stamped = readStoredTimestampMs(row.timestamp);
      if (
        typeof row.conversationId === 'string' &&
        typeof at === 'number' &&
        Number.isFinite(at) &&
        at > 0 &&
        stamped !== undefined &&
        at !== stamped &&
        row.orderPending !== ORDER_PENDING
      ) {
        newest.set(row.conversationId, Math.max(newest.get(row.conversationId) ?? 0, at));
      }
      cursor.continue();
      return;
    }
    let seeded = 0;
    let considered = 0;
    const rows = tx.objectStore('conversations').openCursor();
    rows.onerror = () => {
      console.error('[IDB] Migration v13->v14: conversation cursor error', rows.error);
      tx.abort();
    };
    rows.onsuccess = () => {
      const conv = rows.result;
      if (!conv) {
        console.info(
          `[IDB] Migration v13->v14: local read seed written on ${considered} conversation(s), ${seeded} of them past a dated message`
        );
        return;
      }
      const value = conv.value as ConversationMeta;
      if (typeof value.localReadSeed !== 'number') {
        const localReadSeed = newest.get(value.id) ?? 0;
        conv.update({ ...value, localReadSeed });
        considered++;
        if (localReadSeed > 0) seeded++;
      }
      conv.continue();
    };
  };
}

/**
 * The end of {@link normalizeStoredTimestamps}: says what it repaired, and counts the rows the new
 * index cannot hold (no timestamp) against the ones `byConversation` holds - two index counts,
 * nothing decrypted. Silent when there is nothing to say, which is every database written by a
 * browser alone.
 */
function reportUnplacedRows(store: IDBObjectStore, repaired: number, unreadable: number): void {
  const all = store.index('byConversation').count();
  all.onsuccess = () => {
    const indexed = store.index(MESSAGES_BY_CONVERSATION_TIME).count();
    indexed.onsuccess = () => {
      const missing = all.result - indexed.result;
      if (repaired > 0) {
        console.warn(
          `[IDB] Migration v10->v11: ${repaired} message row(s) carried a string timestamp (a backup restored from a phone) - rewritten as numbers`
        );
      }
      if (unreadable > 0 || missing > 0) {
        console.error(
          `[IDB] Migration v10->v11: ${unreadable} message row(s) with an unreadable timestamp and ${missing} with none - no page will show them`
        );
      }
    };
  };
}

/**
 * The local store could not be opened, with the browser's own reason attached.
 *
 * A TYPE rather than a string, and the string it replaced said `'IndexedDB open error'` and threw
 * `request.error` away - so the one caller who might have wanted to know WHY (a quota that is full,
 * a store the browser refuses in a private window, a corrupt database) got a sentence it could only
 * have branched on by reading it. `cause` carries the DOMException; `blocked` separates the one
 * failure that is not an error at all.
 */
export class StorageOpenError extends LocalizedError {
  /** The developer sentence for the log; `message` is the reader's (a `LocalizedError`). */
  readonly detail: string;
  constructor(
    readonly dbName: string,
    readonly blocked: boolean,
    options?: { cause?: unknown }
  ) {
    super(blocked ? m.storage_open_blocked() : m.storage_open_failed());
    if (options && 'cause' in options) this.cause = options.cause;
    this.detail = blocked
      ? `IndexedDB open blocked for ${dbName} - another tab holds an older version open`
      : `IndexedDB open failed for ${dbName}`;
    this.name = 'StorageOpenError';
  }
}

/**
 * IStorage implementation backed by the browser's IndexedDB API.
 * Used in the web / PWA build; falls back from SqliteStorage when Tauri is not available.
 * Database name is scoped per user: `CanariDB_<userId>`.
 */
/**
 * Every `IndexedDbStorage` that currently holds an open connection.
 *
 * WHY A REGISTRY AND NOT A PARAMETER. `getStorage()` is a FACTORY, not a singleton: every call
 * constructs a new `IndexedDbStorage` and opens its own connection to `CanariDB_<userId>`. Only one
 * of those connections is ever reachable afterwards - the one the session keeps on its context - so
 * the factory hands out handles whose lifetime belongs to nobody, and `wipeDeviceToFactory` used to
 * take a `closeStorage` callback that could only ever close the one the caller happened to hold.
 *
 * `indexedDB.deleteDatabase` does not fail on an open connection, it BLOCKS. Measured on prod by
 * HEAL-REVOKE-9 on 2026-08-30: loading `/posts` opens TWO connections - the session's and
 * `ConversationsMiniPanel`'s, which states in its own comment that it deliberately never closes -
 * so a device revoked while its owner was on that page logged `CanariDB_... is still open elsewhere
 * - delete deferred`, then `1 store(s) SURVIVED the wipe`, and kept its message store until some
 * later moment nobody controls. A destructive security control does not get to finish "later".
 *
 * This is the same answer `closeMlsDb` gives for `CanariDBMls_<userId>`: the connection is closed
 * where it is CREATED, by the module that creates it, because no caller can see the others.
 */
const openConnections = new Set<IndexedDbStorage>();

/** Byte equality of two stored ciphertexts - the compare half of {@link IndexedDbStorage.swapSealedPayloads}. */
function sameBytes(a: Uint8Array | undefined, b: Uint8Array): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Closes every open connection to a `CanariDB_<userId>` database, so a delete can COMPLETE.
 *
 * Returns how many were closed - a wipe that reports nothing cannot be told from a wipe that found
 * nothing, and those have different fixes. It is safe to call with none open.
 *
 * WEB STORES ONLY, AND DELIBERATELY SO. `SqliteStorage.close()` tears down a connection pool shared
 * with whatever else is running, which is why `ConversationsMiniPanel` cannot close its own handle;
 * this touches only the WebView's IndexedDB, which every platform has and which every platform's
 * wipe already deletes unconditionally.
 */
export async function closeOpenIndexedDbStores(): Promise<number> {
  const held = [...openConnections];
  await Promise.all(held.map((s) => s.close()));
  return held.length;
}

export class IndexedDbStorage implements IStorage {
  private readonly dbName: string;
  /**
   * The connection to `CanariDB_<userId>`, reopened when the system closes it (a WebView suspended
   * for hours; `idbConnection.ts`). Its handle is never cached here: every call asks for it.
   */
  private readonly connection: IdbConnection;
  /** `init()` succeeded and neither `close()` nor an upgrade by a newer tab ended this store. */
  private usable = false;
  /** The bytes of queued attachments, in their own database (see outboxBlob.ts). */
  private readonly blobs: OutboxBlobStore;
  private readonly userId: string;
  /** One order-key derivation in flight per conversation (`$lib/db/orderKeyDerivation`). */
  private readonly orderKeyDerivations = new OrderKeyDerivations();

  /** Create a storage instance for the given user. Call init() before using. */
  constructor(userId: string) {
    this.dbName = `CanariDB_${userId}`;
    this.userId = userId;
    this.blobs = new OutboxBlobStore(userId);
    this.connection = new IdbConnection({
      name: this.dbName,
      version: IDB_SCHEMA_VERSION,
      upgrade: (db, tx, oldVersion) => this.upgrade(db, tx, oldVersion),
      onVersionChange: (event) => this.onVersionChange(event),
      /**
       * A BLOCKED OPEN IS THE ONE OUTCOME THAT NEVER ARRIVES ON ITS OWN.
       *
       * `onblocked` fires when this open needs a version change and another tab still holds the old
       * version. It is not an error and it is not a success: before it was handled the open simply
       * never settled and `init()` hung for as long as the other tab stayed open - a start-up with no
       * bound, and nothing logged to say why.
       *
       * It rejects rather than waiting, because waiting is the caller's decision and there is
       * something for a person to DO about it. The message says what to do.
       */
      onBlocked: () => {
        console.error(
          `[DB] IndexedDB upgrade blocked for ${this.dbName} - another tab is holding an older ` +
            'version of this database open. Close the other tabs and reload.'
        );
        return new StorageOpenError(this.dbName, true);
      },
      openError: (cause) => {
        const failure = new StorageOpenError(this.dbName, false, { cause });
        console.error(`[DB] ${failure.detail}: ${String(cause)}`);
        return failure;
      },
      // Registered while a connection is OPEN and nowhere else: an open connection is exactly what
      // defers a delete, so the set holds what is open rather than what was ever constructed.
      onOpen: () => openConnections.add(this),
      onDrop: () => openConnections.delete(this),
    });
  }

  /** Whether the IndexedDB connection is open. See {@link IStorage.isOpen}. */
  get isOpen(): boolean {
    return this.usable;
  }

  /**
   * Closes the connection so the database can be DELETED deterministically.
   *
   * `indexedDB.deleteDatabase` does not fail while a connection is open - it fires `onblocked` and
   * completes at some later moment nobody controls. See {@link IStorage.close}.
   */
  async close(): Promise<void> {
    // CLOSING FIRST (no background read may start now), THEN the ones started finish, BEFORE the
    // store stops being usable.
    markStoreClosing(this);
    await drainStoreWork(this);
    openConnections.delete(this);
    this.usable = false;
    await this.blobs.close();
    await this.connection.close();
  }

  /**
   * ANOTHER TAB NEEDS A NEWER SCHEMA: THIS ONE LETS GO AND RELOADS (review of #1896).
   *
   * Without it, a tab still running the previous bundle held its connection open and every newer
   * tab's open was BLOCKED (`StorageOpenError`, "close the other tabs") until the old one closed -
   * which a member with a forgotten tab never does. The old bundle cannot reopen the upgraded
   * database either (it asks for the version below), so closing and reloading onto the new bundle is
   * the only state it can continue from. `db.close()` lets the transactions already running finish.
   * The reload drops what this tab held only in memory (a chat composer's text, a PIN prompt); that
   * is decided, not overlooked - why no guard defers it is in docs/wiki/frontend/modules/posts.md.
   *
   * A DELETE (`newVersion === null`, the revoked-device wipe of another tab) is deliberately left as
   * it was: this tab reopening would re-create the database the wipe is removing.
   */
  private onVersionChange(event: IDBVersionChangeEvent): IdbVersionChangeAnswer {
    if (event.newVersion === null) {
      console.warn(
        `[DB] ${this.dbName} is being deleted by another tab - this tab keeps its connection until it closes`
      );
      return 'keep';
    }
    console.warn(
      `[DB] ${this.dbName} is being upgraded to v${event.newVersion} by a newer tab - closing this connection and reloading`
    );
    // Ended, not merely closed: this bundle cannot reopen the upgraded database (it asks for the
    // version below), so nothing reopens it - the reload does.
    this.usable = false;
    if (typeof window !== 'undefined') window.location.reload();
    return 'close';
  }

  /** Open (or upgrade) the IndexedDB database, applying the schema migrations up to {@link IDB_SCHEMA_VERSION}. */
  async init(): Promise<void> {
    await this.connection.open();
    markStoreOpen(this);
    this.usable = true;
  }

  /**
   * The schema migrations, run inside the `versionchange` transaction of an open that needs one.
   *
   * Version 3: conversation.id is now the MLS groupId UUID (was human-readable contactName).
   * Migration: the conversations store is recreated (same keyPath 'id') and all existing
   * rows are migrated by setting id = groupId (old rows had a separate groupId field).
   * Version 5: adds the `outbox` store (queued outbound messages).
   * Version 6: PBKDF2+salt -> deviceKeyB64 (direct AES-256-GCM). Drops all encrypted
   *            messages/outbox rows - they will be re-fetched from the server.
   * Version 7: adds the `graine` store (community-channel session seeds).
   * Version 8: adds the `pendingGroupExits` store (a delete/leave the server has not answered).
   * Version 9: adds the `distributionGroups` store (which held groups carry Graine seeds).
   * Version 10: adds the `feedPages` store (the feed's stored first pages, sealed).
   * Version 11: adds the `byConversationTime` index on messages ([conversationId, timestamp]).
   * Version 13: adds the `pendingMutations` store (mutations whose message is not here yet).
   * Version 14: writes each conversation's local read seed (`seedLocalReadPointsInUpgrade`).
   * Version 15: keys `messages` by `[conversationId, id]` (`rekeyMessagesByConversation`).
   */
  private upgrade(db: IDBDatabase, tx: IDBTransaction, oldVersion: number): void {
    // Read BEFORE any branch: below v6 every branch recreates `messages`, and a database with no
    // `messages` store at all is new - in both cases the store this upgrade leaves is a new
    // lifetime, and it gets a new incarnation (`recordMessageStoreIncarnation`).
    const messagesAreNew = !db.objectStoreNames.contains('messages') || oldVersion < 6;

    if (oldVersion < 2) {
      // Drop legacy v1 messages store (no conversation support)
      if (db.objectStoreNames.contains('messages')) {
        db.deleteObjectStore('messages');
      }

      if (!db.objectStoreNames.contains('conversations')) {
        db.createObjectStore('conversations', { keyPath: 'id' });
      }

      const msgStore = db.createObjectStore('messages', { keyPath: 'id' });
      msgStore.createIndex('byConversation', 'conversationId', { unique: false });
    }

    if (oldVersion < 4) {
      // Encryption format changed from Argon2+ChaCha20 (WASM) to PBKDF2+AES-GCM
      // (SubtleCrypto). Old ciphertext is unreadable - drop all message rows.
      // Conversations are kept; messages will be re-fetched from the server.
      if (db.objectStoreNames.contains('messages')) {
        db.deleteObjectStore('messages');
      }
      const freshMsgStore = db.createObjectStore('messages', { keyPath: 'id' });
      freshMsgStore.createIndex('byConversation', 'conversationId', { unique: false });
    }

    if (oldVersion < 5) {
      // Queued outbound messages (sensitive payload encrypted with the user PIN).
      if (!db.objectStoreNames.contains('outbox')) {
        const outboxStore = db.createObjectStore('outbox', { keyPath: 'id' });
        outboxStore.createIndex('byConversation', 'conversationId', { unique: false });
        outboxStore.createIndex('bySentAt', 'sentAt', { unique: false });
      }
    }

    if (oldVersion < 6) {
      // v5→v6: PBKDF2+salt replaced by direct deviceKeyB64 AES-256-GCM.
      // All encrypted rows (messages, outbox) are dropped - messages will be
      // re-fetched from the server and re-encrypted with the device key.
      // Conversations (plaintext metadata) are preserved.
      if (db.objectStoreNames.contains('messages')) {
        db.deleteObjectStore('messages');
      }
      if (db.objectStoreNames.contains('outbox')) {
        db.deleteObjectStore('outbox');
      }
      const freshMsgStore = db.createObjectStore('messages', { keyPath: 'id' });
      freshMsgStore.createIndex('byConversation', 'conversationId', { unique: false });
      const freshOutboxStore = db.createObjectStore('outbox', { keyPath: 'id' });
      freshOutboxStore.createIndex('byConversation', 'conversationId', { unique: false });
      freshOutboxStore.createIndex('bySentAt', 'sentAt', { unique: false });
    }

    if (oldVersion < 7) {
      // Graine session seeds. Purely additive: nothing existing is dropped, because the seeds
      // this store will hold are the first key material the server cannot re-serve, and a
      // migration that cleared them would be throwing away history no peer may still have.
      if (!db.objectStoreNames.contains('graine')) {
        const graineStore = db.createObjectStore('graine', { keyPath: 'sessionId' });
        graineStore.createIndex('byChannel', 'channelId', { unique: false });
        graineStore.createIndex('byWorkspace', 'workspaceId', { unique: false });
      }
    }

    if (oldVersion < 8) {
      // Group exits decided locally and not yet answered by the server. Purely additive, and
      // EMPTY on every existing database, which is the honest state: a delete lost to a transport
      // failure before this store existed left nothing behind to recover from, and inventing
      // rows here would be guessing at intentions no column ever recorded.
      if (!db.objectStoreNames.contains('pendingGroupExits')) {
        db.createObjectStore('pendingGroupExits', { keyPath: 'groupId' });
      }
    }

    if (oldVersion < 9) {
      // Key-distribution groups this device holds. Additive and EMPTY on every existing
      // database, which is safe rather than lossy: the community loop registers each group again
      // on the first load, which is what writes its row, and the frames refused before it are
      // re-fetched by that same registration (see `registerDistributionGroup`).
      if (!db.objectStoreNames.contains('distributionGroups')) {
        db.createObjectStore('distributionGroups', { keyPath: 'groupId' });
      }
    }

    if (oldVersion < 10) {
      // The feed's stored first pages (`$lib/posts/feedStore`). Additive and EMPTY on every
      // existing database, which is the honest state: the next feed answer writes the first one.
      if (!db.objectStoreNames.contains('feedPages')) {
        db.createObjectStore('feedPages', { keyPath: 'key' });
      }
    }

    if (oldVersion < 11) {
      // The page read's index (see `getMessagesPage`). Built over the rows already stored, inside
      // this upgrade transaction, so no row exists that it does not cover. Taken from the
      // TRANSACTION rather than a handle above: a database below v6 recreated `messages` in this
      // same upgrade, and the index belongs on the store that now exists.
      const messages = tx.objectStore('messages');
      if (!messages.indexNames.contains(MESSAGES_BY_CONVERSATION_TIME)) {
        messages.createIndex(MESSAGES_BY_CONVERSATION_TIME, ['conversationId', 'timestamp'], {
          unique: false,
        });
      }
    }

    if (oldVersion < 12) {
      // The page read's index on the ORDER key (see `getMessagesPage`), and the provisional
      // rows' index. The rows already stored carry no `orderAt` - it is derived from the
      // ciphertext, which this upgrade cannot read - so they are keyed provisionally on their
      // `timestamp` and derived behind the page reads (`$lib/db/orderKeyDerivation`).
      const messages = tx.objectStore('messages');
      if (!messages.indexNames.contains(MESSAGES_BY_CONVERSATION_ORDER)) {
        messages.createIndex(MESSAGES_BY_CONVERSATION_ORDER, ['conversationId', 'orderAt', 'id'], {
          unique: false,
        });
      }
      if (!messages.indexNames.contains(MESSAGES_BY_CONVERSATION_PENDING)) {
        messages.createIndex(
          MESSAGES_BY_CONVERSATION_PENDING,
          ['conversationId', 'orderPending', 'id'],
          { unique: false }
        );
      }
    }

    if (oldVersion < 13) {
      // Mutations whose message is not here yet (`PendingMutation`). Additive and EMPTY on every
      // existing database, which is the honest state: a mutation dropped before this store
      // existed left nothing behind to recover. No message row is touched.
      if (!db.objectStoreNames.contains(PENDING_MUTATIONS)) {
        // Keyed on TAGS of the message id, the sender and the slot (`pendingMutationCodec.ts`),
        // never on the values: nothing at rest says who reacted with what to which message.
        const pending = db.createObjectStore(PENDING_MUTATIONS, {
          keyPath: ['conversationId', 'messageTag', 'senderTag', 'kind', 'slotTag'],
        });
        pending.createIndex(
          PENDING_BY_SENDER_TIER_AT,
          ['conversationId', 'senderTag', 'tier', 'at'],
          { unique: false }
        );
      }
    }

    // v15 -> v16: the message store's incarnation (`IStorage.messageStoreIncarnation`). The
    // v15 re-key below carries every row, so it keeps the incarnation; only a store this upgrade
    // made anew mints one. A future branch that recreates `messages` must set `messagesAreNew`.
    recordMessageStoreIncarnation(db, tx, messagesAreNew);

    // v14 -> v15 FIRST (`rekeyMessagesByConversation`): the store is replaced, so every walk
    // below runs after it, on the store that now bears the name.
    rekeyMessagesByConversation(db, tx, () => this.walkStoredRows(tx, oldVersion));
  }

  /**
   * The row walks an upgrade owes, run once the v15 re-key has put the `messages` store in place.
   */
  private walkStoredRows(tx: IDBTransaction, oldVersion: number): void {
    // The two row walks, in sequence (see `keyStoredRowsProvisionally`): the v11 repair of string
    // timestamps, then the v12 provisional keys. The first only on a store that had rows to
    // repair (v6..v10), the second on every store below v12.
    const keyProvisionally = () => {
      if (oldVersion < 12) keyStoredRowsProvisionally(tx);
    };
    if (oldVersion < 11 && oldVersion >= 6) normalizeStoredTimestamps(tx, keyProvisionally);
    else keyProvisionally();

    // v13 -> v14: the local read seed, per conversation, inside this exclusive transaction.
    // Only from v12 on: below it every stored row was just keyed provisionally (its `orderAt` is
    // its `timestamp`), so there is no dated row to seed from and every conversation reads 0
    // ("absent" reads as 0 too) - the walk would race the provisional one for nothing.
    if (oldVersion >= 12 && oldVersion < 14) seedLocalReadPointsInUpgrade(tx);

    if (oldVersion < 3 && oldVersion >= 2) {
      // Migrate v2→v3: set conversation.id = conversation.groupId for all existing rows,
      // and update messages.conversationId accordingly.
      const convStore = tx.objectStore('conversations');
      const msgStore = tx.objectStore('messages');

      const oldToNew = new Map<string, string>();

      const cursorReq = convStore.openCursor();
      cursorReq.onerror = () => {
        console.error('[IDB] Migration v2→v3: conversation cursor error', cursorReq.error);
        tx.abort();
      };
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const old = cursor.value as ConversationMeta & { groupId?: string };
          const newId = old.groupId ?? old.id;
          if (newId !== old.id) {
            oldToNew.set(old.id, newId);
            // Insert with new key; delete old
            const { groupId: _drop, ...rest } = old as any;
            convStore.add({ ...rest, id: newId });
            cursor.delete();
          } else {
            // Same key - just strip groupId field if present
            if ('groupId' in old) {
              const { groupId: _drop, ...rest } = old as any;
              cursor.update(rest);
            }
          }
          cursor.continue();
        } else {
          // After conversations are migrated, update messages.conversationId
          if (oldToNew.size > 0) {
            const msgCursorReq = msgStore.openCursor();
            msgCursorReq.onerror = () => {
              console.error('[IDB] Migration v2→v3: message cursor error', msgCursorReq.error);
              tx.abort();
            };
            msgCursorReq.onsuccess = () => {
              const c = msgCursorReq.result;
              if (c) {
                const row = c.value;
                const mapped = oldToNew.get(row.conversationId);
                if (mapped) {
                  c.update({ ...row, conversationId: mapped });
                }
                c.continue();
              }
            };
          }
        }
      };
    }
  }

  /**
   * A transaction on this store, from the connection's own `transaction()`: a connection the system
   * closed under the page is found at the throw, dropped and reopened ONCE, so the operation that
   * met the dead handle is carried out on the new one instead of refused. One transaction per
   * call: a method that spans several asks again for each, so a retry never re-runs work that
   * already committed. Throws if init() has not been called yet, or this store was closed or ended.
   */
  private async tx(
    stores: string | string[],
    mode: IDBTransactionMode,
    options?: IDBTransactionOptions
  ): Promise<IDBTransaction> {
    if (!this.usable) throw new Error('DB not initialized - call init() first');
    return this.connection.transaction(stores, mode, options);
  }

  /**
   * {@link tx}, then `run` on it inside a promise: `run` wires the transaction's and its requests'
   * handlers and settles through `resolve` / `reject`. The transaction is begun BEFORE the promise,
   * so `run` starts synchronously on a live one.
   */
  private async transact<T = unknown>(
    stores: string | string[],
    mode: IDBTransactionMode,
    run: (
      tx: IDBTransaction,
      resolve: (value: T) => void,
      reject: (reason?: unknown) => void
    ) => void
  ): Promise<T> {
    const tx = await this.tx(stores, mode);
    return new Promise<T>((resolve, reject) => run(tx, resolve, reject));
  }

  // -- Conversations -------------------------------------------------------

  /** Upsert a conversation metadata row (uses IndexedDB put, which overwrites existing keys). */
  async saveConversation(conv: ConversationMeta): Promise<void> {
    return this.transact(['conversations', STORE_META], 'readwrite', (tx, resolve, reject) => {
      const store = tx.objectStore('conversations');
      // A VALUE THE STORE CANNOT TAKE is refused synchronously by the `put`: typed here, at the
      // request, as the message writes type theirs - the same row is refused at every retry.
      const put = (record: ConversationMeta): void => {
        try {
          store.put(record);
        } catch (e) {
          const name = (e as { name?: unknown } | null)?.name;
          tx.abort();
          reject(
            typeof name === 'string' && isRowRefusal(name)
              ? new ConversationRefusedError(conv.id, name, e)
              : e
          );
        }
      };
      this.clearDeletedMarkInTransaction(tx, conv);
      if (typeof conv.localReadSeed === 'number') {
        put(conv);
      } else {
        // THE SEED STATE IS KEPT, NOT ERASED, by a caller that does not state it - the same rule as
        // SQLite's `CONVERSATION_LOCAL_READ_SEED_VALUE`: what the row holds (what the v14 migration
        // wrote; absent only on a row a backup import or an older build wrote, which covers nothing -
        // no load seeds a row), or 0 for a row new on this install.
        const read = store.get(conv.id);
        read.onsuccess = () => {
          const held = read.result as ConversationMeta | undefined;
          const { localReadSeed: _unstated, ...rest } = conv;
          put(
            held
              ? {
                  ...rest,
                  ...(typeof held.localReadSeed === 'number'
                    ? { localReadSeed: held.localReadSeed }
                    : {}),
                }
              : { ...rest, localReadSeed: 0 }
          );
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /** See {@link IStorage.clearStaleConversationName}: read, guard and put in ONE readwrite transaction. */
  async clearStaleConversationName(id: string, staleText: string): Promise<boolean> {
    return this.transact<boolean>('conversations', 'readwrite', (tx, resolve, reject) => {
      const store = tx.objectStore('conversations');
      const read = store.get(id);
      let cleared = false;
      read.onsuccess = () => {
        const held = read.result as ConversationMeta | undefined;
        if (!held || held.nameAt != null || (held.name ?? '').trim() !== staleText.trim()) {
          console.debug(
            `[IDB] clearStaleConversationName ${id.slice(0, 8)}...: guard refused (no row, dated, or another name)`
          );
          return;
        }
        store.put({ ...held, name: '' });
        cleared = true;
        console.debug(`[IDB] clearStaleConversationName ${id.slice(0, 8)}...: cleared`);
      };
      read.onerror = () => reject(read.error);
      tx.oncomplete = () => resolve(cleared);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  /**
   * One row as callers see it. Shared by the list read and the single-row read so the two cannot
   * drift - a field parsed in one and passed through raw in the other is the exact shape that made
   * `readWatermarks` correct until the first restart.
   *
   * Normalizes legacy rows (the `isReady` field, from before `lifecycle` was introduced), and
   * validates on the way OUT like every other store: a structured-clone round trip preserves
   * whatever was written, including a value an older build got wrong.
   */
  private rowToMeta(r: ConversationMeta & { isReady?: boolean }): ConversationMeta {
    const {
      nameAt,
      nameSync,
      nameFromStatement,
      nameRenameAt,
      nameRenamedBy,
      kind,
      serverLastMessageAt,
      hasRealMessage,
      admittedAt,
      neutralPlaceholder,
      imageRef,
      imageAt,
      ...rest
    } = r;
    const positive = (v: unknown): v is number =>
      typeof v === 'number' && Number.isFinite(v) && v > 0;
    return {
      ...rest,
      // A positive server time or nothing: "never stated" is absence, never a 0 or a NaN.
      ...(positive(nameAt) ? { nameAt } : {}),
      // The rank only beside a date, by the one rule every store applies (`nameRankFields`).
      ...nameRankFields({
        ...(positive(nameAt) ? { nameAt } : {}),
        nameFromStatement,
        nameRenameAt,
        nameRenamedBy,
      }),
      ...nameSyncField(parseNameSync(nameSync, r.id)),
      lifecycle: normalizeConversationLifecycle(r.lifecycle, r.isReady),
      readWatermarks: parseReadWatermarks(r.readWatermarks),
      serverReadWatermarks: parseReadWatermarks(r.serverReadWatermarks),
      historyFloor: parseHistoryFloor(r.historyFloor),
      awaitingAdmission: r.awaitingAdmission === true,
      localReadSeed: parseLocalReadSeed(r.localReadSeed),
      // "Mes notes", or nothing: validated on the way out like every other field.
      ...(kind === 'self' ? { kind } : {}),
      // A positive server time or nothing, like `nameAt`.
      ...(positive(serverLastMessageAt) ? { serverLastMessageAt } : {}),
      // A boolean or nothing: absence is "never stated" (a legacy row).
      ...(typeof hasRealMessage === 'boolean' ? { hasRealMessage } : {}),
      // A positive server time or nothing, like `nameAt`.
      ...(positive(admittedAt) ? { admittedAt } : {}),
      // Only an explicit `true` is the marker.
      ...(neutralPlaceholder === true ? { neutralPlaceholder: true as const } : {}),
      // The encrypted picture's key material and date, validated on the way out like the rest.
      ...groupImageFields(r.imageMediaId, parseImageRef(imageRef), imageAt),
    };
  }

  /**
   * Return all stored conversation metadata rows, most recently updated first.
   *
   * THE INTERFACE SAYS "ORDERED BY RECENCY" AND THIS IMPLEMENTATION SAID "UNORDERED - CALLERS
   * SHOULD SORT". Two implementations of one contract disagreed, and the disagreement was invisible
   * because each platform only ever runs one of them: `SqliteStorage` answers
   * `ORDER BY updated_at DESC`, so the Tauri clients always had it, while `getAll()` on an object
   * store returns rows in KEY order - the conversation id, which is a group id and therefore
   * arbitrary.
   *
   * It decides the order of the startup replay. Phase 2 of `restoreConversations` walks this list
   * one conversation at a time (serialised, because the WASM client is not concurrency-safe), so
   * the list IS the schedule: on the web the conversation somebody is about to open was as likely
   * to be walked last as first, while on a phone it was always walked first. That is the same
   * session behaving differently on two platforms for no reason anybody chose.
   *
   * Sorted here rather than at the caller so the contract is true of the STORE, which is where it
   * is written down and where the other implementation already honours it.
   */
  async getConversations(): Promise<ConversationMeta[]> {
    return this.transact('conversations', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('conversations').getAll();
      req.onsuccess = () => {
        const rows = (req.result as Array<ConversationMeta & { isReady?: boolean }>).map((r) =>
          this.rowToMeta(r)
        );
        rows.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
        resolve(rows);
      };
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * One conversation's metadata row, or `null` when there is none.
   *
   * Exists because every caller that wanted a single conversation was reading the whole store and
   * filtering it in JS - which inside a per-group loop makes the work grow with the square of the
   * number of conversations, for a question the key path answers directly.
   */
  async getConversation(id: string): Promise<ConversationMeta | null> {
    return this.transact('conversations', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('conversations').get(id);
      req.onsuccess = () => {
        const row = req.result as (ConversationMeta & { isReady?: boolean }) | undefined;
        resolve(row ? this.rowToMeta(row) : null);
      };
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * A row written for a conversation that is not `removed` ends its "deleted here" mark: the member
   * is in it again. The `removed` stub keeps it, as in the SQLite store.
   */
  private clearDeletedMarkInTransaction(tx: IDBTransaction, conv: ConversationMeta): void {
    if (conv.lifecycle === 'removed') return;
    tx.objectStore(STORE_META).delete(DELETED_CONVERSATION_PREFIX + conv.id);
  }

  /** See {@link IStorage.wasConversationDeleted}. */
  async wasConversationDeleted(id: string): Promise<boolean> {
    return this.transact<boolean>(STORE_META, 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore(STORE_META).get(DELETED_CONVERSATION_PREFIX + id);
      req.onsuccess = () => resolve(req.result !== undefined);
      req.onerror = () => reject(req.error);
    });
  }

  /** Delete the conversation row and cascade-delete all associated messages via the byConversation index. */
  async deleteConversation(id: string): Promise<void> {
    return this.transact(
      ['conversations', 'messages', PENDING_MUTATIONS, STORE_META],
      'readwrite',
      (tx, resolve, reject) => {
        tx.objectStore('conversations').delete(id);
        tx.objectStore(STORE_META).put({ key: DELETED_CONVERSATION_PREFIX + id, value: true });
        this.deleteMessagesInTransaction(tx, id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      }
    );
  }

  /** Delete all messages for a conversation; metadata row is kept. */
  async deleteMessagesForConversation(conversationId: string): Promise<void> {
    return this.transact(['messages', PENDING_MUTATIONS], 'readwrite', (tx, resolve, reject) => {
      this.deleteMessagesInTransaction(tx, conversationId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /** Remove one message row by its key; absent rows resolve without error, as IDB's delete does. */
  async deleteMessage(conversationId: string, id: string): Promise<void> {
    invalidateHistoryStateKey(conversationId);
    return this.transact('messages', 'readwrite', (tx, resolve, reject) => {
      tx.objectStore('messages').delete([conversationId, id]);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  private deleteMessagesInTransaction(tx: IDBTransaction, conversationId: string): void {
    invalidateHistoryStateKey(conversationId);
    const index = tx.objectStore('messages').index('byConversation');
    const cursorReq = index.openCursor(IDBKeyRange.only(conversationId));
    cursorReq.onerror = () => {
      // Log but allow the transaction's own onerror to propagate the failure.
      console.error('[IDB] deleteMessagesInTransaction cursor error', cursorReq.error);
    };
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    // The mutations awaiting those messages go with them: nothing is left for them to land on.
    tx.objectStore(PENDING_MUTATIONS).delete(conversationMutationsRange(conversationId));
  }

  // -- Messages ------------------------------------------------------------

  /** Encrypt and persist a single message; delegates to saveMessages. */
  async saveMessage(msg: StoredMessage, deviceKeyB64: string): Promise<void> {
    return this.saveMessages([msg], deviceKeyB64);
  }

  /** See {@link IStorage.saveMessagesIfAbsent}: `add`, which the key constraint refuses on a held key. */
  async saveMessagesIfAbsent(msgs: StoredMessage[], deviceKeyB64: string): Promise<Set<string>> {
    const written = new Set<string>();
    if (msgs.length === 0) return written;
    const conversationId = singleConversationOf(msgs);
    // Sealed BEFORE the transaction: it closes on the first await of anything but IndexedDB.
    const rows = await Promise.all(
      msgs.map(async (msg) => ({
        id: msg.id,
        conversationId: msg.conversationId,
        timestamp: msg.timestamp,
        orderAt: storedOrderAt(msg),
        rev: 0,
        ...(await encryptData(toMessagePayload(msg), deviceKeyB64)),
      }))
    );
    await this.transact<void>('messages', 'readwrite', (tx, resolve, reject) => {
      const store = tx.objectStore('messages');
      for (const row of rows) {
        let req: IDBRequest;
        try {
          req = store.add(row);
        } catch (e) {
          // THE ROW ITSELF IS REFUSED (a key or a value the store cannot take): classified HERE, at
          // the request, as a type (`RowRefusedError`) - and the whole write is aborted, so the rows
          // added before it do not land half a batch (rows before ratchet, second review of #3851).
          tx.abort();
          reject(new RowRefusedError(row.id, e));
          return;
        }
        req.onsuccess = () => written.add(row.id);
        req.onerror = (event) => {
          if (req.error?.name === 'ConstraintError') {
            // A held key is an answer, not a failure: keep the transaction alive and go on.
            event.preventDefault();
            event.stopPropagation();
          }
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject('saveMessagesIfAbsent error: ' + tx.error);
    });
    if (written.size > 0) invalidateHistoryStateKey(conversationId);
    return written;
  }

  /**
   * Encrypt and persist a batch of messages in a single IndexedDB transaction.
   * Each message's senderId, content, reactions, and flags are JSON-serialized and
   * encrypted with AES-256-GCM (deviceKeyB64 imported directly as a CryptoKey - no
   * PBKDF2 derivation or per-message salt needed).
   */
  async saveMessages(msgs: StoredMessage[], deviceKeyB64: string): Promise<void> {
    // Every write through this class passes here - `saveMessage` and `updateMessage` both delegate
    // to it - so this is where the reconciliation's cached state key is dropped.
    for (const msg of msgs) invalidateHistoryStateKey(msg.conversationId);
    const encryptedMessages = await Promise.all(
      msgs.map(async (msg) => {
        const encrypted = await encryptData(toMessagePayload(msg), deviceKeyB64);
        return {
          id: msg.id,
          conversationId: msg.conversationId,
          timestamp: msg.timestamp,
          orderAt: storedOrderAt(msg),
          ...encrypted,
        };
      })
    );

    return this.transact('messages', 'readwrite', (tx, resolve, reject) => {
      const store = tx.objectStore('messages');

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject('saveMessages error: ' + tx.error);
      // A put that throws inside a request callback aborts the transaction (`putMessageRecord`).
      tx.onabort = () => reject('saveMessages aborted: ' + (tx.error ?? 'a write was refused'));

      for (const row of encryptedMessages) putMessageRecord(store, row);
    });
  }

  /**
   * See {@link IStorage.updateMessage}: a compare-and-set on the row's revision
   * ({@link mergeMessages}), never a read, an await and a blind write.
   */
  async updateMessage(
    conversationId: string,
    id: string,
    patch: StoredMessagePatch,
    deviceKeyB64: string
  ): Promise<void> {
    await casMergeMessages(
      this.revisedRows(),
      conversationId,
      [id],
      (current) => mergeStoredMessage(current, patch),
      deviceKeyB64
    );
  }

  /** See {@link IStorage.mergeMessages}. */
  async mergeMessages(
    conversationId: string,
    ids: readonly string[],
    merge: StoredMessageMerge,
    deviceKeyB64: string
  ): Promise<Set<string>> {
    return casMergeMessages(this.revisedRows(), conversationId, ids, merge, deviceKeyB64);
  }

  /** See {@link IStorage.moveMessages} and `messageMove.ts`, the one implementation. */
  async moveMessages(
    fromConversationId: string,
    toConversationId: string,
    ids: readonly string[],
    deviceKeyB64: string
  ): Promise<MessageMove> {
    invalidateHistoryStateKey(fromConversationId);
    invalidateHistoryStateKey(toConversationId);
    return moveMessageRows(
      { ...this.revisedRows(), ...this.movableRows() },
      fromConversationId,
      toConversationId,
      ids,
      deviceKeyB64
    );
  }

  /**
   * The two steps a move adds to the compare-and-set, each ONE readwrite transaction.
   * `rekeyAbsent`: for each id, the source row read, the destination's key read, and - where no row
   * stands there - the row put under the destination's key (the ciphertext as it is: the payload
   * names no conversation) and the source's key removed. `deleteIfUnchanged`: the source's key
   * removed only while its revision and iv are still the ones read.
   */
  private movableRows() {
    const inOneTransaction = async (body: (store: IDBObjectStore) => void): Promise<void> => {
      return this.transact<void>('messages', 'readwrite', (tx, resolve, reject) => {
        body(tx.objectStore('messages'));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () =>
          reject(tx.error ?? new DOMException('IndexedDB transaction aborted', 'AbortError'));
      });
    };
    return {
      rekeyAbsent: async (from: string, to: string, ids: readonly string[]) => {
        const moved: string[] = [];
        const collided: string[] = [];
        await inOneTransaction((store) => {
          for (const id of new Set(ids)) {
            const source = store.get([from, id]);
            source.onsuccess = () => {
              const row = source.result;
              if (!row) return;
              const target = store.getKey([to, id]);
              target.onsuccess = () => {
                if (target.result !== undefined) {
                  collided.push(id);
                  return;
                }
                if (!guardedPut(store, { ...row, conversationId: to, rev: revisionOf(row) + 1 })) {
                  // The transaction is ABORTED: none of this call's writes land, `moved` included,
                  // and `rekeyAbsent` rejects - the move fails whole, every row where it was.
                  // `guardedPut` has already said so at error.
                  return;
                }
                store.delete([from, id]);
                moved.push(id);
              };
            };
          }
        });
        return { moved, collided };
      },
      deleteIfUnchanged: async (
        conversationId: string,
        rows: ReadonlyArray<{ id: string; rev: number; stamp: string }>
      ) => {
        const removed = new Set<string>();
        await inOneTransaction((store) => {
          for (const { id, rev, stamp } of rows) {
            const req = store.get([conversationId, id]);
            req.onsuccess = () => {
              const current = req.result;
              if (!current || revisionOf(current) !== rev || ivStamp(current.iv) !== stamp) return;
              store.delete([conversationId, id]);
              removed.add(id);
            };
          }
        });
        return removed;
      },
    };
  }

  /**
   * The two halves of the compare-and-set: rows read with their revision, and a write that applies
   * only where the revision is still the one read - a get, a compare and a put in ONE readwrite
   * transaction, every payload sealed before it opens.
   */
  private revisedRows() {
    return {
      read: (conversationId: string, ids: readonly string[], deviceKeyB64: string) =>
        this.readRows(conversationId, ids, deviceKeyB64),
      writeIfUnchanged: async (
        conversationId: string,
        writes: ReadonlyArray<RevisedWrite>,
        deviceKeyB64: string
      ): Promise<Set<string>> => {
        const sealed = await Promise.all(
          writes.map(async ({ msg, rev, stamp }) => ({
            rev,
            stamp,
            record: {
              id: msg.id,
              conversationId: msg.conversationId,
              timestamp: msg.timestamp,
              orderAt: storedOrderAt(msg),
              ...(await encryptData(toMessagePayload(msg), deviceKeyB64)),
            },
          }))
        );
        const written = new Set<string>();
        await this.transact<void>('messages', 'readwrite', (tx, resolve, reject) => {
          const store = tx.objectStore('messages');
          // The row whose own put was refused, if one was: what the abort below rejects with, so
          // the writer can tell a row the store will never take from a transaction that failed.
          let refused: RowRefusedError | null = null;
          for (const { rev, stamp, record } of sealed) {
            const req = store.get([conversationId, record.id]);
            req.onsuccess = () => {
              const current = req.result;
              if (!current || revisionOf(current) !== rev || ivStamp(current.iv) !== stamp) return;
              try {
                store.put({ ...record, rev: rev + 1 });
                written.add(record.id);
              } catch (e) {
                console.error(
                  `[IDB] the row ${String(record.id).slice(0, 8)} was refused - its transaction is aborted:`,
                  e
                );
                refused ??= new RowRefusedError(record.id, e);
                tx.abort();
              }
            };
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(refused ?? tx.error);
          tx.onabort = () =>
            reject(
              refused ?? tx.error ?? new DOMException('IndexedDB transaction aborted', 'AbortError')
            );
        });
        for (const { record } of sealed) {
          if (written.has(record.id)) invalidateHistoryStateKey(record.conversationId);
        }
        return written;
      },
    };
  }

  /**
   * The rows of `conversationId` under `ids` with their revision, opened: one `get` per key
   * `[conversationId, id]`, so a row another conversation holds under the same id is never read.
   */
  private async readRows(
    conversationId: string,
    ids: readonly string[],
    deviceKeyB64: string
  ): Promise<{ rows: Map<string, RevisedRow>; unreadable: Set<string> }> {
    const out = { rows: new Map<string, RevisedRow>(), unreadable: new Set<string>() };
    const unique = [...new Set(ids)];
    if (unique.length === 0) return out;
    const found: any[] = await this.transact('messages', 'readonly', (tx, resolve, reject) => {
      const store = tx.objectStore('messages');
      const rows: any[] = [];
      for (const id of unique) {
        const req = store.get([conversationId, id]);
        req.onsuccess = () => {
          if (req.result) rows.push(req.result);
        };
      }
      tx.oncomplete = () => resolve(rows);
      tx.onerror = () => reject(tx.error);
    });
    for (const existing of found) {
      try {
        const payload = (await decryptData(
          existing.cipherText,
          existing.iv,
          deviceKeyB64
        )) as Record<string, unknown>;
        out.rows.set(existing.id, {
          rev: revisionOf(existing),
          stamp: ivStamp(existing.iv),
          msg: fromMessagePayload(
            {
              id: existing.id,
              conversationId: existing.conversationId,
              timestamp: existing.timestamp,
            },
            payload
          ),
        });
      } catch {
        console.warn('Failed to decrypt message', existing.id);
        out.unreadable.add(existing.id);
      }
    }
    return out;
  }

  /** See {@link IStorage.getMessagesByIds}: one read transaction, one `get` per id, scoped. */
  async getMessagesByIds(
    conversationId: string,
    ids: readonly string[],
    deviceKeyB64: string
  ): Promise<StoredRowsById> {
    const read = await this.readRows(conversationId, ids, deviceKeyB64);
    return {
      rows: new Map([...read.rows].map(([id, row]) => [id, row.msg])),
      unreadable: read.unreadable,
    };
  }

  /** See {@link IStorage.getMessageStanding}: one `get`, one open, nothing said. */
  async getMessageStanding(
    conversationId: string,
    id: string,
    deviceKeyB64: string
  ): Promise<MessageRowStanding> {
    const row: any = await this.transact('messages', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('messages').get([conversationId, id]);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (!row) return { kind: 'absent' };
    try {
      await decryptData(row.cipherText, row.iv, deviceKeyB64);
    } catch (e) {
      if (e instanceof PayloadUnreadableError) return { kind: 'unreadable' };
      throw e;
    }
    return { kind: 'readable' };
  }

  /** See {@link IStorage.findMessageConversations}: one read of the id index, nothing opened. */
  async findMessageConversations(id: string): Promise<string[]> {
    // The primary keys only, `[conversationId, id]`: no row, no ciphertext, is read.
    const keys: IDBValidKey[] = await this.transact(
      'messages',
      'readonly',
      (tx, resolve, reject) => {
        const req = tx
          .objectStore('messages')
          .index(MESSAGES_BY_ID)
          .getAllKeys(IDBKeyRange.only(id));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }
    );
    return keys.map((k) => String((k as [string, string])[0]));
  }

  /** Decrypt and return one message by its key; `null` when the row is absent or undecryptable. */
  async getMessage(
    conversationId: string,
    id: string,
    deviceKeyB64: string
  ): Promise<StoredMessage | null> {
    const existing: any = await this.transact('messages', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('messages').get([conversationId, id]);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (!existing) return null;
    try {
      const payload = (await decryptData(existing.cipherText, existing.iv, deviceKeyB64)) as Record<
        string,
        unknown
      >;
      return fromMessagePayload(
        { id: existing.id, conversationId: existing.conversationId, timestamp: existing.timestamp },
        payload
      );
    } catch {
      console.warn('Failed to decrypt message', id);
      return null;
    }
  }

  /** Decrypt and return all messages for `conversationId`, sorted oldest-first. Rows that fail decryption (wrong key or corruption) are silently skipped. */
  async getMessages(conversationId: string, deviceKeyB64: string): Promise<StoredMessage[]> {
    const rows: any[] = await this.transact('messages', 'readonly', (tx, resolve, reject) => {
      const req = tx
        .objectStore('messages')
        .index('byConversation')
        .getAll(IDBKeyRange.only(conversationId));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    const results: StoredMessage[] = [];
    for (const row of rows) {
      try {
        const payload = (await decryptData(row.cipherText, row.iv, deviceKeyB64)) as Record<
          string,
          unknown
        >;
        results.push(
          fromMessagePayload(
            { id: row.id, conversationId: row.conversationId, timestamp: row.timestamp },
            payload
          )
        );
      } catch {
        console.warn('Failed to decrypt message', row.id);
      }
    }
    return results.sort(compareStoredOrder);
  }

  /** See {@link IStorage.getMessagesSince}: read on `byConversationTime`, the window only. */
  async getMessagesSince(
    conversationId: string,
    since: number,
    deviceKeyB64: string,
    until?: number
  ): Promise<StoredMessage[]> {
    const rows: any[] = await this.transact('messages', 'readonly', (tx, resolve, reject) => {
      const index = tx.objectStore('messages').index(MESSAGES_BY_CONVERSATION_TIME);
      const found: any[] = [];
      // The numeric window, then every timestamp the index holds that is NOT a number (a string a
      // phone backup wrote, sorted after every number) - dated below by `storedTimeInWindow`, the
      // rule SQLite applies to the same rows. Before this, IndexedDB dropped them and SQLite kept them.
      const numeric = index.getAll(
        IDBKeyRange.bound([conversationId, since], [conversationId, until ?? Infinity])
      );
      numeric.onsuccess = () => found.push(...numeric.result);
      const other = index.getAll(
        IDBKeyRange.bound(
          [conversationId, NON_NUMERIC_KEY_FLOOR],
          [conversationId, []],
          false,
          true
        )
      );
      other.onsuccess = () => found.push(...other.result);
      tx.oncomplete = () => resolve(found);
      tx.onerror = () => reject(tx.error);
    });
    const results: StoredMessage[] = [];
    for (const raw of rows) {
      const at = storedTimeInWindow(raw.timestamp, since, until);
      if (at === null) continue;
      const row = { ...raw, timestamp: at };
      try {
        const payload = (await decryptData(row.cipherText, row.iv, deviceKeyB64)) as Record<
          string,
          unknown
        >;
        results.push(
          fromMessagePayload(
            { id: row.id, conversationId: row.conversationId, timestamp: row.timestamp },
            payload
          )
        );
      } catch {
        console.warn('Failed to decrypt message', row.id);
      }
    }
    return results.sort(compareStoredOrder);
  }

  // -- Mutations whose message is not here yet -----------------------------

  /**
   * See {@link IStorage.putPendingMutation}: ONE transaction - compare, write, then the two bounds,
   * every request chained on the previous one's answer and nothing else awaited inside it. The row
   * is tagged and sealed before the transaction opens (it closes on the first non-IDB await).
   */
  async putPendingMutation(
    entry: PendingMutation,
    limits: PendingMutationLimits,
    deviceKeyB64: string
  ): Promise<PendingMutationWrite> {
    const { key, sealed } = await splitPendingMutation(entry, deviceKeyB64);
    const row = { ...key, ...(await encryptData(sealed, deviceKeyB64)) };
    const primaryKey = pendingMutationPrimaryKey(key);
    return this.transact(PENDING_MUTATIONS, 'readwrite', (tx, resolve, reject) => {
      const store = tx.objectStore(PENDING_MUTATIONS);
      const bySender = store.index(PENDING_BY_SENDER_TIER_AT);
      const out: PendingMutationWrite = { written: false, kept: false, evicted: 0 };
      const isOurs = (pk: unknown) => samePendingKey(pk, primaryKey);

      /** Deletes the first `n` entries of `range` on `bySender` - lowest tier, oldest first. */
      const evictLowest = (range: IDBKeyRange, n: number, then: () => void) => {
        let left = n;
        if (left <= 0) return then();
        const cursorReq = bySender.openCursor(range);
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor || left <= 0) return then();
          if (isOurs(cursor.primaryKey)) out.kept = false;
          cursor.delete();
          out.evicted++;
          left--;
          cursor.continue();
        };
      };

      /** The conversation bound: while over it, the sender holding the most loses its lowest entry. */
      const boundConversation = () => {
        const keysReq = store.getAllKeys(conversationMutationsRange(entry.conversationId));
        keysReq.onsuccess = () => {
          const keys = keysReq.result as unknown as Array<[string, string, string]>;
          let excess = keys.length - limits.perConversation;
          const held = new Map<string, number>();
          for (const k of keys) held.set(k[2], (held.get(k[2]) ?? 0) + 1);
          const next = () => {
            if (excess <= 0) return;
            const largest = largestHolder(held);
            held.set(largest, (held.get(largest) ?? 1) - 1);
            excess--;
            evictLowest(senderMutationsRange(entry.conversationId, largest), 1, next);
          };
          next();
        };
      };

      const heldReq = store.get(primaryKey);
      heldReq.onsuccess = () => {
        // The larger rank wins, the first on a tie - decided here, inside the write's transaction.
        if (heldReq.result && Number(heldReq.result.rank) >= key.rank) return;
        if (!guardedPut(store, row)) return;
        out.written = true;
        out.kept = true;
        const senderRange = senderMutationsRange(entry.conversationId, key.senderTag);
        const counted = bySender.count(senderRange);
        counted.onsuccess = () =>
          evictLowest(senderRange, counted.result - limits.perSender, boundConversation);
      };
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () =>
        reject(tx.error ?? new DOMException('IndexedDB transaction aborted', 'AbortError'));
    });
  }

  /**
   * See {@link IStorage.getPendingMutations}: one key range per message, then the entries that did
   * not open removed in a second transaction - each only while it still holds the bytes read.
   */
  async getPendingMutations(
    conversationId: string,
    messageIds: readonly string[],
    deviceKeyB64: string
  ): Promise<PendingMutationRead> {
    const out: PendingMutationRead = { entries: [], removedUnreadable: 0 };
    const unique = [...new Set(messageIds)];
    if (unique.length === 0) return out;
    const tags = await Promise.all(
      unique.map((id) => pendingMessageTag(deviceKeyB64, conversationId, id))
    );
    const rows: any[] = await this.transact(
      PENDING_MUTATIONS,
      'readonly',
      (tx, resolve, reject) => {
        const store = tx.objectStore(PENDING_MUTATIONS);
        const found: any[] = [];
        for (const tag of tags) {
          const req = store.getAll(messageMutationsRange(conversationId, tag));
          req.onsuccess = () => found.push(...req.result);
        }
        tx.oncomplete = () => resolve(found);
        tx.onerror = () => reject(tx.error);
      }
    );
    return this.openPendingRows(rows, deviceKeyB64, out, true);
  }

  /** See {@link IStorage.getPendingMutationsOf}: the conversation's whole key range, then opened. */
  async getPendingMutationsOf(
    conversationId: string,
    deviceKeyB64: string
  ): Promise<PendingMutationRead> {
    const rows: any[] = await this.transact(
      PENDING_MUTATIONS,
      'readonly',
      (tx, resolve, reject) => {
        const req = tx
          .objectStore(PENDING_MUTATIONS)
          .getAll(conversationMutationsRange(conversationId));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }
    );
    // Found by conversation, not by this key's tags: a row that does not open may be under another
    // key (a reseal in flight), so it is left as it is.
    return this.openPendingRows(rows, deviceKeyB64, { entries: [], removedUnreadable: 0 }, false);
  }

  /**
   * Opens the pending-mutation `rows` read, into `out`. With `removeDead` (rows found under this
   * key's tags, so written under it) the ones that no longer open are removed in a second
   * transaction - each only while it still holds the bytes read.
   */
  private async openPendingRows(
    rows: any[],
    deviceKeyB64: string,
    out: PendingMutationRead,
    removeDead: boolean
  ): Promise<PendingMutationRead> {
    const dead: any[] = [];
    for (const row of rows) {
      let sealed: Record<string, unknown>;
      try {
        sealed = (await decryptData(row.cipherText, row.iv, deviceKeyB64)) as Record<
          string,
          unknown
        >;
      } catch (e) {
        if (!(e instanceof PayloadUnreadableError)) throw e;
        if (removeDead) dead.push(row);
        continue;
      }
      const joined = joinPendingMutation(row, sealed);
      if (joined) out.entries.push(joined);
      else console.error('[IDB] a pending mutation row this code never writes - not applied');
    }
    if (dead.length > 0) {
      await this.transact<void>(PENDING_MUTATIONS, 'readwrite', (tx, resolve, reject) => {
        const store = tx.objectStore(PENDING_MUTATIONS);
        for (const row of dead) {
          const pk = pendingMutationPrimaryKey(row);
          const req = store.get(pk);
          req.onsuccess = () => {
            if (req.result && sameBytes(req.result.cipherText, row.cipherText)) {
              store.delete(pk);
              out.removedUnreadable++;
            }
          };
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
    return out;
  }

  /** See {@link IStorage.deletePendingMutations}: each removed only at the rank it was read at. */
  async deletePendingMutations(
    entries: readonly PendingMutation[],
    deviceKeyB64: string
  ): Promise<void> {
    if (entries.length === 0) return;
    const keys = await Promise.all(
      entries.map(async (entry) => ({
        rank: entry.rank,
        pk: pendingMutationPrimaryKey({
          conversationId: entry.conversationId,
          kind: entry.kind,
          ...(await pendingMutationTags(entry, deviceKeyB64)),
        }),
      }))
    );
    return this.transact(PENDING_MUTATIONS, 'readwrite', (tx, resolve, reject) => {
      const store = tx.objectStore(PENDING_MUTATIONS);
      for (const { rank, pk } of keys) {
        const held = store.get(pk);
        held.onsuccess = () => {
          if (held.result && Number(held.result.rank) === rank) store.delete(pk);
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /**
   * See {@link IStorage.resealPendingMutations}: every entry read, opened and re-tagged OUTSIDE the
   * transaction, then each moved in ONE readwrite transaction - the old key removed only while it
   * still holds the bytes read, the new one written unless an entry already there ranks as high.
   */
  async resealPendingMutations(
    oldDeviceKeyB64: string,
    newDeviceKeyB64: string
  ): Promise<PendingMutationReseal> {
    const report: PendingMutationReseal = { resealed: 0, alreadyNew: 0, unreadable: 0 };
    if (oldDeviceKeyB64 === newDeviceKeyB64) return report;
    const rows: any[] = await this.transact(
      PENDING_MUTATIONS,
      'readonly',
      (tx, resolve, reject) => {
        const req = tx.objectStore(PENDING_MUTATIONS).getAll();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }
    );
    const moves: Array<{ old: any; next: any }> = [];
    for (const row of rows) {
      const entry = await openPendingRow(row, oldDeviceKeyB64);
      if (entry) {
        const { key, sealed } = await splitPendingMutation(entry, newDeviceKeyB64);
        moves.push({ old: row, next: { ...key, ...(await encryptData(sealed, newDeviceKeyB64)) } });
      } else if (await openPendingRow(row, newDeviceKeyB64)) {
        report.alreadyNew++;
      } else {
        report.unreadable++;
      }
    }
    if (moves.length === 0) return report;
    await this.transact<void>(PENDING_MUTATIONS, 'readwrite', (tx, resolve, reject) => {
      const store = tx.objectStore(PENDING_MUTATIONS);
      for (const { old, next } of moves) {
        const oldKey = pendingMutationPrimaryKey(old);
        const oldReq = store.get(oldKey);
        oldReq.onsuccess = () => {
          if (!oldReq.result || !sameBytes(oldReq.result.cipherText, old.cipherText)) return;
          store.delete(oldKey);
          report.resealed++;
          const nextReq = store.get(pendingMutationPrimaryKey(next));
          nextReq.onsuccess = () => {
            if (nextReq.result && Number(nextReq.result.rank) >= next.rank) return;
            guardedPut(store, next);
          };
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () =>
        reject(tx.error ?? new DOMException('IndexedDB transaction aborted', 'AbortError'));
    });
    return report;
  }

  /** See {@link IStorage.messageStoreIncarnation}. */
  async messageStoreIncarnation(): Promise<string | null> {
    return this.transact(STORE_META, 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore(STORE_META).get(MESSAGES_INCARNATION_KEY);
      req.onsuccess = () => resolve((req.result as { value?: string } | undefined)?.value ?? null);
      req.onerror = () => reject(req.error);
    });
  }

  /** Rows held for `conversationId`, counted on the index - nothing is read or decrypted. */
  async countMessages(conversationId: string): Promise<number> {
    return this.transact('messages', 'readonly', (tx, resolve, reject) => {
      const req = tx
        .objectStore('messages')
        .index('byConversation')
        .count(IDBKeyRange.only(conversationId));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  /** See {@link IStorage.getMessageConversationIds}: walks the conversation index, one key each. */
  async getMessageConversationIds(prefix: string): Promise<string[]> {
    return this.transact('messages', 'readonly', (tx, resolve, reject) => {
      const ids: string[] = [];
      const req = tx
        .objectStore('messages')
        .index('byConversation')
        .openKeyCursor(IDBKeyRange.bound(prefix, `${prefix}\uffff`), 'nextunique');
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve(ids);
        ids.push(String(cursor.key));
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Decrypt and return a paginated slice of messages for `conversationId`: the most recent `limit`
   * rows on the ORDER key with ties broken by id (strictly below `before` on that pair, for "load
   * older"), oldest first ({@link compareStoredOrder}), each with its {@link PageKey}.
   *
   * READS `limit` ROWS, NOT THE CONVERSATION. A reverse cursor on `[conversationId, orderAt, id]`
   * walks newest-first and stops at `limit`; the read it replaces `getAll`ed every row of the
   * conversation through `byConversation` and sorted them in JS to keep fifty - 28-31 ms for 5 000
   * rows on every page, measured in the 2026-10-12 performance audit, and more on every load-older.
   *
   * NEVER WAITS FOR A DERIVATION ON A FIRST PAGE: the same contract as `SqliteStorage` - rows keyed
   * provisionally are paged with that key and derived behind the read ({@link orderKeysDerived}); a
   * `before` read while the conversation was provisional waits for the derivation, then also returns
   * every row at or above `before`.
   */
  async getMessagesPage(
    conversationId: string,
    deviceKeyB64: string,
    limit: number,
    before?: PageKey
  ): Promise<StoredMessage[]> {
    const derive = () => this.deriveOrderKeys(conversationId, deviceKeyB64);
    // A conversation whose run deferred a row this session reads as keyed (`OrderKeyDerivations`).
    const provisionalNow = async () =>
      !this.orderKeyDerivations.gaveUp(conversationId) &&
      (await this.hasProvisionalOrderKeys(conversationId));
    let provisional = await provisionalNow();
    if (provisional && before?.provisional) {
      try {
        await this.orderKeyDerivations.run(conversationId, derive);
      } catch (e) {
        console.error(
          `[IDB] load-older of ${conversationId.slice(0, 8)} read over provisional keys - the derivation failed: ${String(e)}`
        );
      }
      provisional = await provisionalNow();
    } else if (provisional) {
      this.orderKeyDerivations.startInBackground(conversationId, derive);
    }

    let page: any[] = await this.readOrderRange(
      before === undefined
        ? conversationOrderRange(conversationId)
        : conversationOrderBelow(conversationId, before),
      limit
    );
    if (before?.provisional) {
      const above = await this.readOrderRange(
        conversationOrderFrom(conversationId, before),
        Infinity
      );
      console.info(
        `[IDB] load-older of ${conversationId.slice(0, 8)} below a provisional boundary - ${above.length} row(s) above it re-read`
      );
      page = [...above, ...page];
    }

    const results: StoredMessage[] = [];
    let readPending = false;
    for (const row of page) {
      try {
        const payload = (await decryptData(row.cipherText, row.iv, deviceKeyB64)) as Record<
          string,
          unknown
        >;
        const msg = fromMessagePayload(
          { id: row.id, conversationId: row.conversationId, timestamp: row.timestamp },
          payload
        );
        msg.pageKey = { orderAt: row.orderAt, id: row.id, provisional };
        results.push(msg);
        if (row.orderPending === ORDER_PENDING) readPending = true;
      } catch {
        console.warn('Failed to decrypt message', row.id);
      }
    }
    // A deferred row that decrypts now re-arms the conversation (`OrderKeyDerivations.readableAgain`).
    if (readPending) this.orderKeyDerivations.readableAgain(conversationId, results, derive);
    return results.sort(compareStoredOrder);
  }

  /** Up to `limit` rows of `range` in {@link MESSAGES_BY_CONVERSATION_ORDER}, newest first. */
  private async readOrderRange(range: IDBKeyRange, limit: number): Promise<any[]> {
    if (limit <= 0) return [];
    return this.transact('messages', 'readonly', (tx, resolve, reject) => {
      const rows: any[] = [];
      const req = tx
        .objectStore('messages')
        .index(MESSAGES_BY_CONVERSATION_ORDER)
        .openCursor(range, 'prev');
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve(rows);
        rows.push(cursor.value);
        if (rows.length >= limit) return resolve(rows);
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }

  /** Whether `conversationId` still holds a row keyed provisionally - one key read off the index. */
  private async hasProvisionalOrderKeys(conversationId: string): Promise<boolean> {
    return this.transact('messages', 'readonly', (tx, resolve, reject) => {
      const req = tx
        .objectStore('messages')
        .index(MESSAGES_BY_CONVERSATION_PENDING)
        .getKey(conversationPendingRange(conversationId));
      req.onsuccess = () => resolve(req.result !== undefined);
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * The derivation of `conversationId`'s provisional keys: the run in flight, or a new one. Page
   * reads start it on their own; exposed so a caller (and the tests) can wait for the keys to settle.
   */
  orderKeysDerived(conversationId: string, deviceKeyB64: string): Promise<OrderKeyDerivation> {
    return this.orderKeyDerivations.run(conversationId, () =>
      this.deriveOrderKeys(conversationId, deviceKeyB64)
    );
  }

  /**
   * One run of `$lib/db/orderKeyDerivation` over this store: the pending rows read off
   * {@link MESSAGES_BY_CONVERSATION_PENDING} by id, a chunk per read-only transaction; each chunk
   * written in its own transaction that re-reads every row and keys it only while it is STILL
   * pending, spreading the CURRENT value - a row the app rewrote meanwhile already carries the key
   * its save computed, and is never overwritten with the older ciphertext this run decrypted.
   */
  private deriveOrderKeys(
    conversationId: string,
    deviceKeyB64: string
  ): Promise<OrderKeyDerivation> {
    // The handle is asked for PER CHUNK: a derivation spans many transactions, and a connection the
    // system closed between two of them is reopened rather than reused.
    return deriveOrderKeysInChunks(conversationId, deviceKeyB64, {
      readChunk: async (after, limit) => {
        return this.transact('messages', 'readonly', (tx, resolve, reject) => {
          const rows: any[] = [];
          const req = tx
            .objectStore('messages')
            .index(MESSAGES_BY_CONVERSATION_PENDING)
            .openCursor(conversationPendingRange(conversationId, after));
          const done = () =>
            resolve(
              rows.map((row) => ({
                id: row.id,
                timestamp: readStoredTimestampMs(row.timestamp) ?? 0,
                iv: row.iv,
                cipherText: row.cipherText,
              }))
            );
          req.onsuccess = () => {
            const cursor = req.result;
            if (!cursor) return done();
            rows.push(cursor.value);
            if (rows.length >= limit) return done();
            cursor.continue();
          };
          req.onerror = () => reject(req.error);
        });
      },
      writeChunk: async (keyed) => {
        invalidateHistoryStateKey(conversationId);
        return this.transact<void>('messages', 'readwrite', (tx, resolve, reject) => {
          const store = tx.objectStore('messages');
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          for (const { id, orderAt } of keyed) {
            const req = store.get([conversationId, id]);
            req.onsuccess = () => {
              const current = req.result;
              if (current?.orderPending !== ORDER_PENDING) return;
              const next = { ...current, orderAt };
              delete next.orderPending;
              store.put(next);
            };
          }
        });
      },
    });
  }

  // -- Backup helpers ------------------------------------------------------

  /** Return all raw encrypted message rows for backup export (no decryption performed). */
  async getAllEncryptedRows(): Promise<EncryptedMessageRow[]> {
    return this.transact('messages', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('messages').getAll();
      req.onsuccess = () => resolve(req.result as EncryptedMessageRow[]);
      req.onerror = () => reject(req.error);
    });
  }

  /** Non-destructive insert: write the conversation only if no row with this id already exists. */
  async mergeConversation(conv: ConversationMeta): Promise<void> {
    return this.transact(['conversations', STORE_META], 'readwrite', (tx, resolve, reject) => {
      // `add` throws ConstraintError when the key already exists; `put` would overwrite.
      const req = tx.objectStore('conversations').add(conv);
      req.onsuccess = () => {
        this.clearDeletedMarkInTransaction(tx, conv);
        resolve();
      };
      req.onerror = (e) => {
        const err = (e.target as IDBRequest).error;
        if (err?.name === 'ConstraintError') {
          e.preventDefault(); // prevent transaction abort
          resolve(); // row already exists - keep local version
        } else {
          reject(err);
        }
      };
    });
  }

  /** Non-destructive insert: write the encrypted row only if no row stands under its key. */
  async importEncryptedRow(row: EncryptedMessageRow): Promise<void> {
    invalidateHistoryStateKey(row.conversationId);
    this.orderKeyDerivations.rearm(row.conversationId);
    // A backup is INPUT, and one taken on a phone before 2026-10-17 carries the timestamp as the
    // SQLite plugin returned it - a string on Android. Stored as a string it would sort after every
    // number in the page index and no page would place it (see `conversationOrderRange`).
    const timestamp = readStoredTimestampMs(row.timestamp);
    if (timestamp === undefined) {
      console.error(
        `[IDB] importEncryptedRow: row ${row.id} of ${row.conversationId.slice(0, 8)} has no readable timestamp (${typeof row.timestamp}) - not imported, no page could place it`
      );
      return;
    }
    return this.transact('messages', 'readwrite', (tx, resolve, reject) => {
      // `add` skips on duplicate; `put` would overwrite newer local messages.
      // The row is ciphertext, so its order key is PROVISIONAL - its `timestamp`, flagged - and the
      // next page read of its conversation derives the real one (`$lib/db/orderKeyDerivation`).
      const req = tx
        .objectStore('messages')
        .add({ ...row, timestamp, orderAt: timestamp, orderPending: ORDER_PENDING });
      req.onsuccess = () => resolve();
      req.onerror = (e) => {
        const err = (e.target as IDBRequest).error;
        if (err?.name === 'ConstraintError') {
          e.preventDefault();
          resolve(); // already exists - non-destructive skip
        } else {
          reject(err);
        }
      };
    });
  }

  // -- Garbage Collection --------------------------------------------------

  /** Scan all messages and delete any whose timestamp is older than `maxAgeMs` milliseconds (this device's window, `deviceWindowMs()`, unless a caller names another); returns the number of deleted rows. */
  async deleteOldMessages(maxAgeMs: number = deviceWindowMs()): Promise<number> {
    appendLog(`[GC] deleteOldMessages maxAgeMs=${maxAgeMs}`);
    // Age-based, so it cannot name the conversations it touched: everything goes.
    invalidateAllHistoryStateKeys();
    const cutoff = Date.now() - maxAgeMs;
    return this.transact(['messages', PENDING_MUTATIONS], 'readwrite', (tx, resolve, reject) => {
      const store = tx.objectStore('messages');
      // The mutations whose frame predates the cutoff wait for a message older still, which this
      // collection would take the moment it arrived: they go with it (see IStorage).
      const pending = tx.objectStore(PENDING_MUTATIONS).openCursor();
      pending.onsuccess = () => {
        const cursor = pending.result;
        if (!cursor) return;
        if (Number(cursor.value.at) < cutoff) cursor.delete();
        cursor.continue();
      };
      const req = store.openCursor();
      let deleted = 0;
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          if (cursor.value.timestamp < cutoff) {
            cursor.delete();
            deleted++;
          }
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve(deleted);
      tx.onerror = () => reject(tx.error);
      // A cursor delete that throws aborts the transaction WITHOUT an error event (the trap
      // `guardedPut` documents): without this the promise never settled.
      tx.onabort = () =>
        reject(tx.error ?? new DOMException('IndexedDB transaction aborted', 'AbortError'));
    });
  }

  // -- Outbox --------------------------------------------------------------

  /** Decrypt a batch of outbox rows, skipping any that fail, sorted by `sentAt` (compose order). */
  private async decodeOutboxRows(rows: any[], deviceKeyB64: string): Promise<OutboxEntry[]> {
    const out: OutboxEntry[] = [];
    for (const row of rows) {
      try {
        const payload = await decryptData(row.cipherText, row.iv, deviceKeyB64);
        out.push(decodeOutboxEntry(row, payload));
      } catch {
        console.warn('Failed to decrypt outbox entry', row.id);
      }
    }
    return out.sort((a, b) => a.sentAt - b.sentAt || a.id.localeCompare(b.id));
  }

  /**
   * The message and the entry that will send it, written together or not at all.
   *
   * BOTH PAYLOADS ARE ENCRYPTED BEFORE THE TRANSACTION OPENS. An IndexedDB transaction commits when
   * it runs out of work, so an `await` inside one ends it - the second put would then land in a
   * transaction of its own and the atomicity this method exists for would be gone while every test
   * still passed.
   */
  async saveMessageWithOutboxEntry(
    msg: StoredMessage,
    entry: OutboxEntry,
    deviceKeyB64: string
  ): Promise<void> {
    invalidateHistoryStateKey(msg.conversationId);
    // An attachment's bytes are committed to the blob store BEFORE this transaction opens (see
    // `writeOutboxWithBlob`): the pair below stays atomic, and a blob without its row is swept.
    await writeOutboxWithBlob(this.blobs, entry, async (blobKeyB64) => {
      const [encryptedMessage, encryptedEntry] = await Promise.all([
        encryptData(toMessagePayload(msg), deviceKeyB64),
        encryptData(encodeOutboxSensitive(entry, blobKeyB64), deviceKeyB64),
      ]);
      const tx = await this.tx(['messages', 'outbox'], 'readwrite');
      const done = idbCommitted(tx);
      putMessageRecord(tx.objectStore('messages'), {
        id: msg.id,
        conversationId: msg.conversationId,
        timestamp: msg.timestamp,
        orderAt: storedOrderAt(msg),
        ...encryptedMessage,
      });
      tx.objectStore('outbox').put({ ...outboxClearColumns(entry), ...encryptedEntry });
      await done;
    });
  }

  /**
   * See {@link IStorage.saveReelTake}: the take, its sends and their messages in ONE two-store
   * transaction, every payload sealed before it opens (a transaction closes on a non-IDB await).
   */
  async saveReelTake(
    take: OutboxEntry,
    sends: Array<{ entry: OutboxEntry; message: StoredMessage }>,
    deviceKeyB64: string
  ): Promise<void> {
    for (const s of sends) invalidateHistoryStateKey(s.message.conversationId);
    await writeOutboxWithBlob(this.blobs, take, async (blobKeyB64) => {
      const [sealedTake, ...sealedSends] = await Promise.all([
        encryptData(encodeOutboxSensitive(take, blobKeyB64), deviceKeyB64),
        ...sends.map((s) => encryptData(encodeOutboxSensitive(s.entry), deviceKeyB64)),
      ]);
      const sealedMessages = await Promise.all(
        sends.map((s) => encryptData(toMessagePayload(s.message), deviceKeyB64))
      );
      const tx = await this.tx(['messages', 'outbox'], 'readwrite');
      const done = idbCommitted(tx);
      const outbox = tx.objectStore('outbox');
      outbox.put({ ...outboxClearColumns(take), ...sealedTake });
      sends.forEach((s, i) => {
        outbox.put({ ...outboxClearColumns(s.entry), ...sealedSends[i] });
        putMessageRecord(tx.objectStore('messages'), {
          id: s.message.id,
          conversationId: s.message.conversationId,
          timestamp: s.message.timestamp,
          orderAt: storedOrderAt(s.message),
          ...sealedMessages[i],
        });
      });
      await done;
    });
  }

  /** Encrypt the sensitive payload and upsert a queued outbound message. */
  async saveOutboxEntry(entry: OutboxEntry, deviceKeyB64: string): Promise<void> {
    // Blob FIRST, row SECOND: see `writeOutboxWithBlob`.
    await writeOutboxWithBlob(this.blobs, entry, async (blobKeyB64) => {
      const encrypted = await encryptData(encodeOutboxSensitive(entry, blobKeyB64), deviceKeyB64);
      const row = { ...outboxClearColumns(entry), ...encrypted };
      const tx = await this.tx('outbox', 'readwrite');
      const done = idbCommitted(tx);
      tx.objectStore('outbox').put(row);
      await done;
    });
  }

  /** The queue with `media` rows left undecrypted (clear columns only) - see {@link IStorage.getOutboxQueue}. */
  async getOutboxQueue(deviceKeyB64: string): Promise<OutboxEntry[]> {
    const rows: any[] = await this.transact('outbox', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('outbox').getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    // A SENT-TAKE RECORD IS NOT QUEUED WORK (RC-13): left out before anything is decrypted.
    const queued = rows.filter((r) => r.conversationId !== REEL_TAKE_RECORDS);
    const media = queued.filter((r) => r.kind === 'media').map((r) => decodeOutboxEntry(r));
    const others = await this.decodeOutboxRows(
      queued.filter((r) => r.kind !== 'media'),
      deviceKeyB64
    );
    return [...media, ...others].sort((a, b) => a.sentAt - b.sentAt || a.id.localeCompare(b.id));
  }

  /** See {@link IStorage.getReelTakeRecords}: the records the queue read leaves out. */
  async getReelTakeRecords(deviceKeyB64: string): Promise<OutboxEntry[]> {
    const rows: any[] = await this.transact('outbox', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('outbox').getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const records = await this.decodeOutboxRows(
      rows.filter((r) => r.conversationId === REEL_TAKE_RECORDS),
      deviceKeyB64
    );
    return records.sort((a, b) => a.sentAt - b.sentAt || a.id.localeCompare(b.id));
  }

  /** One entry with its full payload - see {@link IStorage.getOutboxEntry}. */
  async getOutboxEntry(
    id: string,
    deviceKeyB64: string,
    opts?: { withFile?: boolean }
  ): Promise<OutboxEntry | null> {
    const row: any = await this.transact('outbox', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('outbox').get(id);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (!row) return null;
    let entry: OutboxEntry;
    try {
      entry = decodeOutboxEntry(row, await decryptData(row.cipherText, row.iv, deviceKeyB64));
    } catch (e) {
      throw new OutboxPayloadUnreadableError(id, e);
    }
    if (opts?.withFile === false) return entry;
    return attachOutboxBlob(this.blobs, entry, () =>
      this.transact<boolean>('outbox', 'readonly', (tx, resolve, reject) => {
        const req = tx.objectStore('outbox').getKey(id);
        req.onsuccess = () => resolve(req.result !== undefined);
        req.onerror = () => reject(req.error);
      })
    );
  }

  /** Decrypt and return queued entries targeting `conversationId`, sorted by `sentAt`. */
  async getOutboxEntriesForConversation(
    conversationId: string,
    deviceKeyB64: string
  ): Promise<OutboxEntry[]> {
    const rows: any[] = await this.transact('outbox', 'readonly', (tx, resolve, reject) => {
      const req = tx
        .objectStore('outbox')
        .index('byConversation')
        .getAll(IDBKeyRange.only(conversationId));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.decodeOutboxRows(rows, deviceKeyB64);
  }

  /** Read-modify-write: merge `patch` into the stored entry and re-encrypt. No-op if absent. */
  async updateOutboxEntry(
    id: string,
    patch: Partial<OutboxEntry>,
    deviceKeyB64: string
  ): Promise<void> {
    if (isOutboxClearPatch(patch)) {
      // Scheduling columns are clear: rewrite the row as it is, ciphertext untouched, instead of
      // decrypting and re-encrypting a payload that may hold a whole file (see the sqlite twin).
      // ONE readwrite transaction, get then put, and only if the row still exists: a get in one
      // transaction and a put in another could resurrect a row `cancelPending` deleted in between
      // (the flusher would then send a deleted message) or overwrite a fresh `saveOutboxEntry`.
      await this.transact<void>('outbox', 'readwrite', (tx, resolve, reject) => {
        const store = tx.objectStore('outbox');
        const req = store.get(id);
        req.onsuccess = () => {
          const row = req.result;
          if (!row) return;
          for (const k of OUTBOX_CLEAR_PATCH_KEYS) {
            if (patch[k] !== undefined) row[k] = patch[k];
          }
          store.put(row);
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      return;
    }
    const existing: any = await this.transact('outbox', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('outbox').get(id);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (!existing) return;
    let entry: OutboxEntry;
    try {
      const payload = await decryptData(existing.cipherText, existing.iv, deviceKeyB64);
      entry = decodeOutboxEntry(existing, payload);
    } catch {
      return;
    }
    // The row read above is the small one: a blob-format row carries a key, not the file, so the
    // post-upload patch (uploadedRef, fileBytes dropped) rewrites ~1 KB and never the attachment.
    const merged = mergeOutboxEntry(entry, patch);
    // PUT ONLY IF THE ROW IS STILL THERE, get and put in ONE readwrite transaction (as for a clear
    // patch above): a row deleted while this merge was decrypting (a withdrawal, a send) stays
    // deleted - a bare put would resurrect it, and the flusher would send a withdrawn message.
    let gone = false;
    await writeOutboxWithBlob(this.blobs, merged, async (blobKeyB64) => {
      const encrypted = await encryptData(encodeOutboxSensitive(merged, blobKeyB64), deviceKeyB64);
      const row = { ...outboxClearColumns(merged), ...encrypted };
      const tx = await this.tx('outbox', 'readwrite');
      const done = idbCommitted(tx);
      const store = tx.objectStore('outbox');
      const req = store.getKey(id);
      req.onsuccess = () => {
        if (req.result === undefined) gone = true;
        else store.put(row);
      };
      await done;
    });
    if (gone) {
      appendLog(`[DB] outbox ${id.slice(0, 8)}… deleted during its update - not written back`);
      // Bytes this patch carried went to a blob slot no row names: given back now.
      if (merged.media?.fileBytes?.length) await deleteOutboxBlobQuietly(this.blobs, id);
      return;
    }
    if (outboxBlobReleased(merged)) await deleteOutboxBlobQuietly(this.blobs, id);
  }

  /** See {@link IStorage.getOutboxEntryGroup}. */
  async getOutboxEntryGroup(id: string): Promise<string | null> {
    return this.transact<string | null>('outbox', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('outbox').get(id);
      req.onsuccess = () =>
        resolve(
          req.result ? String((req.result as { conversationId: string }).conversationId) : null
        );
      req.onerror = () => reject(req.error);
    });
  }

  /** See {@link IStorage.moveOutboxEntries}: every row of the group in ONE readwrite transaction. */
  async moveOutboxEntries(fromId: string, toId: string): Promise<string[]> {
    if (fromId === toId) return [];
    return this.transact<string[]>('outbox', 'readwrite', (tx, resolve, reject) => {
      const store = tx.objectStore('outbox');
      const req = store.index('byConversation').getAll(IDBKeyRange.only(fromId));
      const moved: Array<{ id: string; sentAt: number }> = [];
      req.onsuccess = () => {
        for (const row of req.result as any[]) {
          store.put({ ...row, conversationId: toId, nextAttemptAt: 0 });
          moved.push({ id: String(row.id), sentAt: Number(row.sentAt) });
        }
      };
      tx.oncomplete = () =>
        resolve(
          moved
            .sort((a, b) => a.sentAt - b.sentAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
            .map((m) => m.id)
        );
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  /** See {@link IStorage.recordOwedRekey}: ONE record per old group, in one transaction. */
  async recordOwedRekey(fromId: string, toId: string): Promise<void> {
    if (!fromId || !toId || fromId === toId) return;
    const key = OWED_REKEY_PREFIX + fromId;
    return this.transact<void>(STORE_META, 'readwrite', (tx, resolve, reject) => {
      const store = tx.objectStore(STORE_META);
      const read = store.get(key);
      read.onsuccess = () => {
        const held = read.result as { toId?: string; attempts?: number } | undefined;
        store.put({ key, toId, attempts: held?.toId === toId ? (held.attempts ?? 0) : 0 });
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  /** See {@link IStorage.getOwedRekeys}. */
  async getOwedRekeys(): Promise<OwedRekey[]> {
    return this.transact<OwedRekey[]>(STORE_META, 'readonly', (tx, resolve, reject) => {
      const req = tx
        .objectStore(STORE_META)
        .getAll(
          IDBKeyRange.bound(OWED_REKEY_PREFIX, `${OWED_REKEY_PREFIX}` + String.fromCharCode(0xffff))
        );
      req.onsuccess = () =>
        resolve(
          (req.result as Array<{ key: string; toId: string; attempts: number }>)
            .map((r) => ({
              fromId: r.key.slice(OWED_REKEY_PREFIX.length),
              toId: String(r.toId),
              attempts: Number(r.attempts ?? 0),
            }))
            .sort((a, b) => (a.fromId < b.fromId ? -1 : a.fromId > b.fromId ? 1 : 0))
        );
      req.onerror = () => reject(req.error);
    });
  }

  /** See {@link IStorage.bumpOwedRekeyAttempts}: get and put in ONE readwrite transaction. */
  async bumpOwedRekeyAttempts(fromId: string): Promise<number> {
    const key = OWED_REKEY_PREFIX + fromId;
    return this.transact<number>(STORE_META, 'readwrite', (tx, resolve, reject) => {
      const store = tx.objectStore(STORE_META);
      let attempts = 0;
      const read = store.get(key);
      read.onsuccess = () => {
        const held = read.result as { toId: string; attempts?: number } | undefined;
        if (!held) return;
        attempts = (held.attempts ?? 0) + 1;
        store.put({ ...held, key, attempts });
      };
      tx.oncomplete = () => resolve(attempts);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  /** See {@link IStorage.settleOwedRekey}. */
  async settleOwedRekey(fromId: string, toId: string): Promise<boolean> {
    const key = OWED_REKEY_PREFIX + fromId;
    return this.transact<boolean>(STORE_META, 'readwrite', (tx, resolve, reject) => {
      const store = tx.objectStore(STORE_META);
      let deleted = false;
      const read = store.get(key);
      read.onsuccess = () => {
        const held = read.result as { toId?: string } | undefined;
        if (held?.toId !== toId) return;
        store.delete(key);
        deleted = true;
      };
      tx.oncomplete = () => resolve(deleted);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  /**
   * Remove a queued entry (after a confirmed send or a permanent failure), and its blob. The row
   * goes first: a kill between the two leaves a blob with no row, which the boot sweep removes.
   */
  async deleteOutboxEntry(id: string): Promise<void> {
    const tx = await this.tx('outbox', 'readwrite');
    const done = idbCommitted(tx);
    const store = tx.objectStore('outbox');
    let kind: string | undefined;
    const req = store.get(id);
    req.onsuccess = () => {
      kind = req.result?.kind;
      store.delete(id);
    };
    // The kind only decides whether a blob may exist: a failed read must not abort the delete.
    req.onerror = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      kind = 'unknown';
      store.delete(id);
    };
    await done;
    if (outboxKindHoldsBlob(kind) || kind === 'unknown')
      await deleteOutboxBlobQuietly(this.blobs, id);
  }

  /** See {@link IStorage.sweepOutboxBlobs}. */
  async sweepOutboxBlobs(): Promise<number> {
    const removed = await this.blobs.sweep(
      () =>
        this.transact<IDBValidKey[]>('outbox', 'readonly', (tx, resolve, reject) => {
          const req = tx.objectStore('outbox').getAllKeys();
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        }) as Promise<string[]>,
      Date.now(),
      () => heldSalonAttachmentIds(this.userId)
    );
    return removed.length;
  }

  // -- Pending group exits -------------------------------------------------

  /** Record that this device owes the server an exit for `entry.groupId`. */
  async savePendingGroupExit(entry: PendingGroupExit): Promise<void> {
    return this.transact('pendingGroupExits', 'readwrite', (tx, resolve, reject) => {
      tx.objectStore('pendingGroupExits').put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /** Every exit still owed, oldest first. */
  async getPendingGroupExits(): Promise<PendingGroupExit[]> {
    return this.transact('pendingGroupExits', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('pendingGroupExits').getAll();
      req.onsuccess = () =>
        // Narrowed as SQLite narrows it (`isPendingGroupExitKind`): an unknown verb is kept, unrun.
        resolve(
          (req.result as PendingGroupExit[])
            .filter((e) => isPendingGroupExitKind(e.kind))
            .sort((a, b) => a.requestedAt - b.requestedAt)
        );
      req.onerror = () => reject(req.error);
    });
  }

  /** Forget the exit owed for `groupId`. A groupId that names nothing is not an error. */
  async deletePendingGroupExit(groupId: string): Promise<void> {
    return this.transact('pendingGroupExits', 'readwrite', (tx, resolve, reject) => {
      tx.objectStore('pendingGroupExits').delete(groupId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // -- Key-distribution groups -------------------------------------------

  /** Record that `entry.groupId` is the key-distribution group of `entry`'s scope. */
  async saveDistributionGroup(entry: StoredDistributionGroup): Promise<void> {
    return this.transact('distributionGroups', 'readwrite', (tx, resolve, reject) => {
      tx.objectStore('distributionGroups').put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /** Every key-distribution group recorded. */
  async getDistributionGroups(): Promise<StoredDistributionGroup[]> {
    return this.transact('distributionGroups', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('distributionGroups').getAll();
      req.onsuccess = () => resolve(req.result as StoredDistributionGroup[]);
      req.onerror = () => reject(req.error);
    });
  }

  /** Forget `groupId`'s row. A groupId that names nothing is not an error. */
  async deleteDistributionGroup(groupId: string): Promise<void> {
    return this.transact('distributionGroups', 'readwrite', (tx, resolve, reject) => {
      tx.objectStore('distributionGroups').delete(groupId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // -- Graine sessions -----------------------------------------------------

  /**
   * Decrypt a batch of Graine rows, skipping and REPORTING any that fail.
   *
   * One unreadable seed must not cost the other nineteen, and it must not pass unmentioned either:
   * after Graine the server holds nothing to re-serve, so a seed that cannot be decrypted is
   * history this device has to ask a peer for.
   */
  private async decodeGraineRows(
    rows: any[],
    deviceKeyB64: string
  ): Promise<StoredGraineSession[]> {
    const out: StoredGraineSession[] = [];
    for (const row of rows) {
      try {
        const payload = await decryptData(row.cipherText, row.iv, deviceKeyB64);
        out.push(decodeGraineSession(row as GraineClearColumns, payload));
      } catch {
        console.warn('[GRAINE] failed to decrypt session seed', row.sessionId);
      }
    }
    return out.sort(byNewestSession);
  }

  async saveGraineSession(
    session: StoredGraineSession,
    deviceKeyB64: string,
    onlyWhile?: () => boolean,
    sentCountWas?: number,
    expect?: GraineWriteExpectation
  ): Promise<void> {
    const encrypted = await encryptData(encodeGraineSensitive(session), deviceKeyB64);
    const row = { ...graineClearColumns(session), ...encrypted };
    return this.transact('graine', 'readwrite', (tx, resolve, reject) => {
      // Read in the task that BEGINS the transaction (the reopen of a closed connection awaits real
      // event-loop tasks, so a check before `transact` could be stale): a transaction created later
      // (another tab's read) is ordered after this one, so the condition held for everything that
      // reads this write. On a refusal nothing was requested, so aborting writes nothing.
      if (onlyWhile && !onlyWhile()) {
        tx.abort();
        reject(new StoreWriteRefusedError(`the Graine session ${session.sessionId}`));
        return;
      }
      const store = tx.objectStore('graine');
      let refused: StoreWriteRefusedError | null = null;
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(refused ?? tx.error);
      if (sentCountWas === undefined && expect === undefined) {
        store.put(row);
        return;
      }
      // THE COMPARE-AND-SWAP, read and written in ONE readwrite transaction: every other
      // document's transaction on this store is ordered entirely before or after it.
      const current = store.get(session.sessionId);
      current.onsuccess = () => {
        const held = current.result as
          | { sentCount?: number; firstIndex?: number; iv?: unknown }
          | undefined;
        if (sentCountWas === undefined && expect !== undefined) {
          // A received session's write (`expect`): its first save lands only on no row, the
          // replacement of an unreadable row only on that same row, a lower floor only on the row
          // still at the floor it was read at - see `graineWriteRefusal`.
          const why = graineWriteRefusal(expect, held);
          if (why === null) {
            store.put(row);
            return;
          }
          // Not logged here: another copy of the same seed was stored first, which is what two
          // documents receiving one repair do. The reason rides on the type, and the caller says it
          // once, with what it does next.
          refused = new StoreWriteRefusedError(`the Graine session ${session.sessionId}`, why);
          tx.abort();
          return;
        }
        const stored = held?.sentCount;
        if (stored === sentCountWas) {
          store.put(row);
          return;
        }
        // AT A LEVEL THAT ACCUSES: another writer moved this session's count between this
        // reservation's read and its write - two documents both reserved on it, so the leadership
        // guard let an overlap through. Refused, so no index is handed out a second time.
        console.error(
          `[GRAINE] session ${session.sessionId} not written: its count moved from ${sentCountWas} to ${stored ?? 'none'} since it was read - another writer reserved on it`
        );
        refused = new StoreWriteRefusedError(`the Graine session ${session.sessionId}`);
        tx.abort();
      };
    });
  }

  async getGraineSessions(channelId: string, deviceKeyB64: string): Promise<StoredGraineSession[]> {
    const rows: any[] = await this.transact('graine', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('graine').index('byChannel').getAll(channelId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.decodeGraineRows(rows, deviceKeyB64);
  }

  async getGraineSession(
    sessionId: string,
    deviceKeyB64: string
  ): Promise<StoredGraineSession | null> {
    const row: any = await this.transact('graine', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('graine').get(sessionId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (!row) return null;
    const decoded = await this.decodeGraineRows([row], deviceKeyB64);
    return decoded[0] ?? null;
  }

  async readGraineSession(sessionId: string, deviceKeyB64: string): Promise<GraineSessionRead> {
    const row: any = await this.transact('graine', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('graine').get(sessionId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (!row) return { kind: 'absent' };
    const ivB64 = sealedIvB64(row.iv);
    // No IV, nothing to decrypt: corrupt, and as unreadable as a tag that does not verify.
    if (ivB64 === null) return { kind: 'unreadable', ivB64 };
    let payload: unknown;
    try {
      payload = await decryptData(row.cipherText, row.iv, deviceKeyB64);
    } catch (e) {
      // ONLY the permanent answer: anything else may pass, and `unreadable` lets a write replace
      // the row. Rethrown as it is.
      if (e instanceof PayloadUnreadableError) return { kind: 'unreadable', ivB64 };
      throw e;
    }
    return { kind: 'held', session: decodeGraineSession(row as GraineClearColumns, payload) };
  }

  async getGraineSessionsForWorkspace(
    workspaceId: string,
    deviceKeyB64: string
  ): Promise<StoredGraineSession[]> {
    const rows: any[] = await this.transact('graine', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('graine').index('byWorkspace').getAll(workspaceId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.decodeGraineRows(rows, deviceKeyB64);
  }

  /** A community's session rows, decryptable or not. See {@link IStorage.countGraineSessionsForWorkspace}. */
  async countGraineSessionsForWorkspace(workspaceId: string): Promise<number> {
    return this.transact('graine', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('graine').index('byWorkspace').count(workspaceId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async deleteGraineSessionsForWorkspace(workspaceId: string): Promise<number> {
    return this.transact('graine', 'readwrite', (tx, resolve, reject) => {
      let deleted = 0;
      const store = tx.objectStore('graine');
      const req = store.index('byWorkspace').openCursor(IDBKeyRange.only(workspaceId));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        cursor.delete();
        deleted++;
        cursor.continue();
      };
      tx.oncomplete = () => resolve(deleted);
      tx.onerror = () => reject(tx.error);
    });
  }

  async deleteGraineSessions(sessionIds: readonly string[]): Promise<number> {
    if (sessionIds.length === 0) return 0;
    return this.transact('graine', 'readwrite', (tx, resolve, reject) => {
      let deleted = 0;
      const store = tx.objectStore('graine');
      for (const sessionId of sessionIds) {
        // Read before delete only to COUNT: `delete` succeeds on an absent key, so without this
        // the caller would be told it dropped seeds it never held.
        const existing = store.get(sessionId);
        existing.onsuccess = () => {
          if (!existing.result) return;
          store.delete(sessionId);
          deleted++;
        };
      }
      tx.oncomplete = () => resolve(deleted);
      tx.onerror = () => reject(tx.error);
    });
  }

  async getAllEncryptedGraineRows(): Promise<EncryptedGraineRow[]> {
    const rows: any[] = await this.transact('graine', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('graine').getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return rows.map((row) =>
      toEncryptedGraineRow(row as GraineClearColumns, { iv: row.iv, cipherText: row.cipherText })
    );
  }

  async importEncryptedGraineRow(row: EncryptedGraineRow): Promise<void> {
    // A row with no IV is corruption, and is refused at the door rather than stored to be met later.
    if (sealedIvB64(row.iv) === null) {
      throw new StoreWriteRefusedError(`the Graine session ${row.sessionId}`, 'it carries no IV');
    }
    return this.transact('graine', 'readwrite', (tx, resolve, reject) => {
      const store = tx.objectStore('graine');
      const existing = store.get(row.sessionId);
      existing.onsuccess = () => {
        // Non-destructive: a device live since the backup was taken keeps what it has learned.
        if (!existing.result) store.put(row);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // -- Device key change ---------------------------------------------------

  /** See {@link IStorage.getSealedPayloads}. The object store names ARE the {@link SealedStore} names. */
  async getSealedPayloads(store: SealedStore): Promise<SealedPayload[]> {
    const rows: any[] = await this.transact(store, 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore(store).getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return rows.map((row) => ({
      id: store === 'graine' ? row.sessionId : row.id,
      // A message row's key is its conversation AND its id (v15).
      ...(store === 'messages' ? { conversationId: row.conversationId } : {}),
      iv: row.iv,
      cipherText: row.cipherText,
    }));
  }

  /**
   * See {@link IStorage.swapSealedPayloads}. ONE readwrite transaction for the whole batch, every
   * payload already sealed by the caller, so nothing awaited inside it can end it early.
   */
  async swapSealedPayloads(
    store: SealedStore,
    swaps: readonly SealedPayloadSwap[]
  ): Promise<number> {
    if (swaps.length === 0) return 0;
    // A message write must drop the reconciliation's cached state key (see IStorage).
    if (store === 'messages') invalidateAllHistoryStateKeys();
    let swapped = 0;
    await this.transact<void>(store, 'readwrite', (tx, resolve, reject) => {
      const os = tx.objectStore(store);
      for (const swap of swaps) {
        const req = os.get(store === 'messages' ? [swap.conversationId ?? '', swap.id] : swap.id);
        req.onsuccess = () => {
          const row = req.result;
          if (!row || !sameBytes(row.cipherText, swap.expected)) return;
          // A message re-sealed is a new revision: a compare-and-set that read it before must retry.
          os.put({
            ...row,
            iv: swap.iv,
            cipherText: swap.cipherText,
            ...(store === 'messages' ? { rev: revisionOf(row) + 1 } : {}),
          });
          swapped++;
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    return swapped;
  }

  // -- Stored feed pages ---------------------------------------------------

  /** Seal and replace one stored feed page. See {@link IStorage.saveFeedPage}. */
  async saveFeedPage(key: string, payload: unknown, deviceKeyB64: string): Promise<void> {
    const encrypted = await encryptData(payload, deviceKeyB64);
    const tx = await this.tx('feedPages', 'readwrite');
    const done = idbCommitted(tx);
    tx.objectStore('feedPages').put({ key, ...encrypted });
    await done;
  }

  /** One stored feed page, opened, or `null`. See {@link IStorage.getFeedPage}. */
  async getFeedPage(key: string, deviceKeyB64: string): Promise<unknown> {
    const row: any = await this.transact('feedPages', 'readonly', (tx, resolve, reject) => {
      const req = tx.objectStore('feedPages').get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (!row) return null;
    try {
      return await decryptData(row.cipherText, row.iv, deviceKeyB64);
    } catch (error) {
      throw new FeedPageUnreadableError(key, { cause: error });
    }
  }

  /** Delete every stored feed page. See {@link IStorage.deleteFeedPages}. */
  async deleteFeedPages(keyPrefix?: string): Promise<number> {
    const tx = await this.tx('feedPages', 'readwrite');
    const done = idbCommitted(tx);
    const store = tx.objectStore('feedPages');
    const range =
      keyPrefix === undefined ? undefined : IDBKeyRange.bound(keyPrefix, keyPrefix + '￿');
    const counted = new Promise<number>((resolve, reject) => {
      const req = store.count(range);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (range) store.delete(range);
    else store.clear();
    const [count] = await Promise.all([counted, done]);
    return count;
  }

  /** Delete one stored feed page. See {@link IStorage.deleteFeedPage}. */
  async deleteFeedPage(key: string): Promise<number> {
    const tx = await this.tx('feedPages', 'readwrite');
    const done = idbCommitted(tx);
    const store = tx.objectStore('feedPages');
    const counted = new Promise<number>((resolve, reject) => {
      const req = store.count(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    store.delete(key);
    const [count] = await Promise.all([counted, done]);
    return count;
  }

  // -- Misc ----------------------------------------------------------------

  /**
   * Erase every store in a single transaction, THEN the outbox blob store - row first, blob second,
   * so a blob store that refuses to open cannot leave rows naming blobs that are gone. Rejects with
   * `OutboxBlobClearError` when only the blob store failed (every store is empty by then).
   */
  async clear(): Promise<void> {
    invalidateAllHistoryStateKeys();
    const tx = await this.tx(
      [
        'conversations',
        'messages',
        'outbox',
        'graine',
        'pendingGroupExits',
        'distributionGroups',
        'feedPages',
        PENDING_MUTATIONS,
        STORE_META,
      ],
      'readwrite'
    );
    const done = idbCommitted(tx);
    try {
      // The conversations this account deleted go with it (see the SQLite twin); the rest of
      // `storeMeta` (the messages incarnation) stays.
      tx.objectStore(STORE_META).delete(
        IDBKeyRange.bound(DELETED_CONVERSATION_PREFIX, `${DELETED_CONVERSATION_PREFIX}\uffff`)
      );
      tx.objectStore(STORE_META).delete(
        IDBKeyRange.bound(OWED_REKEY_PREFIX, OWED_REKEY_PREFIX + String.fromCharCode(0xffff))
      );
      tx.objectStore('conversations').clear();
      tx.objectStore('messages').clear();
      tx.objectStore('outbox').clear();
      tx.objectStore('graine').clear();
      // AN ACCOUNT RESET TAKES THE OWED EXITS WITH IT, and that is the right answer rather than a
      // loss: the exits name groups this device is wiping its membership of anyway, and a drain
      // firing afterwards would be acting on a decision taken by an account that is no longer here.
      tx.objectStore('pendingGroupExits').clear();
      // The seeds go with the reset, so the classification that routes to them goes too.
      tx.objectStore('distributionGroups').clear();
      // A copy of the feed is the account's content too; a reset leaves none of it behind.
      tx.objectStore('feedPages').clear();
      // A mutation waiting for a message of the account goes with the account.
      tx.objectStore(PENDING_MUTATIONS).clear();
    } catch (e) {
      // A synchronous refusal does NOT abort the transaction: the clears already queued would
      // commit and the reset would be half done. All of it, or none of it.
      tx.abort();
      throw e;
    }
    await done;
    await clearOutboxBlobsLast(this.blobs);
  }
}

/** Every pending mutation of one conversation: the key prefix `[conversationId]`. */
/**
 * The lowest key that is not a number: dates sort right after numbers in IndexedDB's key order, then
 * strings, binaries and arrays - so `[id, this]` up to `[id, []]` holds every non-numeric timestamp.
 */
const NON_NUMERIC_KEY_FLOOR = new Date(-8640000000000000);

/** A record's iv as the compare-and-set token's second half (`messageCas.ts`). */
function ivStamp(iv: unknown): string {
  return iv instanceof Uint8Array ? uint8ToB64(iv) : String(iv);
}

/** Base64 of `bytes`, for a token compared as a string. */
function uint8ToB64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** A message record's revision; a record written before revisions existed is at 0. */
function revisionOf(record: { rev?: unknown }): number {
  return typeof record.rev === 'number' ? record.rev : 0;
}

/**
 * Puts a message record as the NEXT revision of whatever stands under its key - read inside the same
 * transaction, so a compare-and-set that read the previous revision cannot write over this one.
 */
function putMessageRecord(
  store: IDBObjectStore,
  record: { id: string; conversationId: string } & Record<string, unknown>
): void {
  const req = store.get([record.conversationId, record.id]);
  req.onsuccess = () => {
    guardedPut(store, { ...record, rev: req.result ? revisionOf(req.result) + 1 : 0 });
  };
}

/**
 * A `put` made inside a request callback. One that throws there (a full quota, a value that cannot
 * be cloned) would escape into the event loop, and the transaction would end by ABORT, which fires
 * no `error` event - a caller listening for `error` alone would wait for ever. So the cause is said
 * at error and the transaction aborted explicitly; every caller of this listens for `abort`.
 */
function guardedPut(store: IDBObjectStore, value: unknown): boolean {
  try {
    store.put(value);
    return true;
  } catch (e) {
    console.error(`[IDB] a write to ${store.name} was refused - its transaction is aborted:`, e);
    store.transaction.abort();
    return false;
  }
}

/** One sender's entries in one conversation, on `bySenderTierAt`. */
function senderMutationsRange(conversationId: string, senderTag: string): IDBKeyRange {
  return IDBKeyRange.bound([conversationId, senderTag], [conversationId, senderTag, []]);
}

/** The entries waiting for one message: the primary-key prefix `[conversationId, messageTag]`. */
function messageMutationsRange(conversationId: string, messageTag: string): IDBKeyRange {
  return IDBKeyRange.bound([conversationId, messageTag], [conversationId, messageTag, []]);
}

/** The sender holding the most entries; the smallest tag on a tie, so the choice is deterministic. */
function largestHolder(held: ReadonlyMap<string, number>): string {
  let best = '';
  let most = -1;
  for (const [tag, n] of held) {
    if (n > most || (n === most && tag < best)) {
      best = tag;
      most = n;
    }
  }
  return best;
}

/** Whether an IndexedDB primary key is the pending-mutation key `key`. */
function samePendingKey(pk: unknown, key: readonly string[]): boolean {
  return Array.isArray(pk) && pk.length === key.length && pk.every((part, i) => part === key[i]);
}

/** A pending-mutation row opened under `deviceKeyB64`, or `null` when it does not open. */
async function openPendingRow(row: any, deviceKeyB64: string): Promise<PendingMutation | null> {
  try {
    const sealed = (await decryptData(row.cipherText, row.iv, deviceKeyB64)) as Record<
      string,
      unknown
    >;
    return joinPendingMutation(row, sealed);
  } catch (e) {
    if (e instanceof PayloadUnreadableError) return null;
    throw e;
  }
}

function conversationMutationsRange(conversationId: string): IDBKeyRange {
  // An array sorts after every string, so `[id, []]` bounds every key that starts with `id`.
  return IDBKeyRange.bound([conversationId], [conversationId, []]);
}
