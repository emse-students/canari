import { drainStoreWork, markStoreClosing, markStoreOpen } from './backgroundStoreWork';
import { heldSalonAttachmentIds } from '$lib/utils/chat/salonUnsent';
import { nameRankFields, nameSyncField, parseNameSync } from '$lib/utils/chat/groupName';
import { groupImageFields, parseImageRef } from '$lib/utils/chat/groupImage';
import { encryptData, decryptData, PayloadUnreadableError } from '../encryption';
import { ConversationRefusedError, RowRefusedError, sqliteRefusalOf } from './rowWriteFailure';
import { readStoredTimestampMs, storedTimeInWindow } from '$lib/utils/dates';
import { normalizeConversationLifecycle } from '$lib/utils/chat/groupLifecycle';
import { deviceWindowMs, parseHistoryFloor } from '$lib/utils/chat/historyWindow';
import {
  invalidateAllHistoryStateKeys,
  invalidateHistoryStateKey,
} from '$lib/utils/chat/historyStateKey';
import { parseLocalReadSeed, parseReadWatermarks } from '$lib/utils/chat/readState';
import { OutboxEntryWrittenAloneError } from '$lib/utils/chat/messageWrittenError';
import type {
  GraineSessionRead,
  GraineWriteExpectation,
  MessageMove,
  MessageRowStanding,
  ConversationMeta,
  EncryptedGraineRow,
  EncryptedMessageRow,
  IStorage,
  OutboxBlobRef,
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
import {
  FeedPageUnreadableError,
  StoreWriteRefusedError,
  StoreWriteUnconfirmedError,
  isPendingGroupExitKind,
} from './types';
import {
  joinPendingMutation,
  pendingMessageTag,
  pendingMutationPrimaryKey,
  pendingMutationTags,
  splitPendingMutation,
  type PendingMutationRowKey,
} from './pendingMutationCodec';
import { casMergeMessages, type RevisedRow, type RevisedWrite } from './messageCas';
import { moveMessageRows } from './messageMove';

import {
  attachOutboxBlob,
  clearOutboxBlobsLast,
  deleteOutboxBlobQuietly,
  OutboxBlobStore,
  outboxBlobReleased,
  writeOutboxWithBlob,
} from './outboxBlob';
import { appendLog } from '$lib/utils/sessionLog';
import {
  decodeOutboxEntry,
  encodeOutboxSensitive,
  isOutboxClearPatch,
  mergeOutboxEntry,
  OutboxPayloadUnreadableError,
  outboxClearColumns,
  outboxKindHoldsBlob,
  REEL_TAKE_RECORDS,
  type OutboxClearColumns,
} from './outboxCodec';
import type { GraineClearColumns } from './graineCodec';
import {
  byNewestSession,
  decodeGraineSession,
  encodeGraineSensitive,
  alreadyHeldRefusal,
  graineWriteRefusal,
  sealedIvB64,
  storedFirstIndex,
  graineClearColumns,
  toEncryptedGraineRow,
} from './graineCodec';
import { fromBase64, toBase64 } from '$lib/utils/hex';
import {
  SCHEMA_VERSION,
  PENDING_MUTATIONS_ORDER_INDEX_STATEMENT,
  DELETED_CONVERSATIONS_TABLE_STATEMENT,
  OWED_REKEYS_TABLE_STATEMENT,
  PENDING_MUTATIONS_TABLE_STATEMENT,
  conversationAwaitingAdmissionStatement,
  conversationServerReadWatermarksStatement,
  conversationStartedAtStatement,
  conversationNameAtStatement,
  conversationNameRankStatements,
  conversationKindStatement,
  pendingGroupExitNoticeStatement,
  conversationServerLastMessageAtStatement,
  conversationHasRealMessageStatement,
  conversationAdmittedAtStatement,
  conversationNeutralPlaceholderStatement,
  conversationGroupImageStatements,
  conversationNameSyncStatement,
  conversationLocalReadSeedStatement,
  CONVERSATION_LOCAL_READ_SEED_VALUE,
  CONVERSATION_LOCAL_READ_SEED_FILL,
  isFreshDatabase,
  legacyBlobPurgeStatement,
  MESSAGE_CONVERSATION_INDEX_STATEMENT,
  MESSAGE_ID_INDEX_STATEMENT,
  MESSAGES_REKEY_MISSING_COUNT,
  MESSAGES_REKEY_STAGING,
  MessageRekeyRefusedError,
  messageRekeySteps,
  messagesKeyedByConversation,
  messagesTableStatement,
  type TableInfoRow,
  LEGACY_MESSAGE_TIME_INDEX_DROP,
  MESSAGE_ORDER_INDEX_STATEMENT,
  MESSAGE_ORDER_MISSING_INDEX_STATEMENT,
  MESSAGE_ORDER_PENDING_INDEX_STATEMENT,
  MESSAGE_PROVISIONAL_ORDER_FILL,
  messageOrderColumnsStatements,
  messageRevisionStatement,
  outboxServerErrorsStatement,
  outboxUnavailableAnswersStatement,
} from './sqliteMigrations';
import { executeOwnTransaction, settleRetainedTables } from './sqliteRetained';
import {
  newStoreIncarnation,
  STORE_INCARNATION_KEEP_STATEMENT,
  STORE_INCARNATION_MINT_STATEMENT,
  STORE_INCARNATION_READ_STATEMENT,
  STORE_META_TABLE_STATEMENT,
} from './storeIncarnation';
import { announceConversationStored } from './conversationStored';
import {
  compareStoredOrder,
  fromMessagePayload,
  mergeStoredMessage,
  singleConversationOf,
  storedOrderAt,
  toMessagePayload,
} from './messagePayload';
import {
  deriveOrderKeysInChunks,
  OrderKeyDerivations,
  type OrderKeyDerivation,
} from './orderKeyDerivation';
import {
  MAX_BOUND_PARAMETERS,
  MESSAGE_ROWS_PER_STATEMENT,
  ORDER_AT_FILL_ROWS_PER_STATEMENT,
  SEALED_SWAP_ROWS_PER_STATEMENT,
  chunk,
  messageInsertSql,
  OUTBOX_ROWS_PER_STATEMENT,
  OUTBOX_UPDATE_ROW_SQL,
  outboxInsertSql,
  orderAtFillStatement,
  sealedStoreTable,
  sealedSwapStatement,
} from './sqliteBatch';

function rowTimestampMs(raw: unknown): number {
  return readStoredTimestampMs(raw) ?? 0;
}

/** A `pending_mutations` row's key, in the order of its primary key. */
function pendingRowKey(row: any): [string, string, string, string, string] {
  return [row.conversation_id, row.message_tag, row.sender_tag, row.kind, row.slot_tag];
}

/** The `WHERE` matching one `pending_mutations` primary key at `$1`...`$5`. */
const PENDING_KEY_WHERE =
  'conversation_id = $1 AND message_tag = $2 AND sender_tag = $3 AND kind = $4 AND slot_tag = $5';

/** A `pending_mutations` row opened under `deviceKeyB64`; `null` when it does not open. */
async function openPendingRow(row: any, deviceKeyB64: string): Promise<PendingMutation | null> {
  try {
    const sealed = (await decryptData(
      base64ToUint8(row.cipher_text),
      base64ToUint8(row.iv),
      deviceKeyB64
    )) as Record<string, unknown>;
    return joinPendingMutation(
      {
        conversationId: row.conversation_id,
        kind: row.kind,
        rank: Number(row.rank),
        at: Number(row.at),
      },
      sealed
    );
  } catch (e) {
    if (e instanceof PayloadUnreadableError) return null;
    throw e;
  }
}

// ---------------------------------------------------------------------------
// SQLite implementation (Tauri desktop / mobile)
// Requires the @tauri-apps/plugin-sql npm package and the Rust crate.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Helper: encode/decode binary data as base64 for SQLite TEXT columns.
// The Tauri SQL plugin binds serde_json::Value::Array as JSON text, not as a
// binary BLOB, so raw number[] round-trips are broken after an app restart.
// Storing binary as base64 (TEXT storage class) ensures reliable persistence.
// ---------------------------------------------------------------------------

/** Encode a binary buffer as a base64 string for safe storage in SQLite TEXT columns. */
const uint8ToBase64 = toBase64;

/** Decode a base64 string (or legacy number array) back to a Uint8Array; returns an empty array on failure. */
function base64ToUint8(val: unknown): Uint8Array {
  if (val == null) return new Uint8Array(0);
  // New format: base64-encoded string
  if (typeof val === 'string') {
    try {
      return fromBase64(val);
    } catch {
      return new Uint8Array(0);
    }
  }
  // Fallback: plain number array (e.g. if the plugin ever writes real BLOBs)
  if (Array.isArray(val)) return new Uint8Array(val as number[]);
  return new Uint8Array(0);
}

/**
 * The schema run in flight per database path, so two `init()`s of the same file never interleave.
 *
 * `getStorage` shares one open per user, but it is not the only way two runs can meet: a cached open
 * that `closeCachedStore` forgets while it is still running, then a new `getStorage`, starts a second
 * one beside it. And a schema run is not a read: the v23 rebuild drops and renames tables, and two of
 * them interleaved on 2026-11-25 dropped a table the other had just filled
 * (`docs/wiki/frontend/local-store-rebuild.md`). So the file's schema has ONE executor per process,
 * decided here, where the statements are - not by every caller remembering to share.
 */
const schemaRuns = new Map<string, Promise<void>>();

/**
 * IStorage implementation backed by the Tauri SQL plugin (SQLite).
 * Used on Tauri desktop and mobile builds.  Binary fields (iv, salt, cipherText) are stored
 * as base64-encoded TEXT columns rather than BLOBs to work around a Tauri SQL serialisation
 * bug where BLOB values are read back as JSON arrays after an app restart.
 * Database file path: `<app-config-dir>/canari_<userId>.db` (the plugin resolves `app_config_dir()`).
 */
/**
 * A statement's failure as the writer must read it: a refusal of the row itself (a constraint, a
 * type mismatch, a value too big - {@link sqliteRefusalOf}) becomes a {@link RowRefusedError}, typed
 * HERE, at the throw, as IndexedDB types its own; anything else is rethrown as it came, transient.
 * `rowId` names the row, or the batch when one statement wrote several.
 */
function rowRefusalOr(e: unknown, rowId: string): unknown {
  const refusal = sqliteRefusalOf(e);
  return refusal ? new RowRefusedError(rowId, e, refusal) : e;
}

export class SqliteStorage implements IStorage {
  private db: any = null;
  private readonly dbPath: string;
  /** The bytes of queued attachments: IndexedDB, never the SQL bridge (see outboxBlob.ts). */
  private readonly blobs: OutboxBlobStore;
  private readonly userId: string;
  /** One order-key derivation in flight per conversation (`$lib/db/orderKeyDerivation`). */
  private readonly orderKeyDerivations = new OrderKeyDerivations();

  /** Create a storage instance for the given user. Call init() before using. */
  constructor(userId: string) {
    this.dbPath = `sqlite:canari_${userId}.db`;
    this.userId = userId;
    this.blobs = new OutboxBlobStore(userId);
  }

  /** Whether the SQLite handle is open. See {@link IStorage.isOpen}. */
  get isOpen(): boolean {
    return this.db !== null;
  }

  /** Open (or create) the SQLite database, enable WAL mode, create tables, and run migrations up to {@link SCHEMA_VERSION}. */
  /** Closes the SQLite handle. See {@link IStorage.close}. */
  async close(): Promise<void> {
    if (!this.db) return;
    // CLOSING FIRST (no background read may start now), THEN the ones started finish.
    markStoreClosing(this);
    await drainStoreWork(this);
    try {
      await this.db.close();
    } catch (e) {
      // Best-effort: a handle that cannot be closed must not stop the wipe that follows, but it is
      // the reason a later delete could block, so it is never swallowed silently.
      console.warn('[DB] SQLite close failed:', e);
    }
    this.db = null;
    await this.blobs.close();
  }

  /**
   * Opens the file and brings its schema to {@link SCHEMA_VERSION} - ONE AT A TIME PER FILE in this
   * process, whoever asks ({@link schemaRuns}).
   */
  async init(): Promise<void> {
    markStoreOpen(this);
    const before = schemaRuns.get(this.dbPath);
    if (before) {
      console.warn(
        `[SQLite] a second schema run on ${this.dbPath} was asked while one is in flight - it waits for that one to settle`
      );
    }
    const run = (before ?? Promise.resolve()).then(
      () => this.openAndMigrate(),
      () => this.openAndMigrate()
    );
    schemaRuns.set(this.dbPath, run);
    try {
      await run;
    } finally {
      if (schemaRuns.get(this.dbPath) === run) schemaRuns.delete(this.dbPath);
    }
  }

  /**
   * Closes THIS file's pool and loads a fresh one in its place (`PoolRecycler`, `sqliteRetained.ts`): what a script
   * holding its own `BEGIN` asks for when it fails, so no transaction it left open survives on a
   * pooled connection. The close names the path - a bare `close()` closes every pool of the plugin.
   */
  private readonly recyclePool = async (): Promise<void> => {
    console.warn(
      `[SQLite] a script holding its own transaction failed - recycling the pool of ${this.dbPath}`
    );
    const Database = (await import('@tauri-apps/plugin-sql')).default;
    try {
      await this.db?.close(this.dbPath);
    } catch (e) {
      // The load below replaces the pool whatever the close did; the line says why it may linger.
      console.warn(
        `[SQLite] the failed pool could not be closed before its replacement: ${String(e)}`
      );
    }
    this.db = await Database.load(this.dbPath);
  };

  /** The body of {@link init}; never called but through it. */
  private async openAndMigrate(): Promise<void> {
    const Database = (await import('@tauri-apps/plugin-sql')).default;
    this.db = await Database.load(this.dbPath);

    // Read the schema state BEFORE the CREATE TABLE statements below, while the file still
    // reflects what was on disk. Afterwards every database looks alike and a brand-new one can no
    // longer be told apart from a pre-migration-system one - both report user_version = 0.
    const preExistingTables: string[] = (
      await this.db.select("SELECT name FROM sqlite_master WHERE type = 'table'")
    ).map((r: any) => String(r.name));
    const versionRows: any[] = await this.db.select('PRAGMA user_version');
    const currentVersion: number = versionRows[0]?.user_version ?? 0;
    const fresh = isFreshDatabase(preExistingTables, currentVersion);

    // WAL mode: non-blocking concurrent reads, critical on mobile.
    await this.db.execute('PRAGMA journal_mode=WAL');

    // busy_timeout: if ANOTHER connection holds the write lock (native background/FCM engine,
    // WorkManager, or a WAL checkpoint), wait up to 5s instead of failing IMMEDIATELY with
    // "database is locked" (SQLITE_BUSY). Without it, a history replay that hits a lock loses the
    // messages: the MLS ratchet has already advanced (session.finish), so a retry can no longer
    // decrypt them -> messages permanently invisible on the recipient side (observed symptom:
    // "Echec replay historique ... database is locked").
    await this.db.execute('PRAGMA busy_timeout=5000');

    // FIRST, before anything reads or writes a table: a copy a migration set aside and could not yet
    // release - a kill, or a defect its proof caught - is restored from and released here
    // (`sqliteRetained.ts`, charter principle 2). One read of `sqlite_master` when there is none.
    await settleRetainedTables(this.db, this.recyclePool);

    // Schema: conversations carry their lifecycle state (active|pending|removed).
    // Older databases (with an `is_ready` column) are migrated in v4 below.
    await this.db.execute(`
            CREATE TABLE IF NOT EXISTS conversations (
                id               TEXT    PRIMARY KEY,
                name             TEXT    NOT NULL,
                lifecycle        TEXT    DEFAULT 'pending',
                updated_at       INTEGER DEFAULT 0,
                read_watermarks  TEXT,
                history_floor    INTEGER,
                image_media_id   TEXT,
                awaiting_admission INTEGER,
                server_read_watermarks TEXT,
                started_at       INTEGER,
                local_read_seed  INTEGER,
                name_at          INTEGER,
                name_sync        TEXT,
                name_from_statement INTEGER,
                name_rename_at   INTEGER,
                name_renamed_by  TEXT,
                kind             TEXT,
                server_last_message_at INTEGER,
                has_real_message INTEGER,
                admitted_at      INTEGER,
                neutral_placeholder INTEGER,
                image_ref        TEXT,
                image_at         INTEGER
            )
        `);

    // TEXT (base64) columns for iv/cipher_text.
    // The old schema used BLOB columns, which caused the Tauri SQL plugin to
    // serialise Uint8Array values as JSON text "[1,2,3]" → unreadable after restart.
    // No salt column - the deviceKeyB64 is imported directly as an AES-256-GCM key
    // (no PBKDF2 derivation needed per message).
    // Keyed by `(conversation_id, id)` since v23 (`messagesTableStatement`): an older file keeps
    // its single-column key until the v23 rebuild below.
    await this.db.execute(messagesTableStatement('messages'));

    // THE TABLE'S INCARNATION (`IStorage.messageStoreIncarnation`): minted when `messages` did not
    // exist before the statement above - a new file, or a table something removed - and kept for as
    // long as the table lives. A file older than this field gets one too, once.
    await this.db.execute(STORE_META_TABLE_STATEMENT);
    const messagesWereThere = preExistingTables.includes('messages');
    const rebuildUnderWay = preExistingTables.includes(MESSAGES_REKEY_STAGING);
    if (!messagesWereThere && !fresh && !rebuildUnderWay) {
      // Not a new file and no rebuild to resume from: the rows this file held are GONE. Said at
      // error - it is the one place a table loss is visible - and the new incarnation is what makes
      // the next connection ask the peers for them.
      console.error(
        '[SQLite] the messages table was ABSENT from a file that is not new - its rows are gone; a new incarnation makes the next connection compare every group'
      );
    }
    await this.db.execute(
      messagesWereThere ? STORE_INCARNATION_KEEP_STATEMENT : STORE_INCARNATION_MINT_STATEMENT,
      [newStoreIncarnation()]
    );

    await this.db.execute(MESSAGE_CONVERSATION_INDEX_STATEMENT);
    // The page read's index (`idx_messages_conv_order`, on `order_at`) and the pending rows' index are
    // NOT created here: an older file has neither column until the v16 step below adds them. The
    // fresh branch and that step create them (`MESSAGE_ORDER_INDEX_STATEMENT`,
    // `MESSAGE_ORDER_PENDING_INDEX_STATEMENT`).

    // Outbox: queued outgoing messages. Cleartext columns so sorting/re-keying works without the
    // device key; the sensitive payload (text/replyTo/media) is encrypted in cipher_text
    // (base64 TEXT).
    await this.db.execute(`
            CREATE TABLE IF NOT EXISTS outbox (
                id              TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                sent_at         INTEGER,
                kind            TEXT,
                status          TEXT,
                attempts        INTEGER DEFAULT 0,
                last_attempt_at INTEGER,
                next_attempt_at INTEGER,
                server_errors   INTEGER DEFAULT 0,
                unavailable_answers INTEGER DEFAULT 0,
                created_at      INTEGER,
                iv              TEXT,
                cipher_text     TEXT
            )
        `);
    await this.db.execute('CREATE INDEX IF NOT EXISTS idx_outbox_conv ON outbox(conversation_id)');

    // Graine sessions: one row per (sender, session), holding the seed every message key of that
    // session derives from. The seed alone is encrypted; the rest stays clear so a community can be
    // listed, ordered and PURGED without the device key - a purge that needed it could not run at
    // logout, which is exactly when leaving a community has to erase what it left behind.
    await this.db.execute(`
            CREATE TABLE IF NOT EXISTS graine (
                session_id   TEXT PRIMARY KEY,
                workspace_id TEXT NOT NULL,
                channel_id   TEXT NOT NULL,
                sender_id    TEXT NOT NULL,
                first_index  INTEGER DEFAULT 0,
                created_at   INTEGER,
                sent_count   INTEGER,
                distribution_epoch INTEGER,
                iv           TEXT,
                cipher_text  TEXT
            )
        `);
    await this.db.execute('CREATE INDEX IF NOT EXISTS idx_graine_channel ON graine(channel_id)');
    await this.db.execute(
      'CREATE INDEX IF NOT EXISTS idx_graine_workspace ON graine(workspace_id)'
    );

    // Pending group exits: a delete/leave this device DECIDED and the server has not answered.
    // Every column is clear, and that is deliberate - the drain runs at start-up, before any PIN,
    // and a row it could not read would be a decision it could not honour. See `PendingGroupExit`.
    await this.db.execute(`
            CREATE TABLE IF NOT EXISTS pending_group_exits (
                group_id     TEXT PRIMARY KEY,
                kind         TEXT NOT NULL,
                requested_at INTEGER NOT NULL
            )
        `);

    // Key-distribution groups this device holds, and whose roster each is. Every column clear: it
    // is read before the first drain, which is the whole point, and it names nothing the local
    // store does not already name. See `StoredDistributionGroup`.
    await this.db.execute(`
            CREATE TABLE IF NOT EXISTS distribution_groups (
                group_id     TEXT PRIMARY KEY,
                workspace_id TEXT NOT NULL,
                channel_id   TEXT
            )
        `);

    // The feed's stored first pages (`$lib/posts/feedStore`): one sealed page per feed tab, a COPY the
    // server's next answer replaces. Only the key is clear; it names a tab, never a post.
    await this.db.execute(`
            CREATE TABLE IF NOT EXISTS feed_pages (
                feed_key     TEXT PRIMARY KEY,
                iv           TEXT,
                cipher_text  TEXT
            )
        `);

    // Mutations whose message is not here yet (`PendingMutation`). The key and the two numbers the
    // store decides on are clear; what the mutation says is sealed. NO foreign key to the
    // conversation: an entry is written while the conversation row may not have reached the store
    // yet (a group joined in the same drain), and it names a conversation only to be cleared with it.
    await this.db.execute(PENDING_MUTATIONS_TABLE_STATEMENT);
    await this.db.execute(PENDING_MUTATIONS_ORDER_INDEX_STATEMENT);

    // The conversations this device DELETED (`wasConversationDeleted`): the one durable fact that tells
    // a native mirror line naming a conversation never stored here yet from one naming a conversation
    // the member removed. Created by every open, fresh or not, like `feed_pages`; empty until a delete.
    await this.db.execute(DELETED_CONVERSATIONS_TABLE_STATEMENT);
    // The re-keys whose queued entries are not all moved: created by every open, like the table above.
    await this.db.execute(OWED_REKEYS_TABLE_STATEMENT);

    // A database created by the statements above has no history to migrate. Stamp it at the
    // current version and skip every branch below: they are written against schemas this file
    // never had, and running them is how "no such column: salt" broke every fresh install.
    if (fresh) {
      await this.db.execute(MESSAGE_ID_INDEX_STATEMENT);
      await this.db.execute(MESSAGE_ORDER_INDEX_STATEMENT);
      await this.db.execute(MESSAGE_ORDER_PENDING_INDEX_STATEMENT);
      await this.db.execute(MESSAGE_ORDER_MISSING_INDEX_STATEMENT);
      await this.db.execute(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      return;
    }

    // Migration v1->v2: BLOB columns -> TEXT (base64).
    // Delete rows whose iv/salt/cipher_text are not valid base64 (stored in the old JSON
    // "[1,2,3]" format): they cannot be decrypted without the source device's private key.
    // The statement is built from the columns the table actually has, so a column dropped by a
    // later refactor cannot break a migration that predates the drop.
    if (currentVersion < 2) {
      const msgCols: any[] = await this.db.select('PRAGMA table_info(messages)');
      const purge = legacyBlobPurgeStatement(msgCols.map((c) => String(c.name)));
      if (purge) await this.db.execute(purge);
      await this.db.execute('PRAGMA user_version = 2');
    }

    if (currentVersion < 3) {
      // Encryption format changed from Argon2+ChaCha20 (WASM) to PBKDF2+AES-GCM.
      // Old rows cannot be decrypted - drop them. Messages re-fetch from server.
      await this.db.execute('DELETE FROM messages');
      await this.db.execute('PRAGMA user_version = 3');
    }

    if (currentVersion < 4) {
      // v3→v4: replace the boolean `is_ready` column with `lifecycle` (active|pending|removed).
      // Idempotent: the column is added only if missing (fresh databases already have it
      // from the CREATE TABLE above); then backfill from `is_ready` if it still exists.
      const cols: any[] = await this.db.select('PRAGMA table_info(conversations)');
      const hasLifecycle = cols.some((c) => c.name === 'lifecycle');
      const hasIsReady = cols.some((c) => c.name === 'is_ready');
      if (!hasLifecycle) {
        await this.db.execute('ALTER TABLE conversations ADD COLUMN lifecycle TEXT');
      }
      if (hasIsReady) {
        await this.db.execute(
          "UPDATE conversations SET lifecycle = CASE WHEN is_ready = 1 THEN 'active' ELSE 'pending' END WHERE lifecycle IS NULL OR lifecycle = ''"
        );
      }
      await this.db.execute('PRAGMA user_version = 4');
    }

    if (currentVersion < 5) {
      // v4→v5: PBKDF2+salt replaced by direct deviceKeyB64 AES-256-GCM.
      // All encrypted rows are dropped - messages will be re-fetched from the server
      // and re-encrypted with the device key. Conversations (plaintext) are preserved.
      await this.db.execute('DELETE FROM messages');
      await this.db.execute('DELETE FROM outbox');
      await this.db.execute('PRAGMA user_version = 5');
    }

    if (currentVersion < 6) {
      // v5->v6: read state moved off the messages and onto the conversation, as one monotone
      // instant per participant (see `$lib/utils/chat/readState`). Additive: the column is added
      // when missing, and a database that has none simply starts everyone at "has read nothing",
      // which the next reconciliation fills in. Nothing is dropped - the `readBy` arrays still
      // inside old encrypted payloads are ignored on read.
      const cols: any[] = await this.db.select('PRAGMA table_info(conversations)');
      if (!cols.some((c) => c.name === 'read_watermarks')) {
        await this.db.execute('ALTER TABLE conversations ADD COLUMN read_watermarks TEXT');
      }
      // Stamped at 6, NOT at SCHEMA_VERSION: a branch that stamps the CURRENT version claims every
      // migration written after it, so the next one never runs on the databases this one touched.
      await this.db.execute('PRAGMA user_version = 6');
    }

    if (currentVersion < 7) {
      // v6->v7: the conversation carries the shared history floor - where its history begins, as
      // every member agrees it does (see `$lib/utils/chat/historyWindow`). Additive and worth zero
      // on arrival: an absent floor reads as "history begins at the beginning", which is what every
      // conversation means today, and the merge that would raise it is `max`.
      const cols: any[] = await this.db.select('PRAGMA table_info(conversations)');
      if (!cols.some((c) => c.name === 'history_floor')) {
        await this.db.execute('ALTER TABLE conversations ADD COLUMN history_floor INTEGER');
      }
      // Stamped at 7, NOT at SCHEMA_VERSION, for the reason spelled out in the v6 branch: this
      // branch stamping the CURRENT version would claim v8 for databases it never migrated.
      await this.db.execute('PRAGMA user_version = 7');
    }

    if (currentVersion < 8) {
      // v7->v8: the `graine` table, created unconditionally by the statement above (it runs for
      // every database, fresh or not), so this branch has only to record that it happened. Purely
      // additive: nothing is dropped, because a Graine seed is the first key material the server
      // cannot re-serve, and a migration that cleared them would throw away history no peer is
      // guaranteed to still hold.
      //
      // Stamped at 8, NOT at SCHEMA_VERSION, for the reason spelled out in the v6 branch - it read
      // `SCHEMA_VERSION` while 8 WAS the current version, which is exactly how such a branch hides:
      // it is only wrong once a v9 exists, and by then it has already claimed every database it
      // touched.
      await this.db.execute('PRAGMA user_version = 8');
    }

    if (currentVersion < 9) {
      // v8->v9: `graine.distribution_epoch` - the epoch of the community's MLS distribution group
      // when this device minted the session, which is what makes "rotate when somebody leaves" a
      // decision rather than a notification (see `$lib/utils/graine/sessionManager`). Additive, and
      // NULL on every existing row: a session that predates the column is treated as minted under
      // an unknown roster and is rotated away on the next send, which costs one seed distribution
      // and is the only safe reading.
      const cols: any[] = await this.db.select('PRAGMA table_info(graine)');
      if (!cols.some((c) => c.name === 'distribution_epoch')) {
        await this.db.execute('ALTER TABLE graine ADD COLUMN distribution_epoch INTEGER');
      }
      await this.db.execute('PRAGMA user_version = 9');
    }

    if (currentVersion < 10) {
      // v9->v10: `pending_group_exits`, created unconditionally by the statement above (it runs for
      // every database, fresh or not), so this branch has only to record that it happened. Additive,
      // and EMPTY on every existing database: an exit lost to a transport failure before this table
      // existed left nothing behind, and inventing rows would be guessing at an intention no column
      // ever recorded.
      //
      // Stamped at 10, NOT at SCHEMA_VERSION, for the reason spelled out in the v6 branch.
      await this.db.execute('PRAGMA user_version = 10');
    }

    if (currentVersion < 11) {
      // v10->v11: `distribution_groups`, created unconditionally above like `pending_group_exits`,
      // so this branch only records it. EMPTY on every existing database, and safe: the community
      // loop registers each group again on the first load, which writes its row, and the frames
      // refused before that are re-fetched by the same registration.
      //
      // Stamped at 11, NOT at SCHEMA_VERSION, for the reason spelled out in the v6 branch.
      await this.db.execute('PRAGMA user_version = 11');
    }

    if (currentVersion < 12) {
      // v11->v12: the conversation carries its group photo id, so the sidebar draws it from the
      // local row at first render instead of waiting for the server's group list. Additive and
      // NULL on arrival, which reads as "no photo known yet" - the next discovery fills it.
      const cols: any[] = await this.db.select('PRAGMA table_info(conversations)');
      if (!cols.some((c) => c.name === 'image_media_id')) {
        await this.db.execute('ALTER TABLE conversations ADD COLUMN image_media_id TEXT');
      }
      // Stamped at 12, NOT at SCHEMA_VERSION, for the reason spelled out in the v6 branch.
      await this.db.execute('PRAGMA user_version = 12');
    }

    if (currentVersion < 13) {
      // v12->v13: `feed_pages`, created unconditionally above like `distribution_groups`, so this
      // branch only records it. EMPTY on every existing database: the next feed answer writes it.
      //
      // Stamped at 13, NOT at SCHEMA_VERSION, for the reason spelled out in the v6 branch.
      await this.db.execute('PRAGMA user_version = 13');
    }

    if (currentVersion < 14) {
      // v13->v14: the outbox row counts its CONSECUTIVE 5xx answers (`server_errors`), so a text the
      // server keeps failing reaches its terminal state across reloads. Additive and 0 on arrival:
      // a queued row starts a fresh run, which costs at most N more attempts.
      const cols: any[] = await this.db.select('PRAGMA table_info(outbox)');
      const add = outboxServerErrorsStatement(cols.map((c) => String(c.name)));
      if (add) await this.db.execute(add);
      // Stamped at 14, NOT at SCHEMA_VERSION, for the reason spelled out in the v6 branch.
      await this.db.execute('PRAGMA user_version = 14');
    }

    if (currentVersion < 15) {
      // v14->v15: the conversation says whether this account's seat is an invitation-link ask no
      // member has answered (`awaiting_admission`), so a never-admitted conversation reads as
      // waiting rather than established, and leaves when the server stops listing it. Additive and
      // NULL on arrival: the next discovery sets it from the server's list.
      const cols: any[] = await this.db.select('PRAGMA table_info(conversations)');
      const add = conversationAwaitingAdmissionStatement(cols.map((c) => String(c.name)));
      if (add) await this.db.execute(add);
      // Stamped at 15, NOT at SCHEMA_VERSION, for the reason spelled out in the v6 branch.
      await this.db.execute('PRAGMA user_version = 15');
    }

    if (currentVersion < 16) {
      // v15->v16: the read marks on the SERVER's clock get their own column (`readState.ts`), next
      // to the stamped ones it does not replace. Additive and NULL on arrival.
      const cols: any[] = await this.db.select('PRAGMA table_info(conversations)');
      const add = conversationServerReadWatermarksStatement(cols.map((c) => String(c.name)));
      if (add) await this.db.execute(add);
      // ...and the message rows get the key a page is read on, the same key the timeline sorts on
      // (`storedOrderAt`). It is derived from the ciphertext, so the rows already stored are keyed
      // PROVISIONALLY on their `timestamp` in one statement and derived behind the page reads
      // (`$lib/db/orderKeyDerivation`). The `timestamp` index it replaces goes.
      const messageCols: any[] = await this.db.select('PRAGMA table_info(messages)');
      for (const add of messageOrderColumnsStatements(messageCols.map((c) => String(c.name)))) {
        await this.db.execute(add);
      }
      await this.db.execute(MESSAGE_PROVISIONAL_ORDER_FILL);
      await this.db.execute(LEGACY_MESSAGE_TIME_INDEX_DROP);
      await this.db.execute(MESSAGE_ORDER_INDEX_STATEMENT);
      await this.db.execute(MESSAGE_ORDER_PENDING_INDEX_STATEMENT);
      await this.db.execute(MESSAGE_ORDER_MISSING_INDEX_STATEMENT);
      // Stamped at 16, NOT at SCHEMA_VERSION, for the reason spelled out in the v6 branch.
      await this.db.execute('PRAGMA user_version = 16');
    }

    if (currentVersion < 17) {
      // v16->v17: the conversation keeps the server's record of the group's creation (`started_at`),
      // which this backend dropped on every save while IndexedDB kept it. Additive and NULL on
      // arrival, read as unknown: the next group sweep fills it (`recordGroupStart`).
      const cols: any[] = await this.db.select('PRAGMA table_info(conversations)');
      const add = conversationStartedAtStatement(cols.map((c) => String(c.name)));
      if (add) await this.db.execute(add);
      // Stamped at 17, NOT at SCHEMA_VERSION, for the reason spelled out in the v6 branch.
      await this.db.execute('PRAGMA user_version = 17');
    }

    if (currentVersion < 18) {
      // v17->v18: `pending_mutations`, created unconditionally above like `feed_pages`. EMPTY on
      // every existing database: a mutation dropped before the table existed left nothing behind.
      // And `messages.rev`, the revision every rewrite compares (`messageRevisionStatement`):
      // additive, 0 on every existing row, no row rewritten.
      const messageCols: any[] = await this.db.select('PRAGMA table_info(messages)');
      const addRev = messageRevisionStatement(messageCols.map((c) => String(c.name)));
      if (addRev) await this.db.execute(addRev);
      //
      // Stamped at 18, NOT at SCHEMA_VERSION, for the reason spelled out in the v6 branch.
      await this.db.execute('PRAGMA user_version = 18');
    }

    if (currentVersion < 19) {
      // v18->v19: the outbox row counts its "not now" answers (`unavailable_answers`, 502/503/504),
      // so a withdrawal after a reload still knows the frame may have been stored, and the bound on
      // a text answered only "not now" holds across reloads. Additive and 0 on arrival.
      const cols: any[] = await this.db.select('PRAGMA table_info(outbox)');
      const add = outboxUnavailableAnswersStatement(cols.map((c) => String(c.name)));
      if (add) await this.db.execute(add);
      // Stamped at 19, NOT at SCHEMA_VERSION, for the reason spelled out in the v6 branch.
      await this.db.execute('PRAGMA user_version = 19');
    }

    if (currentVersion < 20) {
      // v19->v20: the conversation gains `local_read_seed`, the upgrade's one-time LOCAL read point
      // (`ConversationMeta.localReadSeed`), and every row gets it HERE, per row, from its own stored
      // messages - before `init` resolves, so before anything this boot delivers can be stored
      // (`CONVERSATION_LOCAL_READ_SEED_FILL`). Idempotent: it fills only what is still NULL.
      const cols: any[] = await this.db.select('PRAGMA table_info(conversations)');
      const add = conversationLocalReadSeedStatement(cols.map((c) => String(c.name)));
      if (add) await this.db.execute(add);
      const filled = await this.db.execute(CONVERSATION_LOCAL_READ_SEED_FILL);
      console.info(
        `[SQLITE] Migration v19->v20: local read seed written on ${filled?.rowsAffected ?? '?'} conversation(s)`
      );
      // Stamped at 20, NOT at SCHEMA_VERSION, for the reason spelled out in the v6 branch.
      await this.db.execute('PRAGMA user_version = 20');
    }

    if (currentVersion < 21) {
      // v20->v21: the conversation keeps the server time of the MLS statement that set its name
      // (`name_at`, `groupName.ts`). Additive and NULL on arrival, read as "never stated".
      const cols: any[] = await this.db.select('PRAGMA table_info(conversations)');
      const names = cols.map((c) => String(c.name));
      for (const add of [
        conversationNameAtStatement(names),
        conversationNameSyncStatement(names),
      ]) {
        if (add) await this.db.execute(add);
      }
      // Stamped at 21, NOT at SCHEMA_VERSION, for the reason spelled out in the v6 branch.
      await this.db.execute('PRAGMA user_version = 21');
    }

    if (currentVersion < 22) {
      // v21->v22: the dated name keeps its RANK (`name_from_statement`, `name_rename_at`,
      // `name_renamed_by`; `groupName.ts`). The columns themselves are added on EVERY OPEN, below.
      // Stamped at 22, NOT at SCHEMA_VERSION, for the reason spelled out in the v6 branch.
      await this.db.execute('PRAGMA user_version = 22');
    }

    // v22->v23: a stored message is keyed by its CONVERSATION and its id (`messagesTableStatement`).
    // Run on EVERY OPEN of a file that is not fresh, not only under v23: the rebuild reads what it
    // owes from the file itself (`messageRekeySteps`), so a rebuild a kill interrupted is resumed
    // here, whatever the version says, and a finished one costs two reads of the schema.
    await this.rekeyMessagesByConversation();
    if (currentVersion < 23) {
      // Stamped at 23, NOT at SCHEMA_VERSION, for the reason spelled out in the v6 branch.
      await this.db.execute('PRAGMA user_version = 23');
    }

    // EVERY OPEN, not only under v22: the rank columns are guarded by name, so this is a no-op once
    // they are there. A store an earlier head of #3888 already stamped 22 with fewer of them skipped
    // the branch above and failed every `saveConversation`, which names all three. Additive and NULL
    // on arrival: a rename's rank with no author - every name dated before this build.
    const rankColumns: any[] = await this.db.select('PRAGMA table_info(conversations)');
    for (const add of conversationNameRankStatements(rankColumns.map((c) => String(c.name)))) {
      console.info(`[SQLite] conversations rank column added: ${add.split(' ').slice(-2)[0]}`);
      await this.db.execute(add);
    }
    // EVERY OPEN too: an owed leave keeps the id of its notice (`PendingGroupExit.noticeId`).
    const exitColumns: any[] = await this.db.select('PRAGMA table_info(pending_group_exits)');
    const addExitNotice = pendingGroupExitNoticeStatement(exitColumns.map((c) => String(c.name)));
    if (addExitNotice) {
      console.info('[SQLite] pending_group_exits notice_id column added');
      await this.db.execute(addExitNotice);
    }
    // EVERY OPEN too, for the same reason: "Mes notes" says what it is on its row (`kind`).
    const addKind = conversationKindStatement(rankColumns.map((c) => String(c.name)));
    if (addKind) {
      console.info('[SQLite] conversations kind column added');
      await this.db.execute(addKind);
    }
    // EVERY OPEN too: the server's newest visible frame time, a floor under the sidebar key.
    const addServerLast = conversationServerLastMessageAtStatement(
      rankColumns.map((c) => String(c.name))
    );
    if (addServerLast) {
      console.info('[SQLite] conversations server_last_message_at column added');
      await this.db.execute(addServerLast);
    }
    // EVERY OPEN too: "a real message was ever stored" (`ConversationMeta.hasRealMessage`).
    const addHasReal = conversationHasRealMessageStatement(rankColumns.map((c) => String(c.name)));
    if (addHasReal) {
      console.info('[SQLite] conversations has_real_message column added');
      await this.db.execute(addHasReal);
    }
    // EVERY OPEN too: the instant this account was admitted by a Welcome (`ConversationMeta.admittedAt`).
    const addAdmittedAt = conversationAdmittedAtStatement(rankColumns.map((c) => String(c.name)));
    if (addAdmittedAt) {
      console.info('[SQLite] conversations admitted_at column added');
      await this.db.execute(addAdmittedAt);
    }
    // EVERY OPEN too: "this row was created as a neutral placeholder" (`ConversationMeta.neutralPlaceholder`).
    const addNeutral = conversationNeutralPlaceholderStatement(
      rankColumns.map((c) => String(c.name))
    );
    if (addNeutral) {
      console.info('[SQLite] conversations neutral_placeholder column added');
      await this.db.execute(addNeutral);
    }
    // EVERY OPEN too: the encrypted group picture's key material and date (`ConversationMeta.imageRef`).
    for (const addImage of conversationGroupImageStatements(
      rankColumns.map((c) => String(c.name))
    )) {
      console.info('[SQLite] conversations group-picture column added');
      await this.db.execute(addImage);
    }

    // EVERY OPEN, not a migration: a build older than v16 that opened this file meanwhile wrote its
    // rows with no order key (`MESSAGE_ORDER_MISSING_INDEX_STATEMENT`), and no page would reach
    // them. Re-keyed provisionally through the partial index - nothing read when there are none. The
    // same build recreated its `timestamp` page index unconditionally: dropped again, since every
    // write would otherwise keep paying for an index nothing reads.
    await this.db.execute(MESSAGE_PROVISIONAL_ORDER_FILL);
    await this.db.execute(LEGACY_MESSAGE_TIME_INDEX_DROP);
  }

  /**
   * The v23 rebuild of `messages` onto the key `(conversation_id, id)` - see `messageRekeySteps`,
   * which decides from the file what is still owed. Every row is copied, and the old table is dropped
   * only once a count proves the staging table holds each of them; a count that does not prove it
   * throws, leaving both tables for the next open.
   */
  private async rekeyMessagesByConversation(): Promise<void> {
    const info: TableInfoRow[] = await this.db.select('PRAGMA table_info(messages)');
    const staged: any[] = await this.db.select(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = $1",
      [MESSAGES_REKEY_STAGING]
    );
    const indexes: any[] = await this.db.select(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'messages' AND sql IS NOT NULL"
    );
    const state = {
      keyed: messagesKeyedByConversation(info),
      staging: staged.length > 0,
      columns: info.map((c) => String(c.name)),
      indexes: indexes.map((r) => String(r.name)),
    };
    const steps = messageRekeySteps(state);
    if (steps.swap === null) return;
    const before: any[] = await this.db.select('SELECT COUNT(*) AS n FROM messages');
    console.info(
      `[SQLite] Migration v22->v23: keying ${Number(before[0]?.n ?? 0)} message row(s) by their conversation${state.staging ? ' (resuming a rebuild a kill interrupted)' : ''}`
    );
    for (const statement of steps.copy) await this.db.execute(statement);
    const missing: any[] = await this.db.select(MESSAGES_REKEY_MISSING_COUNT);
    const unproven = Number(missing[0]?.n ?? 0);
    if (unproven !== 0) {
      console.error(
        `[SQLite] Migration v22->v23: REFUSED - ${unproven} message row(s) are not in the staging table after the copy; the old table is KEPT`
      );
      throw new MessageRekeyRefusedError(`${unproven} row(s) not copied - old table kept`);
    }
    // The swap re-proves both facts INSIDE its own transaction (`messageRekeySteps`): the count
    // above explains a refusal, the guards in the swap are what make the drop safe.
    try {
      await executeOwnTransaction(this.db, steps.swap, this.recyclePool);
    } catch (e) {
      console.error(
        `[SQLite] Migration v22->v23: the swap REFUSED or failed and rolled back - both tables are left as they were for the next open: ${String(e)}`
      );
      throw new MessageRekeyRefusedError(`swap refused: ${String(e)}`);
    }
    const after: any[] = await this.db.select('SELECT COUNT(*) AS n FROM messages');
    console.info(
      `[SQLite] Migration v22->v23: ${Number(after[0]?.n ?? 0)} message row(s) now keyed by (conversation, id)`
    );
    // The old table was set aside, not dropped: proved against the new one, restored from if it is
    // not whole, and released only then (`sqliteRetained.ts`).
    await settleRetainedTables(this.db, this.recyclePool);
  }

  // -- Conversations -------------------------------------------------------

  /** Upsert a conversation metadata row (INSERT OR REPLACE). */
  async saveConversation(conv: ConversationMeta): Promise<void> {
    try {
      await this.writeConversationRow(conv);
    } catch (e) {
      // A row the schema refuses for what it is, typed at the throw (`sqliteRefusalOf`).
      const refusal = sqliteRefusalOf(e);
      throw refusal ? new ConversationRefusedError(conv.id, refusal, e) : e;
    }
    await this.clearDeletedMark(conv);
    // What waits for this row acts now (a native mirror line naming it, `conversationStored.ts`).
    announceConversationStored(conv.id);
  }

  /** See {@link IStorage.clearStaleConversationName}: ONE conditional UPDATE, atomic by itself. */
  async clearStaleConversationName(id: string, staleText: string): Promise<boolean> {
    const result = await this.db.execute(
      "UPDATE conversations SET name = '' WHERE id = $1 AND name_at IS NULL AND TRIM(name) = $2",
      [id, staleText.trim()]
    );
    const cleared = (result?.rowsAffected ?? 0) > 0;
    console.debug(
      `[SQLite] clearStaleConversationName ${id.slice(0, 8)}...: ${cleared ? 'cleared' : 'guard refused (no row, dated, or another name)'}`
    );
    return cleared;
  }

  /** The one statement that writes a conversation row ({@link saveConversation}). */
  private async writeConversationRow(conv: ConversationMeta): Promise<void> {
    await this.db.execute(
      'INSERT OR REPLACE INTO conversations (id, name, lifecycle, updated_at, read_watermarks, history_floor, image_media_id, awaiting_admission, server_read_watermarks, started_at, local_read_seed, name_at, name_sync, name_from_statement, name_rename_at, name_renamed_by, kind, server_last_message_at, has_real_message, admitted_at, neutral_placeholder, image_ref, image_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, ' +
        CONVERSATION_LOCAL_READ_SEED_VALUE +
        ', $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)',
      [
        conv.id,
        conv.name,
        conv.lifecycle,
        conv.updatedAt,
        conv.readWatermarks ? JSON.stringify(conv.readWatermarks) : null,
        conv.historyFloor ?? null,
        conv.imageMediaId ?? null,
        conv.awaitingAdmission === true ? 1 : 0,
        conv.serverReadWatermarks ? JSON.stringify(conv.serverReadWatermarks) : null,
        conv.startedAt ?? null,
        typeof conv.localReadSeed === 'number' ? conv.localReadSeed : null,
        conv.nameAt ?? null,
        conv.nameSync ? JSON.stringify(conv.nameSync) : null,
        conv.nameFromStatement === true ? 1 : null,
        conv.nameRenameAt ?? null,
        conv.nameRenamedBy ?? null,
        conv.kind === 'self' ? 'self' : null,
        conv.serverLastMessageAt ?? null,
        conv.hasRealMessage === undefined ? null : conv.hasRealMessage ? 1 : 0,
        conv.admittedAt ?? null,
        conv.neutralPlaceholder === true ? 1 : null,
        conv.imageRef ? JSON.stringify(conv.imageRef) : null,
        conv.imageAt ?? null,
      ]
    );
  }

  /**
   * A row written for a conversation that is not `removed` ends its "deleted here" mark: the member
   * is in it again (a Welcome, a discovery, a restore). The `removed` stub the mirror recreates for
   * a reply to a deleted conversation keeps it - it is the deletion's own trace, not a return.
   */
  private async clearDeletedMark(conv: ConversationMeta): Promise<void> {
    if (conv.lifecycle === 'removed') return;
    await this.db.execute('DELETE FROM deleted_conversations WHERE conversation_id = $1', [
      conv.id,
    ]);
  }

  /** See {@link IStorage.wasConversationDeleted}. */
  async wasConversationDeleted(id: string): Promise<boolean> {
    const rows: any[] = await this.db.select(
      'SELECT 1 AS hit FROM deleted_conversations WHERE conversation_id = $1 LIMIT 1',
      [id]
    );
    return rows.length > 0;
  }

  /**
   * One row as callers see it. Shared by the list read and the single-row read so the two cannot
   * drift - a field parsed in one and passed through raw in the other is the exact shape that made
   * `readWatermarks` correct until the first restart.
   */
  private rowToMeta(r: any): ConversationMeta {
    return {
      id: r.id,
      name: r.name,
      lifecycle: normalizeConversationLifecycle(r.lifecycle, r.is_ready === 1),
      updatedAt: r.updated_at,
      readWatermarks: parseReadWatermarks(r.read_watermarks),
      serverReadWatermarks: parseReadWatermarks(r.server_read_watermarks),
      historyFloor: parseHistoryFloor(r.history_floor),
      imageMediaId:
        typeof r.image_media_id === 'string' && r.image_media_id ? r.image_media_id : null,
      // On Android the plugin returns INTEGER columns as strings.
      awaitingAdmission: Number(r.awaiting_admission) === 1,
      // INTEGER, so a string on Android too; absent or unusable reads as unknown.
      ...(Number(r.started_at) > 0 ? { startedAt: Number(r.started_at) } : {}),
      // INTEGER too; NULL (never stated) and an unusable value both read as absent.
      ...(Number(r.name_at) > 0 ? { nameAt: Number(r.name_at) } : {}),
      // The rank, read by the one rule every store applies (`nameRankFields`): INTEGER columns are
      // strings on Android; only 1 is a statement's rank, and none of it holds without a date.
      ...nameRankFields({
        ...(Number(r.name_at) > 0 ? { nameAt: Number(r.name_at) } : {}),
        ...(Number(r.name_from_statement) === 1 ? { nameFromStatement: true as const } : {}),
        ...(Number(r.name_rename_at) > 0 ? { nameRenameAt: Number(r.name_rename_at) } : {}),
        ...(typeof r.name_renamed_by === 'string' ? { nameRenamedBy: r.name_renamed_by } : {}),
      }),
      // JSON TEXT, validated on the way out: an unreadable value reads as nothing owed.
      ...nameSyncField(parseNameSync(r.name_sync, r.id)),
      // NULL is a state of its own here (no seed: a backup import or an older build), never read as 0.
      localReadSeed: parseLocalReadSeed(r.local_read_seed),
      // "Mes notes", or nothing: any other value is an ordinary conversation.
      ...(r.kind === 'self' ? { kind: 'self' as const } : {}),
      // INTEGER, a string on Android; NULL (never stated) and an unusable value both read as absent.
      ...(Number(r.server_last_message_at) > 0
        ? { serverLastMessageAt: Number(r.server_last_message_at) }
        : {}),
      // NULL is "never stated" (a legacy row), a state of its own: neither true nor false.
      ...(r.has_real_message === null || r.has_real_message === undefined
        ? {}
        : { hasRealMessage: Number(r.has_real_message) === 1 }),
      // INTEGER, a string on Android; NULL (never admitted by a Welcome here) reads as absent.
      ...(Number(r.admitted_at) > 0 ? { admittedAt: Number(r.admitted_at) } : {}),
      // INTEGER 1 or NULL: only an explicit 1 is the marker.
      ...(Number(r.neutral_placeholder) === 1 ? { neutralPlaceholder: true as const } : {}),
      // The encrypted picture's key material (JSON text, validated on the way out) and its date, only
      // together with a picture id: an orphaned key opens nothing.
      ...groupImageFields(r.image_media_id, parseImageRef(r.image_ref), Number(r.image_at)),
    };
  }

  /** Return all stored conversation metadata rows ordered most-recently-updated first. */
  async getConversations(): Promise<ConversationMeta[]> {
    const rows: any[] = await this.db.select(
      'SELECT * FROM conversations ORDER BY updated_at DESC'
    );
    return rows.map((r) => this.rowToMeta(r));
  }

  /**
   * One conversation's metadata row, or `null` when there is none.
   *
   * Exists because every caller that wanted a single conversation was reading the whole table and
   * filtering it in JS - which inside a per-group loop makes the work grow with the square of the
   * number of conversations, for a question the primary key answers directly.
   */
  async getConversation(id: string): Promise<ConversationMeta | null> {
    const rows: any[] = await this.db.select('SELECT * FROM conversations WHERE id = $1 LIMIT 1', [
      id,
    ]);
    return rows.length > 0 ? this.rowToMeta(rows[0]) : null;
  }

  /** Delete the conversation row and all of its messages (messages first to respect the foreign key). */
  async deleteConversation(id: string): Promise<void> {
    await this.deleteMessagesForConversation(id);
    await this.db.execute('DELETE FROM conversations WHERE id = $1', [id]);
    await this.db.execute(
      'INSERT OR IGNORE INTO deleted_conversations (conversation_id) VALUES ($1)',
      [id]
    );
  }

  /** Delete all messages (and the mutations awaiting them) for a conversation; the row is kept. */
  async deleteMessagesForConversation(conversationId: string): Promise<void> {
    invalidateHistoryStateKey(conversationId);
    await this.db.execute('DELETE FROM messages WHERE conversation_id = $1', [conversationId]);
    await this.db.execute('DELETE FROM pending_mutations WHERE conversation_id = $1', [
      conversationId,
    ]);
  }

  // -- Messages ------------------------------------------------------------

  /** Remove one message row by its key `(conversationId, id)`; a missing row is not an error. */
  async deleteMessage(conversationId: string, id: string): Promise<void> {
    invalidateHistoryStateKey(conversationId);
    await this.db.execute('DELETE FROM messages WHERE conversation_id = $1 AND id = $2', [
      conversationId,
      id,
    ]);
  }

  /** Encrypt and persist a single message; delegates to saveMessages. */
  async saveMessage(msg: StoredMessage, deviceKeyB64: string): Promise<void> {
    return this.saveMessages([msg], deviceKeyB64);
  }

  /** See {@link IStorage.saveMessagesIfAbsent}: `INSERT OR IGNORE`, which a held key turns into nothing. */
  async saveMessagesIfAbsent(msgs: StoredMessage[], deviceKeyB64: string): Promise<Set<string>> {
    const written = new Set<string>();
    if (msgs.length === 0) return written;
    const conversationId = singleConversationOf(msgs);
    const sealed = await Promise.all(
      msgs.map(async (msg) => ({
        msg,
        encrypted: await encryptData(toMessagePayload(msg), deviceKeyB64),
      }))
    );
    for (const batch of chunk(sealed, MESSAGE_ROWS_PER_STATEMENT)) {
      try {
        await this.db.execute(
          messageInsertSql(batch.length, 'ignore'),
          batch.flatMap((item) => [
            item.msg.id,
            item.msg.conversationId,
            item.msg.timestamp,
            uint8ToBase64(item.encrypted.iv),
            uint8ToBase64(item.encrypted.cipherText),
            storedOrderAt(item.msg),
            null,
          ])
        );
      } catch (e) {
        // One statement for the batch, so the refusal names the batch; a writer that isolates its
        // rows (`saveMessagesIfAbsentIsolated`) writes them one by one to find the row.
        throw rowRefusalOr(
          e,
          batch.length === 1 ? batch[0].msg.id : `${batch[0].msg.id} (+${batch.length - 1})`
        );
      }
      // WHICH ROWS ARE OURS: every seal draws a fresh iv, so a row holding the iv this call sealed
      // is the one it wrote, and any other was there before. One read of clear columns, no decrypt.
      const ours = new Map(batch.map((item) => [item.msg.id, uint8ToBase64(item.encrypted.iv)]));
      const placeholders = batch.map((_, i) => `$${i + 1}`).join(', ');
      const rows: Array<{ id: string; iv: string }> = await this.db.select(
        `SELECT id, iv FROM messages WHERE conversation_id = $${batch.length + 1} AND id IN (${placeholders})`,
        [...batch.map((item) => item.msg.id), conversationId]
      );
      for (const row of rows) if (ours.get(row.id) === row.iv) written.add(row.id);
    }
    if (written.size > 0) invalidateHistoryStateKey(conversationId);
    return written;
  }

  /**
   * Encrypt and persist a batch of messages wrapped in a single SQLite transaction.
   * Binary iv/cipherText are stored as base64 TEXT to avoid a Tauri SQL plugin
   * serialisation bug where BLOB bindings are read back as JSON arrays on restart.
   * No salt column - the deviceKeyB64 is imported directly as an AES-256-GCM key.
   */
  async saveMessages(msgs: StoredMessage[], deviceKeyB64: string): Promise<void> {
    // Every write through this class passes here - `saveMessage` and `updateMessage` both delegate
    // to it - so this is where the reconciliation's cached state key is dropped.
    for (const msg of msgs) invalidateHistoryStateKey(msg.conversationId);
    const encryptedMessages = await Promise.all(
      msgs.map(async (msg) => {
        const encrypted = await encryptData(toMessagePayload(msg), deviceKeyB64);
        return { msg, encrypted };
      })
    );

    // ONE STATEMENT PER BATCH, and it is not an optimisation - see `sqliteBatch.ts`. The plugin
    // pools connections, so a `BEGIN`/`COMMIT` pair issued as separate `execute` calls is not
    // guaranteed to reach the same connection: measured on device, two concurrent `BEGIN`s both
    // succeeded and a following `ROLLBACK` reported "no transaction is active". Under load that
    // failed real writes ("database is locked", "cannot start a transaction within a transaction"),
    // and a failed write here is a message the sender does not keep.
    //
    // Binary data stored as base64 TEXT: passing number[] would cause the plugin to
    // serialise as JSON "[1,2,3]" (not a BLOB), which is unreadable after restart.
    for (const batch of chunk(encryptedMessages, MESSAGE_ROWS_PER_STATEMENT)) {
      await this.db.execute(
        messageInsertSql(batch.length),
        batch.flatMap((item) => [
          item.msg.id,
          item.msg.conversationId,
          item.msg.timestamp,
          uint8ToBase64(item.encrypted.iv),
          uint8ToBase64(item.encrypted.cipherText),
          storedOrderAt(item.msg),
          // The key above is the real one: a save is never provisional.
          null,
        ])
      );
    }
  }

  /**
   * See {@link IStorage.updateMessage}: a compare-and-set on the row's revision
   * ({@link mergeMessages}), never a read, an await and a blind write. Primary-key lookups, so the
   * cost is the same in a conversation of ten messages and one of ten thousand.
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
   * The two steps a move adds to the compare-and-set. `rekeyAbsent`: ONE `UPDATE OR IGNORE ...
   * RETURNING id` re-keys every named row the destination does not hold and names exactly those -
   * one statement, atomic, the largest unit the plugin gives (`sqliteBatch.ts`) - and what is still
   * under the source afterwards is what collided.
   * `deleteIfUnchanged`: one statement per row, matching its revision and iv.
   */
  private movableRows() {
    return {
      rekeyAbsent: async (from: string, to: string, ids: readonly string[]) => {
        const moved: string[] = [];
        const collided: string[] = [];
        for (const batch of chunk([...new Set(ids)], MAX_BOUND_PARAMETERS - 2)) {
          const movePlaceholders = batch.map((_, i) => `$${i + 3}`).join(', ');
          // `RETURNING` names exactly the rows this statement re-keyed, nothing a concurrent
          // writer did: run through `select`, the plugin's call that hands rows back.
          const rekeyed: Array<{ id: string }> = await this.db.select(
            `UPDATE OR IGNORE messages SET conversation_id = $2, rev = rev + 1 WHERE conversation_id = $1 AND id IN (${movePlaceholders}) RETURNING id`,
            [from, to, ...batch]
          );
          moved.push(...rekeyed.map((r) => String(r.id)));
          // What is still under `from` held the destination's key. A row deleted since is simply
          // absent from the read that follows, and the move lets it go.
          const placeholders = batch.map((_, i) => `$${i + 2}`).join(', ');
          const still: Array<{ id: string }> = await this.db.select(
            `SELECT id FROM messages WHERE conversation_id = $1 AND id IN (${placeholders})`,
            [from, ...batch]
          );
          collided.push(...still.map((r) => String(r.id)));
        }
        return { moved, collided };
      },
      deleteIfUnchanged: async (
        conversationId: string,
        rows: ReadonlyArray<{ id: string; rev: number; stamp: string }>
      ) => {
        const deleted = new Set<string>();
        for (const { id, rev, stamp } of rows) {
          const result = await this.db.execute(
            'DELETE FROM messages WHERE conversation_id = $1 AND id = $2 AND rev = $3 AND iv = $4',
            [conversationId, id, rev, stamp]
          );
          if ((result?.rowsAffected ?? 0) > 0) deleted.add(id);
        }
        return deleted;
      },
    };
  }

  /**
   * The two halves of the compare-and-set: rows read with their revision, and one
   * `UPDATE ... WHERE conversation_id = ? AND id = ? AND rev = ?` per row - a single statement each, so nothing lands between
   * the compare and the write, whichever pooled connection runs it.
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
        const written = new Set<string>();
        for (const { msg, rev, stamp } of writes) {
          const sealed = await encryptData(toMessagePayload(msg), deviceKeyB64);
          let result: { rowsAffected?: number } | undefined;
          try {
            result = await this.db.execute(
              `UPDATE messages SET timestamp = $1, iv = $2, cipher_text = $3, order_at = $4,
                 order_pending = NULL, rev = rev + 1
               WHERE conversation_id = $7 AND id = $5 AND rev = $6 AND iv = $8`,
              [
                msg.timestamp,
                uint8ToBase64(sealed.iv),
                uint8ToBase64(sealed.cipherText),
                storedOrderAt(msg),
                msg.id,
                rev,
                conversationId,
                stamp,
              ]
            );
          } catch (e) {
            throw rowRefusalOr(e, msg.id);
          }
          if ((result?.rowsAffected ?? 0) > 0) {
            written.add(msg.id);
            invalidateHistoryStateKey(msg.conversationId);
          }
        }
        return written;
      },
    };
  }

  /**
   * The rows of `conversationId` under `ids` with their revision, opened: primary-key lookups on
   * `(conversation_id, id)`, so a row another conversation holds under the same id is never read.
   */
  private async readRows(
    conversationId: string,
    ids: readonly string[],
    deviceKeyB64: string
  ): Promise<{ rows: Map<string, RevisedRow>; unreadable: Set<string> }> {
    const out = { rows: new Map<string, RevisedRow>(), unreadable: new Set<string>() };
    const unique = [...new Set(ids)];
    for (const batch of chunk(unique, MAX_BOUND_PARAMETERS - 1)) {
      const placeholders = batch.map((_, i) => `$${i + 2}`).join(', ');
      const rows: any[] = await this.db.select(
        `SELECT * FROM messages WHERE conversation_id = $1 AND id IN (${placeholders})`,
        [conversationId, ...batch]
      );
      for (const row of rows) {
        try {
          const payload = (await decryptData(
            base64ToUint8(row.cipher_text),
            base64ToUint8(row.iv),
            deviceKeyB64
          )) as Record<string, unknown>;
          out.rows.set(row.id, {
            rev: Number(row.rev ?? 0),
            stamp: String(row.iv),
            msg: fromMessagePayload(
              {
                id: row.id,
                conversationId: row.conversation_id,
                timestamp: rowTimestampMs(row.timestamp),
              },
              payload
            ),
          });
        } catch {
          console.warn('Failed to decrypt SQLite row', row.id);
          out.unreadable.add(row.id);
        }
      }
    }
    return out;
  }

  /** See {@link IStorage.getMessageStanding}: one row by primary key, one open, nothing said. */
  async getMessageStanding(
    conversationId: string,
    id: string,
    deviceKeyB64: string
  ): Promise<MessageRowStanding> {
    const rows: any[] = await this.db.select(
      'SELECT iv, cipher_text FROM messages WHERE conversation_id = $1 AND id = $2',
      [conversationId, id]
    );
    if (rows.length === 0) return { kind: 'absent' };
    const row = rows[0];
    try {
      await decryptData(base64ToUint8(row.cipher_text), base64ToUint8(row.iv), deviceKeyB64);
    } catch (e) {
      if (e instanceof PayloadUnreadableError) return { kind: 'unreadable' };
      throw e;
    }
    return { kind: 'readable' };
  }

  /** See {@link IStorage.findMessageConversations}: one read of `idx_messages_id`, nothing opened. */
  async findMessageConversations(id: string): Promise<string[]> {
    const rows: Array<{ conversation_id: string }> = await this.db.select(
      'SELECT conversation_id FROM messages WHERE id = $1',
      [id]
    );
    return rows.map((r) => String(r.conversation_id));
  }

  /** Decrypt and return one message by its key; `null` when the row is absent or undecryptable. */
  async getMessage(
    conversationId: string,
    id: string,
    deviceKeyB64: string
  ): Promise<StoredMessage | null> {
    const rows: any[] = await this.db.select(
      'SELECT * FROM messages WHERE conversation_id = $1 AND id = $2',
      [conversationId, id]
    );
    if (rows.length === 0) return null;
    const row = rows[0];
    try {
      const payload = (await decryptData(
        base64ToUint8(row.cipher_text),
        base64ToUint8(row.iv),
        deviceKeyB64
      )) as Record<string, unknown>;
      return fromMessagePayload(
        {
          id: row.id,
          conversationId: row.conversation_id,
          timestamp: rowTimestampMs(row.timestamp),
        },
        payload
      );
    } catch {
      console.warn('Failed to decrypt SQLite row', id);
      return null;
    }
  }

  /** See {@link IStorage.getMessagesByIds}: primary-key `IN` lists, scoped to the conversation. */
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

  /** Decrypt and return all messages for `conversationId` sorted oldest-first; silently skips rows that fail decryption. */
  async getMessages(conversationId: string, deviceKeyB64: string): Promise<StoredMessage[]> {
    const rows: any[] = await this.db.select(
      'SELECT * FROM messages WHERE conversation_id = $1 ORDER BY timestamp ASC',
      [conversationId]
    );
    const results: StoredMessage[] = [];
    for (const row of rows) {
      try {
        const iv = base64ToUint8(row.iv);
        const cipherText = base64ToUint8(row.cipher_text);
        const payload = (await decryptData(cipherText, iv, deviceKeyB64)) as Record<
          string,
          unknown
        >;
        results.push(
          fromMessagePayload(
            {
              id: row.id,
              conversationId: row.conversation_id,
              timestamp: rowTimestampMs(row.timestamp),
            },
            payload
          )
        );
      } catch {
        console.warn('Failed to decrypt SQLite row', row.id);
      }
    }
    return results.sort(compareStoredOrder);
  }

  /** See {@link IStorage.getMessagesSince}: only the window's rows are decrypted. */
  async getMessagesSince(
    conversationId: string,
    since: number,
    deviceKeyB64: string,
    until?: number
  ): Promise<StoredMessage[]> {
    // The numeric window, plus every timestamp stored as text or bytes (an Android plugin or a phone
    // backup wrote some), dated by `storedTimeInWindow` - the rule IndexedDB applies to the same rows.
    const rows: any[] = await this.db.select(
      `SELECT *, typeof(timestamp) AS timestamp_type FROM messages WHERE conversation_id = $1
         AND ((timestamp >= $2 AND ($3 IS NULL OR timestamp <= $3))
              OR typeof(timestamp) IN ('text', 'blob'))`,
      [conversationId, since, until ?? null]
    );
    const results: StoredMessage[] = [];
    for (const row of rows) {
      const numeric = row.timestamp_type === 'integer' || row.timestamp_type === 'real';
      if (!numeric && storedTimeInWindow(row.timestamp, since, until) === null) continue;
      try {
        const payload = (await decryptData(
          base64ToUint8(row.cipher_text),
          base64ToUint8(row.iv),
          deviceKeyB64
        )) as Record<string, unknown>;
        results.push(
          fromMessagePayload(
            {
              id: row.id,
              conversationId: row.conversation_id,
              timestamp: rowTimestampMs(row.timestamp),
            },
            payload
          )
        );
      } catch {
        console.warn('Failed to decrypt SQLite row', row.id);
      }
    }
    return results.sort(compareStoredOrder);
  }

  // -- Mutations whose message is not here yet -----------------------------

  /**
   * See {@link IStorage.putPendingMutation}. The rank is compared by the upsert itself
   * (`ON CONFLICT ... WHERE`), so no other write can land between a read and this one. The bounds are
   * further statements, each atomic, in the order IndexedDB walks `bySenderTierAt` then its primary
   * key: a concurrent put can only make them evict more, never less.
   */
  async putPendingMutation(
    entry: PendingMutation,
    limits: PendingMutationLimits,
    deviceKeyB64: string
  ): Promise<PendingMutationWrite> {
    const { key, sealed } = await splitPendingMutation(entry, deviceKeyB64);
    const encrypted = await encryptData(sealed, deviceKeyB64);
    const iv = uint8ToBase64(encrypted.iv);
    const result = await this.db.execute(
      `INSERT INTO pending_mutations
         (conversation_id, message_tag, sender_tag, kind, slot_tag, tier, rank, at, iv, cipher_text)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (conversation_id, message_tag, sender_tag, kind, slot_tag) DO UPDATE SET
         tier = excluded.tier, rank = excluded.rank, at = excluded.at, iv = excluded.iv,
         cipher_text = excluded.cipher_text
       WHERE excluded.rank > pending_mutations.rank`,
      [
        ...pendingMutationPrimaryKey(key),
        key.tier,
        key.rank,
        key.at,
        iv,
        uint8ToBase64(encrypted.cipherText),
      ]
    );
    if ((result?.rowsAffected ?? 0) === 0) return { written: false, kept: false, evicted: 0 };
    let evicted = await this.evictLowestPending(
      key.conversationId,
      key.senderTag,
      `(SELECT COUNT(*) FROM pending_mutations WHERE conversation_id = $1 AND sender_tag = $2) - $3`,
      limits.perSender
    );
    // The conversation bound: while over it, the sender holding the most (smallest tag on a tie)
    // loses its lowest entry. One entry over per put in the steady state, so one round.
    for (;;) {
      const over: Array<{ n: number }> = await this.db.select(
        'SELECT COUNT(*) AS n FROM pending_mutations WHERE conversation_id = $1',
        [key.conversationId]
      );
      if (Number(over[0]?.n ?? 0) <= limits.perConversation) break;
      const largest: Array<{ sender_tag: string }> = await this.db.select(
        `SELECT sender_tag, COUNT(*) AS n FROM pending_mutations WHERE conversation_id = $1
         GROUP BY sender_tag ORDER BY n DESC, sender_tag ASC LIMIT 1`,
        [key.conversationId]
      );
      if (largest.length === 0) break;
      const removed = await this.evictLowestPending(
        key.conversationId,
        largest[0].sender_tag,
        '1',
        0
      );
      if (removed === 0) break;
      evicted += removed;
    }
    const still: any[] = await this.db.select(
      `SELECT iv FROM pending_mutations WHERE ${PENDING_KEY_WHERE}`,
      pendingMutationPrimaryKey(key)
    );
    return { written: true, kept: still[0]?.iv === iv, evicted };
  }

  /**
   * Deletes one sender's lowest entries - reactions first, oldest frame first, ties by key - as
   * many as `countSql` says (`$3` bound to `bound`). Resolves with how many went.
   */
  private async evictLowestPending(
    conversationId: string,
    senderTag: string,
    countSql: string,
    bound: number
  ): Promise<number> {
    const result = await this.db.execute(
      `DELETE FROM pending_mutations WHERE rowid IN (
         SELECT rowid FROM pending_mutations WHERE conversation_id = $1 AND sender_tag = $2
         ORDER BY tier ASC, at ASC, message_tag ASC, sender_tag ASC, kind ASC, slot_tag ASC
         LIMIT max(0, ${countSql}))`,
      countSql.includes('$3') ? [conversationId, senderTag, bound] : [conversationId, senderTag]
    );
    return result?.rowsAffected ?? 0;
  }

  /**
   * See {@link IStorage.getPendingMutations}: a primary-key prefix per message (`message_tag IN`),
   * then the entries that did not open removed - each only while it still holds the bytes read.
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
    for (const batch of chunk(tags, MAX_BOUND_PARAMETERS - 1)) {
      const placeholders = batch.map((_, i) => `$${i + 2}`).join(', ');
      const rows: any[] = await this.db.select(
        `SELECT * FROM pending_mutations WHERE conversation_id = $1 AND message_tag IN (${placeholders})`,
        [conversationId, ...batch]
      );
      for (const row of rows) {
        const entry = await openPendingRow(row, deviceKeyB64);
        if (entry) {
          out.entries.push(entry);
          continue;
        }
        let opens = true;
        try {
          await decryptData(base64ToUint8(row.cipher_text), base64ToUint8(row.iv), deviceKeyB64);
        } catch (e) {
          if (!(e instanceof PayloadUnreadableError)) throw e;
          opens = false;
        }
        if (opens) {
          console.error('[DB] a pending mutation row this code never writes - not applied');
          continue;
        }
        const removed = await this.db.execute(
          `DELETE FROM pending_mutations WHERE ${PENDING_KEY_WHERE} AND cipher_text = $6`,
          [...pendingRowKey(row), row.cipher_text]
        );
        out.removedUnreadable += removed?.rowsAffected ?? 0;
      }
    }
    return out;
  }

  /**
   * See {@link IStorage.getPendingMutationsOf}: every row of the conversation, opened; one that does
   * not open is left as it is - it may be under another key (a reseal in flight).
   */
  async getPendingMutationsOf(
    conversationId: string,
    deviceKeyB64: string
  ): Promise<PendingMutationRead> {
    const rows: any[] = await this.db.select(
      'SELECT * FROM pending_mutations WHERE conversation_id = $1',
      [conversationId]
    );
    const out: PendingMutationRead = { entries: [], removedUnreadable: 0 };
    for (const row of rows) {
      const entry = await openPendingRow(row, deviceKeyB64);
      if (entry) out.entries.push(entry);
    }
    return out;
  }

  /** See {@link IStorage.deletePendingMutations}: each removed only at the rank it was read at. */
  async deletePendingMutations(
    entries: readonly PendingMutation[],
    deviceKeyB64: string
  ): Promise<void> {
    for (const entry of entries) {
      const tags = await pendingMutationTags(entry, deviceKeyB64);
      await this.db.execute(
        `DELETE FROM pending_mutations WHERE ${PENDING_KEY_WHERE} AND rank = $6`,
        [
          ...pendingMutationPrimaryKey({
            conversationId: entry.conversationId,
            kind: entry.kind,
            ...tags,
          }),
          entry.rank,
        ]
      );
    }
  }

  /**
   * See {@link IStorage.resealPendingMutations}. Each entry is written under the new key FIRST, then
   * its old row removed only while it still holds the bytes read: an interruption between the two
   * leaves both, and the next run moves the old one again onto the same key, where the rank
   * comparison makes the second write a no-op.
   */
  async resealPendingMutations(
    oldDeviceKeyB64: string,
    newDeviceKeyB64: string
  ): Promise<PendingMutationReseal> {
    const report: PendingMutationReseal = { resealed: 0, alreadyNew: 0, unreadable: 0 };
    if (oldDeviceKeyB64 === newDeviceKeyB64) return report;
    const rows: any[] = await this.db.select('SELECT * FROM pending_mutations');
    for (const row of rows) {
      const entry = await openPendingRow(row, oldDeviceKeyB64);
      if (!entry) {
        if (await openPendingRow(row, newDeviceKeyB64)) report.alreadyNew++;
        else report.unreadable++;
        continue;
      }
      const { key, sealed } = await splitPendingMutation(entry, newDeviceKeyB64);
      const encrypted = await encryptData(sealed, newDeviceKeyB64);
      await this.db.execute(
        `INSERT INTO pending_mutations
           (conversation_id, message_tag, sender_tag, kind, slot_tag, tier, rank, at, iv, cipher_text)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (conversation_id, message_tag, sender_tag, kind, slot_tag) DO UPDATE SET
           tier = excluded.tier, rank = excluded.rank, at = excluded.at, iv = excluded.iv,
           cipher_text = excluded.cipher_text
         WHERE excluded.rank > pending_mutations.rank`,
        [
          ...pendingMutationPrimaryKey(key as PendingMutationRowKey),
          key.tier,
          key.rank,
          key.at,
          uint8ToBase64(encrypted.iv),
          uint8ToBase64(encrypted.cipherText),
        ]
      );
      const removed = await this.db.execute(
        `DELETE FROM pending_mutations WHERE ${PENDING_KEY_WHERE} AND cipher_text = $6`,
        [...pendingRowKey(row), row.cipher_text]
      );
      if ((removed?.rowsAffected ?? 0) > 0) report.resealed++;
    }
    return report;
  }

  /** See {@link IStorage.messageStoreIncarnation}. */
  async messageStoreIncarnation(): Promise<string | null> {
    const rows: Array<{ value: string }> = await this.db.select(STORE_INCARNATION_READ_STATEMENT);
    return rows[0]?.value ?? null;
  }

  /** Rows held for `conversationId`, counted on `idx_messages_conv` - nothing is decrypted. */
  async countMessages(conversationId: string): Promise<number> {
    const rows: Array<{ n: number }> = await this.db.select(
      'SELECT COUNT(*) AS n FROM messages WHERE conversation_id = $1',
      [conversationId]
    );
    return Number(rows[0]?.n ?? 0);
  }

  /**
   * See {@link IStorage.getMessageConversationIds}. A RANGE on `idx_messages_conv`, so SQLite
   * searches the index instead of scanning it (`EXPLAIN QUERY PLAN`: SEARCH, not SCAN), and compares
   * the prefix exactly - never as a `LIKE` pattern, where `_` and `%` are wildcards. The upper bound
   * is the prefix followed by the highest code point: no id that starts with the prefix sorts above it.
   */
  async getMessageConversationIds(prefix: string): Promise<string[]> {
    const rows: Array<{ conversation_id: string }> = await this.db.select(
      'SELECT DISTINCT conversation_id FROM messages WHERE conversation_id >= $1 AND conversation_id < $1 || char(1114111)',
      [prefix]
    );
    return rows.map((r) => String(r.conversation_id));
  }

  /**
   * Decrypt and return a paginated slice of messages using a server-side LIMIT clause, on the ORDER
   * KEY (`order_at`, {@link storedOrderAt}) with ties broken by id: the newest `limit` rows, or those
   * strictly below `before` on that pair for "load older", handed back oldest first
   * ({@link compareStoredOrder}), each with its {@link PageKey}. Every statement is answered by
   * `idx_messages_conv_order` with no sort step.
   *
   * NEVER WAITS FOR A DERIVATION ON A FIRST PAGE. Rows still keyed provisionally on their `sentAt`
   * are paged with that key, and their derivation starts behind the read ({@link orderKeysDerived}):
   * the cost of a first page is the page, whatever the conversation holds. A `before` read while the
   * conversation was provisional waits for the derivation (the reader is scrolling, off the first
   * paint), then also returns every row at or above `before`: a row whose real key rose past the
   * boundary is in neither page otherwise.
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
          `[STORE] load-older of ${conversationId.slice(0, 8)} read over provisional keys - the derivation failed: ${String(e)}`
        );
      }
      provisional = await provisionalNow();
    } else if (provisional) {
      this.orderKeyDerivations.startInBackground(conversationId, derive);
    }

    let rows: any[];
    if (before === undefined) {
      rows = await this.db.select(
        'SELECT * FROM messages WHERE conversation_id = $1 ORDER BY order_at DESC, id DESC LIMIT $2',
        [conversationId, limit]
      );
    } else {
      rows = await this.db.select(
        'SELECT * FROM messages WHERE conversation_id = $1 AND (order_at, id) < ($2, $3) ORDER BY order_at DESC, id DESC LIMIT $4',
        [conversationId, before.orderAt, before.id, limit]
      );
      if (before.provisional) {
        const above: any[] = await this.db.select(
          'SELECT * FROM messages WHERE conversation_id = $1 AND (order_at, id) >= ($2, $3) ORDER BY order_at DESC, id DESC',
          [conversationId, before.orderAt, before.id]
        );
        appendLog(
          `[STORE] load-older of ${conversationId.slice(0, 8)} below a provisional boundary - ${above.length} row(s) above it re-read`
        );
        rows = [...above, ...rows];
      }
    }

    const results: StoredMessage[] = [];
    let readPending = false;
    for (const row of rows) {
      try {
        const iv = base64ToUint8(row.iv);
        const cipherText = base64ToUint8(row.cipher_text);
        const payload = (await decryptData(cipherText, iv, deviceKeyB64)) as Record<
          string,
          unknown
        >;
        const msg = fromMessagePayload(
          {
            id: row.id,
            conversationId: row.conversation_id,
            timestamp: rowTimestampMs(row.timestamp),
          },
          payload
        );
        msg.pageKey = { orderAt: rowTimestampMs(row.order_at), id: String(row.id), provisional };
        results.push(msg);
        if (Number(row.order_pending) === 1) readPending = true;
      } catch {
        console.warn('Failed to decrypt SQLite row', row.id);
      }
    }
    // A deferred row that decrypts now re-arms the conversation (`OrderKeyDerivations.readableAgain`).
    if (readPending) this.orderKeyDerivations.readableAgain(conversationId, results, derive);
    return results.sort(compareStoredOrder);
  }

  /** Whether `conversationId` still holds a row keyed provisionally - one probe of the partial index. */
  private async hasProvisionalOrderKeys(conversationId: string): Promise<boolean> {
    const rows: any[] = await this.db.select(
      'SELECT 1 AS p FROM messages WHERE conversation_id = $1 AND order_pending = 1 LIMIT 1',
      [conversationId]
    );
    return rows.length > 0;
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
   * One run of `$lib/db/orderKeyDerivation` over this table: the pending rows read through
   * `idx_messages_order_pending` by id, the keys written in statements that touch only rows still
   * pending ({@link orderAtFillStatement}).
   */
  private deriveOrderKeys(
    conversationId: string,
    deviceKeyB64: string
  ): Promise<OrderKeyDerivation> {
    return deriveOrderKeysInChunks(conversationId, deviceKeyB64, {
      readChunk: async (after, limit) => {
        const rows: any[] = await this.db.select(
          'SELECT id, timestamp, iv, cipher_text FROM messages WHERE conversation_id = $1 AND order_pending = 1 AND id > $2 ORDER BY id LIMIT $3',
          [conversationId, after ?? '', limit]
        );
        return rows.map((row) => ({
          id: String(row.id),
          timestamp: rowTimestampMs(row.timestamp),
          iv: base64ToUint8(row.iv),
          cipherText: base64ToUint8(row.cipher_text),
        }));
      },
      writeChunk: async (keyed) => {
        invalidateHistoryStateKey(conversationId);
        for (const batch of chunk([...keyed], ORDER_AT_FILL_ROWS_PER_STATEMENT)) {
          const { sql, params } = orderAtFillStatement(conversationId, batch);
          await this.db.execute(sql, params);
        }
      },
    });
  }

  // -- Backup helpers ------------------------------------------------------

  /** Return all raw encrypted rows for backup export, decoding base64 columns back to Uint8Array. */
  async getAllEncryptedRows(): Promise<EncryptedMessageRow[]> {
    const rows: any[] = await this.db.select('SELECT * FROM messages');
    return rows.map((row) => ({
      id: row.id,
      conversationId: row.conversation_id,
      // Read like every other row of this table: on Android the plugin returns INTEGER columns as
      // strings, and a backup that carried one wrote a string timestamp into the browser's store.
      timestamp: rowTimestampMs(row.timestamp),
      iv: base64ToUint8(row.iv),
      cipherText: base64ToUint8(row.cipher_text),
    }));
  }

  /** Non-destructive insert: write the conversation only if no row with this id already exists. */
  async mergeConversation(conv: ConversationMeta): Promise<void> {
    // INSERT OR IGNORE: only insert if no row with this id already exists.
    await this.db.execute(
      // An imported row keeps the seed state it was exported with; one from before the column is
      // NULL and covers nothing: only the v20 migration writes a seed, and no load seeds a row.
      'INSERT OR IGNORE INTO conversations (id, name, lifecycle, updated_at, read_watermarks, history_floor, image_media_id, awaiting_admission, server_read_watermarks, started_at, local_read_seed, name_at, name_sync, name_from_statement, name_rename_at, name_renamed_by, kind, server_last_message_at, has_real_message, admitted_at, neutral_placeholder, image_ref, image_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)',
      [
        conv.id,
        conv.name,
        conv.lifecycle,
        conv.updatedAt,
        conv.readWatermarks ? JSON.stringify(conv.readWatermarks) : null,
        conv.historyFloor ?? null,
        conv.imageMediaId ?? null,
        conv.awaitingAdmission === true ? 1 : 0,
        conv.serverReadWatermarks ? JSON.stringify(conv.serverReadWatermarks) : null,
        conv.startedAt ?? null,
        typeof conv.localReadSeed === 'number' ? conv.localReadSeed : null,
        conv.nameAt ?? null,
        conv.nameSync ? JSON.stringify(conv.nameSync) : null,
        conv.nameFromStatement === true ? 1 : null,
        conv.nameRenameAt ?? null,
        conv.nameRenamedBy ?? null,
        conv.kind === 'self' ? 'self' : null,
        conv.serverLastMessageAt ?? null,
        conv.hasRealMessage === undefined ? null : conv.hasRealMessage ? 1 : 0,
        conv.admittedAt ?? null,
        conv.neutralPlaceholder === true ? 1 : null,
        conv.imageRef ? JSON.stringify(conv.imageRef) : null,
        conv.imageAt ?? null,
      ]
    );
    await this.clearDeletedMark(conv);
    announceConversationStored(conv.id);
  }

  /** Non-destructive insert: write the encrypted row only if no row with this id already exists. */
  async importEncryptedRow(row: EncryptedMessageRow): Promise<void> {
    invalidateHistoryStateKey(row.conversationId);
    this.orderKeyDerivations.rearm(row.conversationId);
    // INSERT OR IGNORE: skip rows that already exist on this device so that
    // messages received after the backup was taken are never overwritten. The row is ciphertext, so
    // its order key is PROVISIONAL - its `timestamp`, flagged - and the next page read of its
    // conversation derives the real one (`$lib/db/orderKeyDerivation`).
    const timestamp = rowTimestampMs(row.timestamp);
    await this.db.execute(
      'INSERT OR IGNORE INTO messages (id, conversation_id, timestamp, iv, cipher_text, order_at, order_pending) VALUES ($1, $2, $3, $4, $5, $3, 1)',
      [row.id, row.conversationId, timestamp, uint8ToBase64(row.iv), uint8ToBase64(row.cipherText)]
    );
  }

  // -- Garbage Collection --------------------------------------------------

  /** Delete messages older than `maxAgeMs` milliseconds (this device's window, `deviceWindowMs()`, unless a caller names another) using a single DELETE statement; returns the number of affected rows. */
  async deleteOldMessages(maxAgeMs: number = deviceWindowMs()): Promise<number> {
    appendLog(`[GC] deleteOldMessages maxAgeMs=${maxAgeMs}`);
    // Age-based, so it cannot name the conversations it touched: everything goes.
    invalidateAllHistoryStateKeys();
    const cutoff = Date.now() - maxAgeMs;
    const result = await this.db.execute('DELETE FROM messages WHERE timestamp < $1', [cutoff]);
    // The mutations whose frame predates the cutoff wait for a message older still (see IStorage).
    await this.db.execute('DELETE FROM pending_mutations WHERE at < $1', [cutoff]);
    return result?.rowsAffected ?? 0;
  }

  // -- Outbox --------------------------------------------------------------

  /** Decrypt one outbox row into an entry, or null if it cannot be decrypted. */
  private async decodeOutboxRow(row: any, deviceKeyB64: string): Promise<OutboxEntry | null> {
    try {
      const iv = base64ToUint8(row.iv);
      const cipherText = base64ToUint8(row.cipher_text);
      const payload = await decryptData(cipherText, iv, deviceKeyB64);
      return decodeOutboxEntry(this.outboxClearOf(row), payload);
    } catch {
      console.warn('Failed to decrypt outbox row', row.id);
      return null;
    }
  }

  /** The clear columns of an outbox row. */
  private outboxClearOf(row: any): OutboxClearColumns {
    return {
      id: row.id,
      conversationId: row.conversation_id,
      sentAt: rowTimestampMs(row.sent_at),
      kind: row.kind,
      status: row.status,
      attempts: typeof row.attempts === 'number' ? row.attempts : 0,
      lastAttemptAt: row.last_attempt_at ?? undefined,
      nextAttemptAt: row.next_attempt_at ?? undefined,
      serverErrors: typeof row.server_errors === 'number' ? row.server_errors : undefined,
      unavailableAnswers:
        typeof row.unavailable_answers === 'number' ? row.unavailable_answers : undefined,
      createdAt: rowTimestampMs(row.created_at),
    };
  }

  /** Encrypt the sensitive payload and upsert a queued outbound message. */
  /**
   * The message and the entry that will send it - THE ENTRY FIRST, because here they cannot be one.
   *
   * IndexedDB gives this pair a real two-store transaction. SQLite, as reached through
   * `tauri-plugin-sql`, does not: the plugin pools connections, so a `BEGIN`/`COMMIT` issued as
   * separate `execute` calls can land on three different ones (measured on device 2026-08-11, see
   * `sqliteBatch.ts`) - a statement is the largest unit of atomicity available, and two tables need
   * two statements.
   *
   * So the choice is not whether a tear can happen but WHICH HALF SURVIVES it, and the two are not
   * equally bad. Entry without message: the flush sends it, the peer receives the message, and what
   * is missing is the sender's own echo. Message without entry: nothing is ever sent, nothing
   * retries, nothing reports, and the author keeps a message no one else will ever have (TAB-5,
   * 2026-09-05). The first is recoverable in the only direction that matters, so the entry is
   * written first and the message second.
   *
   * **AND THE TEAR IS REPORTED AS WHAT IT IS.** A message write that fails after the entry landed
   * throws {@link OutboxEntryWrittenAloneError}: the caller must not write the entry a second time
   * (a second blob in its slot) nor give the file back for another send (a duplicate) - the queue
   * already owns it (review of #2874, M2). A failure of the entry write throws as it comes: nothing
   * is on disk.
   */
  async saveMessageWithOutboxEntry(
    msg: StoredMessage,
    entry: OutboxEntry,
    deviceKeyB64: string
  ): Promise<void> {
    await this.saveOutboxEntry(entry, deviceKeyB64);
    try {
      await this.saveMessages([msg], deviceKeyB64);
    } catch (e) {
      console.error(
        `[DB] ${msg.id.slice(0, 8)}… outbox entry written, its message row NOT - the queue sends it, the echo is missing:`,
        e
      );
      throw new OutboxEntryWrittenAloneError(msg.id, e);
    }
  }

  /**
   * Upsert a queued entry. An attachment's bytes go to the blob store FIRST and the row, holding
   * only the blob's key, SECOND - so a row without its blob is a typed failure at flush time and a
   * blob without its row is garbage {@link sweepOutboxBlobs} removes.
   */
  async saveOutboxEntry(entry: OutboxEntry, deviceKeyB64: string): Promise<void> {
    await writeOutboxWithBlob(this.blobs, entry, async (blobKeyB64) => {
      await this.db.execute(
        outboxInsertSql(1),
        await this.outboxRowParams(entry, blobKeyB64, deviceKeyB64)
      );
    });
  }

  /**
   * See {@link IStorage.saveReelTake}. The take and its sends are ONE `INSERT` (the plugin's largest
   * atomic unit), so no kill leaves one without the other; the messages follow in a second write,
   * the entries first as for a single send (`saveMessageWithOutboxEntry`).
   */
  async saveReelTake(
    take: OutboxEntry,
    sends: Array<{ entry: OutboxEntry; message: StoredMessage }>,
    deviceKeyB64: string
  ): Promise<void> {
    const rows = 1 + sends.length;
    // NEVER SPLIT: two statements would be two transactions, and the point is one.
    if (rows > OUTBOX_ROWS_PER_STATEMENT) {
      throw new Error(`a reel take with ${sends.length} sends does not fit one outbox statement`);
    }
    await writeOutboxWithBlob(this.blobs, take, async (blobKeyB64) => {
      const params = [
        ...(await this.outboxRowParams(take, blobKeyB64, deviceKeyB64)),
        ...(
          await Promise.all(
            sends.map((s) => this.outboxRowParams(s.entry, undefined, deviceKeyB64))
          )
        ).flat(),
      ];
      await this.db.execute(outboxInsertSql(rows), params);
    });
    try {
      await this.saveMessages(
        sends.map((s) => s.message),
        deviceKeyB64
      );
    } catch (e) {
      console.error(
        `[DB] reel take ${take.id.slice(0, 8)}… and its ${sends.length} send(s) written, their messages NOT - the queue sends them, the echoes are missing:`,
        e
      );
      throw new OutboxEntryWrittenAloneError(take.id, e);
    }
  }

  /** The `OUTBOX_COLUMNS` parameters of one outbox row, its payload sealed under the device key. */
  private async outboxRowParams(
    entry: OutboxEntry,
    blob: OutboxBlobRef | undefined,
    deviceKeyB64: string
  ): Promise<unknown[]> {
    const encrypted = await encryptData(encodeOutboxSensitive(entry, blob), deviceKeyB64);
    const c = outboxClearColumns(entry);
    return [
      c.id,
      c.conversationId,
      c.sentAt,
      c.kind,
      c.status,
      c.attempts,
      c.lastAttemptAt ?? null,
      c.nextAttemptAt ?? null,
      c.serverErrors ?? 0,
      c.unavailableAnswers ?? 0,
      c.createdAt,
      uint8ToBase64(encrypted.iv),
      uint8ToBase64(encrypted.cipherText),
    ];
  }

  /** Decrypt and return queued entries targeting `conversationId`, sorted by `sentAt`. */
  async getOutboxEntriesForConversation(
    conversationId: string,
    deviceKeyB64: string
  ): Promise<OutboxEntry[]> {
    const rows: any[] = await this.db.select(
      'SELECT * FROM outbox WHERE conversation_id = $1 ORDER BY sent_at ASC',
      [conversationId]
    );
    const out: OutboxEntry[] = [];
    for (const row of rows) {
      const entry = await this.decodeOutboxRow(row, deviceKeyB64);
      if (entry) out.push(entry);
    }
    return out;
  }

  /**
   * The queue as the flusher reads it - several times per flush. A media row comes back with its
   * clear columns ONLY: its ciphertext column is not even selected, so the file neither crosses the
   * SQL bridge nor is decrypted until {@link getOutboxEntry} is asked for that one entry.
   */
  async getOutboxQueue(deviceKeyB64: string): Promise<OutboxEntry[]> {
    const rows: any[] = await this.db.select(
      `SELECT id, conversation_id, sent_at, kind, status, attempts, last_attempt_at, next_attempt_at, server_errors, unavailable_answers, created_at,
         CASE WHEN kind = 'media' THEN NULL ELSE iv END AS iv,
         CASE WHEN kind = 'media' THEN NULL ELSE cipher_text END AS cipher_text
       FROM outbox WHERE conversation_id <> $1 ORDER BY sent_at ASC, id ASC`,
      // A SENT-TAKE RECORD IS NOT QUEUED WORK (RC-13): no flush decrypts, drives or counts it.
      [REEL_TAKE_RECORDS]
    );
    const out: OutboxEntry[] = [];
    for (const row of rows) {
      const entry =
        row.kind === 'media'
          ? decodeOutboxEntry(this.outboxClearOf(row), undefined)
          : await this.decodeOutboxRow(row, deviceKeyB64);
      if (entry) out.push(entry);
    }
    return out;
  }

  /** See {@link IStorage.getReelTakeRecords}: the records the queue read leaves out. */
  async getReelTakeRecords(deviceKeyB64: string): Promise<OutboxEntry[]> {
    const rows: any[] = await this.db.select(
      'SELECT * FROM outbox WHERE conversation_id = $1 ORDER BY sent_at ASC, id ASC',
      [REEL_TAKE_RECORDS]
    );
    const out: OutboxEntry[] = [];
    for (const row of rows) {
      const entry = await this.decodeOutboxRow(row, deviceKeyB64);
      if (entry) out.push(entry);
    }
    return out;
  }

  /** One entry with its full payload, or null when not queued. Throws {@link OutboxPayloadUnreadableError}. */
  async getOutboxEntry(
    id: string,
    deviceKeyB64: string,
    opts?: { withFile?: boolean }
  ): Promise<OutboxEntry | null> {
    const rows: any[] = await this.db.select('SELECT * FROM outbox WHERE id = $1', [id]);
    if (rows.length === 0) return null;
    const row = rows[0];
    let entry: OutboxEntry;
    try {
      const payload = await decryptData(
        base64ToUint8(row.cipher_text),
        base64ToUint8(row.iv),
        deviceKeyB64
      );
      entry = decodeOutboxEntry(this.outboxClearOf(row), payload);
    } catch (e) {
      throw new OutboxPayloadUnreadableError(id, e);
    }
    if (opts?.withFile === false) return entry;
    return attachOutboxBlob(this.blobs, entry, async () => {
      const again: any[] = await this.db.select('SELECT id FROM outbox WHERE id = $1', [id]);
      return again.length > 0;
    });
  }

  /**
   * Read-modify-write: merge `patch` into the stored entry and re-encrypt. No-op if absent - and
   * still a no-op when the row is deleted between the read and the write (see the write below).
   */
  async updateOutboxEntry(
    id: string,
    patch: Partial<OutboxEntry>,
    deviceKeyB64: string
  ): Promise<void> {
    if (isOutboxClearPatch(patch)) {
      // A retry only moves the clear scheduling columns. Decoding the row and writing it back
      // re-encrypts the whole payload - file bytes included - for a change that never touches it:
      // measured on a Pixel 6a (2026-10-10), the renderer swung from 160 MB to 1.4 GB and the
      // INSERT took 1.5 s on EVERY backoff of one queued media entry.
      await this.db.execute(
        `UPDATE outbox SET status = COALESCE($2, status), attempts = COALESCE($3, attempts),
           last_attempt_at = COALESCE($4, last_attempt_at), next_attempt_at = COALESCE($5, next_attempt_at),
           server_errors = COALESCE($6, server_errors),
           unavailable_answers = COALESCE($7, unavailable_answers)
         WHERE id = $1`,
        [
          id,
          patch.status ?? null,
          patch.attempts ?? null,
          patch.lastAttemptAt ?? null,
          patch.nextAttemptAt ?? null,
          patch.serverErrors ?? null,
          patch.unavailableAnswers ?? null,
        ]
      );
      return;
    }
    const rows: any[] = await this.db.select('SELECT * FROM outbox WHERE id = $1', [id]);
    if (rows.length === 0) return;
    const entry = await this.decodeOutboxRow(rows[0], deviceKeyB64);
    if (!entry) return;
    // The row read above is the small one: a blob-format row carries a key, not the file, so the
    // post-upload patch (uploadedRef, fileBytes dropped) rewrites ~1 KB and never the attachment.
    const merged = mergeOutboxEntry(entry, patch);
    // AN UPDATE, NEVER AN `INSERT OR REPLACE`: a row deleted while this merge was decrypting (a
    // withdrawal, a send) stays deleted - the replace would put it back, and the flusher would then
    // send a message the member withdrew. One statement: the existence check and the write are one.
    let gone = false;
    await writeOutboxWithBlob(this.blobs, merged, async (blobKeyB64) => {
      const res = await this.db.execute(
        OUTBOX_UPDATE_ROW_SQL,
        await this.outboxRowParams(merged, blobKeyB64, deviceKeyB64)
      );
      gone = res.rowsAffected === 0;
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
    const rows: any[] = await this.db.select('SELECT conversation_id FROM outbox WHERE id = $1', [
      id,
    ]);
    return rows.length > 0 ? String(rows[0].conversation_id) : null;
  }

  /**
   * See {@link IStorage.moveOutboxEntries}: ONE `UPDATE ... RETURNING`, so the move is all-or-nothing
   * and the ids returned are exactly the rows THIS statement re-addressed (a row enqueued or moved
   * by another writer between a read and a write cannot be named wrongly). Ordered after, by
   * `(sent_at, id)`, which the statement does not promise.
   */
  async moveOutboxEntries(fromId: string, toId: string): Promise<string[]> {
    if (fromId === toId) return [];
    const rows: any[] = await this.db.select(
      'UPDATE outbox SET conversation_id = $2, next_attempt_at = 0 WHERE conversation_id = $1 RETURNING id, sent_at',
      [fromId, toId]
    );
    return rows
      .map((r) => ({ id: String(r.id), sentAt: Number(r.sent_at) }))
      .sort((a, b) => a.sentAt - b.sentAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((r) => r.id);
  }

  /** See {@link IStorage.recordOwedRekey}: one row per old group. */
  async recordOwedRekey(fromId: string, toId: string): Promise<void> {
    if (!fromId || !toId || fromId === toId) return;
    await this.db.execute(
      `INSERT INTO owed_rekeys (from_id, to_id, attempts) VALUES ($1, $2, 0)
       ON CONFLICT(from_id) DO UPDATE SET
         to_id = excluded.to_id,
         attempts = CASE WHEN owed_rekeys.to_id = excluded.to_id THEN owed_rekeys.attempts ELSE 0 END`,
      [fromId, toId]
    );
  }

  /** See {@link IStorage.getOwedRekeys}. */
  async getOwedRekeys(): Promise<OwedRekey[]> {
    const rows: any[] = await this.db.select(
      'SELECT from_id, to_id, attempts FROM owed_rekeys ORDER BY from_id'
    );
    return rows.map((r) => ({
      fromId: String(r.from_id),
      toId: String(r.to_id),
      attempts: Number(r.attempts),
    }));
  }

  /** See {@link IStorage.bumpOwedRekeyAttempts}: ONE statement, so concurrent passes both count. */
  async bumpOwedRekeyAttempts(fromId: string): Promise<number> {
    const rows: any[] = await this.db.select(
      'UPDATE owed_rekeys SET attempts = attempts + 1 WHERE from_id = $1 RETURNING attempts',
      [fromId]
    );
    return rows.length > 0 ? Number(rows[0].attempts) : 0;
  }

  /** See {@link IStorage.settleOwedRekey}. */
  async settleOwedRekey(fromId: string, toId: string): Promise<boolean> {
    const rows: any[] = await this.db.select(
      'DELETE FROM owed_rekeys WHERE from_id = $1 AND to_id = $2 RETURNING from_id',
      [fromId, toId]
    );
    return rows.length > 0;
  }

  /**
   * Remove a queued entry (after a confirmed send or a permanent failure), and its blob. The row
   * goes first: a kill between the two leaves a blob with no row, which the boot sweep removes.
   */
  async deleteOutboxEntry(id: string): Promise<void> {
    // The kind only decides whether a blob may exist, so its read must never be what fails a
    // cancel: unreadable, the blob is deleted anyway (absent is success).
    let kind: string | undefined = 'unknown';
    try {
      const rows: any[] = await this.db.select('SELECT kind FROM outbox WHERE id = $1', [id]);
      kind = rows[0]?.kind;
    } catch (e) {
      appendLog(
        `[DB] outbox ${id}: kind not readable before delete, blob deleted too: ${String(e)}`
      );
    }
    await this.db.execute('DELETE FROM outbox WHERE id = $1', [id]);
    if (outboxKindHoldsBlob(kind) || kind === 'unknown')
      await deleteOutboxBlobQuietly(this.blobs, id);
  }

  /** See {@link IStorage.sweepOutboxBlobs}. */
  async sweepOutboxBlobs(): Promise<number> {
    const removed = await this.blobs.sweep(
      async () => {
        const rows: any[] = await this.db.select('SELECT id FROM outbox');
        return rows.map((r) => String(r.id));
      },
      Date.now(),
      () => heldSalonAttachmentIds(this.userId)
    );
    return removed.length;
  }

  // -- Pending group exits -------------------------------------------------

  /** Record that this device owes the server an exit for `entry.groupId`. */
  async savePendingGroupExit(entry: PendingGroupExit): Promise<void> {
    await this.db.execute(
      'INSERT OR REPLACE INTO pending_group_exits (group_id, kind, requested_at, notice_id) VALUES ($1, $2, $3, $4)',
      [entry.groupId, entry.kind, entry.requestedAt, entry.noticeId ?? null]
    );
  }

  /** Every exit still owed, oldest first. */
  async getPendingGroupExits(): Promise<PendingGroupExit[]> {
    const rows: any[] = await this.db.select(
      'SELECT * FROM pending_group_exits ORDER BY requested_at ASC'
    );
    // `kind` is narrowed rather than cast: the column is TEXT, so a row written by a future version
    // (or by hand) can hold a verb this build has no call for, and running the WRONG exit is worse
    // than leaving the row alone. Anything unrecognised is skipped, which keeps the row for a build
    // that does know it.
    return rows
      .filter((r) => isPendingGroupExitKind(r.kind))
      .map((r) => ({
        groupId: String(r.group_id),
        kind: r.kind as PendingGroupExit['kind'],
        requestedAt: Number(r.requested_at) || 0,
        ...(r.notice_id ? { noticeId: String(r.notice_id) } : {}),
      }));
  }

  /** Forget the exit owed for `groupId`. A groupId that names nothing is not an error. */
  async deletePendingGroupExit(groupId: string): Promise<void> {
    await this.db.execute('DELETE FROM pending_group_exits WHERE group_id = $1', [groupId]);
  }

  // -- Key-distribution groups -------------------------------------------

  /** Record that `entry.groupId` is the key-distribution group of `entry`'s scope. */
  async saveDistributionGroup(entry: StoredDistributionGroup): Promise<void> {
    await this.db.execute(
      'INSERT OR REPLACE INTO distribution_groups (group_id, workspace_id, channel_id) VALUES ($1, $2, $3)',
      [entry.groupId, entry.workspaceId, entry.channelId]
    );
  }

  /** Every key-distribution group recorded. */
  async getDistributionGroups(): Promise<StoredDistributionGroup[]> {
    const rows: any[] = await this.db.select('SELECT * FROM distribution_groups');
    return rows.map((r) => ({
      groupId: String(r.group_id),
      workspaceId: String(r.workspace_id),
      channelId: r.channel_id == null ? null : String(r.channel_id),
    }));
  }

  /** Forget `groupId`'s row. A groupId that names nothing is not an error. */
  async deleteDistributionGroup(groupId: string): Promise<void> {
    await this.db.execute('DELETE FROM distribution_groups WHERE group_id = $1', [groupId]);
  }

  // -- Graine sessions -----------------------------------------------------

  /** The clear columns of a `graine` row, named as callers know them. */
  private graineRowColumns(row: any): GraineClearColumns {
    return {
      sessionId: String(row.session_id),
      workspaceId: String(row.workspace_id),
      channelId: String(row.channel_id),
      senderId: String(row.sender_id),
      firstIndex: storedFirstIndex(row.first_index),
      createdAt: rowTimestampMs(row.created_at),
      sentCount: row.sent_count ?? undefined,
      distributionEpoch: row.distribution_epoch ?? undefined,
    };
  }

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
        const payload = await decryptData(
          base64ToUint8(row.cipher_text),
          base64ToUint8(row.iv),
          deviceKeyB64
        );
        out.push(decodeGraineSession(this.graineRowColumns(row), payload));
      } catch {
        console.warn('[GRAINE] failed to decrypt session seed', row.session_id);
      }
    }
    return out.sort(byNewestSession);
  }

  /** Encrypt the seed and upsert the session. See {@link IStorage.saveGraineSession}. */
  async saveGraineSession(
    session: StoredGraineSession,
    deviceKeyB64: string,
    onlyWhile?: () => boolean,
    sentCountWas?: number,
    expect?: GraineWriteExpectation
  ): Promise<void> {
    const encrypted = await encryptData(encodeGraineSensitive(session), deviceKeyB64);
    if (onlyWhile && !onlyWhile()) {
      throw new StoreWriteRefusedError(`the Graine session ${session.sessionId}`);
    }
    const c = graineClearColumns(session);
    if (sentCountWas !== undefined) {
      await this.swapGraineSession(c, encrypted, sentCountWas);
      return;
    }
    if (expect !== undefined) {
      await this.writeReceivedGraineSession(c, encrypted, expect);
      return;
    }
    await this.db.execute(
      `INSERT OR REPLACE INTO graine
         (session_id, workspace_id, channel_id, sender_id, first_index, created_at, sent_count, distribution_epoch, iv, cipher_text)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        c.sessionId,
        c.workspaceId,
        c.channelId,
        c.senderId,
        c.firstIndex,
        c.createdAt,
        c.sentCount ?? null,
        c.distributionEpoch ?? null,
        uint8ToBase64(encrypted.iv),
        uint8ToBase64(encrypted.cipherText),
      ]
    );
  }

  /**
   * The compare-and-swap half of {@link saveGraineSession}: ONE statement, so it lands only while
   * the row still carries `sentCountWas`; a missing row or a moved count is refused, nothing written.
   */
  private async swapGraineSession(
    c: GraineClearColumns,
    encrypted: { iv: Uint8Array; cipherText: Uint8Array },
    sentCountWas: number
  ): Promise<void> {
    const result = await this.db.execute(
      `UPDATE graine SET workspace_id = $2, channel_id = $3, sender_id = $4, first_index = $5,
         created_at = $6, sent_count = $7, distribution_epoch = $8, iv = $9, cipher_text = $10
       WHERE session_id = $1 AND sent_count = $11`,
      [
        c.sessionId,
        c.workspaceId,
        c.channelId,
        c.senderId,
        c.firstIndex,
        c.createdAt,
        c.sentCount ?? null,
        c.distributionEpoch ?? null,
        uint8ToBase64(encrypted.iv),
        uint8ToBase64(encrypted.cipherText),
        sentCountWas,
      ]
    );
    if ((result?.rowsAffected ?? 0) > 0) return;
    const rows: any[] = await this.db.select(
      'SELECT sent_count FROM graine WHERE session_id = $1',
      [c.sessionId]
    );
    // AT A LEVEL THAT ACCUSES: another writer moved this session's count between the reservation's
    // read and its write. Refused, so no index is handed out a second time.
    console.error(
      `[GRAINE] session ${c.sessionId} not written: its count moved from ${sentCountWas} to ${rows[0]?.sent_count ?? 'none'} since it was read - another writer reserved on it`
    );
    throw new StoreWriteRefusedError(`the Graine session ${c.sessionId}`);
  }

  /**
   * The received-session half of {@link saveGraineSession}: ONE statement, so it lands only while
   * the row is what the caller read. Anything else is refused, nothing written, judged by
   * `graineWriteRefusal` - the same judgement IndexedDB makes in its transaction.
   *
   * - `absent` (a first save): `INSERT ... ON CONFLICT DO UPDATE SET session_id = session_id
   *   RETURNING`, whose answer is the STATEMENT's own: the row it inserted (its own IV) or the row it
   *   met (another IV - the conflict proven, and that row's floor named, with no read-back to race a
   *   purge). The update on conflict changes nothing. No row back at all is a statement the driver
   *   dropped: {@link StoreWriteUnconfirmedError}, never a refusal to re-run on.
   * - `unreadable`: `UPDATE ... WHERE iv = $n` - or, for a row with no IV (null, empty or not text,
   *   as `sealedIvB64` reads it), `WHERE iv IS NULL OR iv = '' OR typeof(iv) <> 'text'`; the first
   *   replacement gives it one, so a second is refused.
   * - `floor`: `UPDATE ... WHERE sent_count IS NULL AND first_index = $n`.
   *
   * An UPDATE's refusal is READ BACK, never assumed from `rowsAffected`. A row that still matches
   * after a statement that changed nothing is either a count the driver did not report, or a race
   * the store cannot tell from one: the row purged under the statement and re-admitted at exactly the
   * floor it was read at before the read-back. Neither may be re-run on (the first could repeat for
   * ever), so both are {@link StoreWriteUnconfirmedError}, said at `error` naming both.
   */
  private async writeReceivedGraineSession(
    c: GraineClearColumns,
    encrypted: { iv: Uint8Array; cipherText: Uint8Array },
    expect: GraineWriteExpectation
  ): Promise<void> {
    const ivB64 = uint8ToBase64(encrypted.iv);
    const values = [
      c.sessionId,
      c.workspaceId,
      c.channelId,
      c.senderId,
      c.firstIndex,
      c.createdAt,
      c.sentCount ?? null,
      c.distributionEpoch ?? null,
      ivB64,
      uint8ToBase64(encrypted.cipherText),
    ];
    if (expect.kind === 'absent') {
      const answered: any[] = await this.db.select(
        `INSERT INTO graine
           (session_id, workspace_id, channel_id, sender_id, first_index, created_at, sent_count, distribution_epoch, iv, cipher_text)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT(session_id) DO UPDATE SET session_id = session_id
         RETURNING first_index, sent_count, iv`,
        values
      );
      const met = answered?.[0];
      if (met === undefined) {
        console.error(
          `[GRAINE] session ${c.sessionId}: its first save answered no row - neither the one it inserted nor the one it met - so the driver dropped the statement; neither made nor refused`
        );
        throw new StoreWriteUnconfirmedError(`the Graine session ${c.sessionId}`);
      }
      if (sealedIvB64(met.iv) === ivB64) return;
      // The conflict, PROVEN by the statement: another writer stored the session first. Not logged
      // here; the reason rides on the type, and the caller says it once.
      throw new StoreWriteRefusedError(
        `the Graine session ${c.sessionId}`,
        alreadyHeldRefusal({ firstIndex: met.first_index })
      );
    }
    const update = `UPDATE graine SET workspace_id = $2, channel_id = $3, sender_id = $4, first_index = $5,
         created_at = $6, sent_count = $7, distribution_epoch = $8, iv = $9, cipher_text = $10`;
    const result =
      expect.kind === 'unreadable'
        ? expect.ivWas === null
          ? await this.db.execute(
              // "No IV" exactly as `sealedIvB64` reads this column: null, empty, or not text.
              `${update} WHERE session_id = $1 AND (iv IS NULL OR iv = '' OR typeof(iv) <> 'text')`,
              values
            )
          : await this.db.execute(`${update} WHERE session_id = $1 AND iv = $11`, [
              ...values,
              expect.ivWas,
            ])
        : await this.db.execute(
            `${update} WHERE session_id = $1 AND sent_count IS NULL AND first_index = $11`,
            [...values, expect.floorWas]
          );
    if ((result?.rowsAffected ?? 0) > 0) return;
    const rows: any[] = await this.db.select(
      'SELECT first_index, sent_count, iv FROM graine WHERE session_id = $1',
      [c.sessionId]
    );
    const held = rows[0]
      ? { firstIndex: rows[0].first_index, sentCount: rows[0].sent_count, iv: rows[0].iv }
      : undefined;
    const why = graineWriteRefusal(expect, held);
    if (why === null) {
      console.error(
        `[GRAINE] session ${c.sessionId}: the write changed no row (rowsAffected ${String(result?.rowsAffected)}), yet the row still matches what it was written under - neither made nor refused: a driver fault, or a purge and re-admission in between`
      );
      throw new StoreWriteUnconfirmedError(`the Graine session ${c.sessionId}`);
    }
    // Not logged here: another copy of the same seed was stored first. The reason rides on the
    // type, and the caller says it once, with what it does next.
    throw new StoreWriteRefusedError(`the Graine session ${c.sessionId}`, why);
  }

  /** Every session known for a channel, newest first. See {@link IStorage.getGraineSessions}. */
  async getGraineSessions(channelId: string, deviceKeyB64: string): Promise<StoredGraineSession[]> {
    const rows: any[] = await this.db.select('SELECT * FROM graine WHERE channel_id = $1', [
      channelId,
    ]);
    return this.decodeGraineRows(rows, deviceKeyB64);
  }

  /** One session by id, or null. See {@link IStorage.getGraineSession}. */
  async getGraineSession(
    sessionId: string,
    deviceKeyB64: string
  ): Promise<StoredGraineSession | null> {
    const rows: any[] = await this.db.select('SELECT * FROM graine WHERE session_id = $1', [
      sessionId,
    ]);
    if (rows.length === 0) return null;
    const decoded = await this.decodeGraineRows(rows, deviceKeyB64);
    return decoded[0] ?? null;
  }

  /** One session by id, an unreadable row told from no row. See {@link IStorage.readGraineSession}. */
  async readGraineSession(sessionId: string, deviceKeyB64: string): Promise<GraineSessionRead> {
    const rows: any[] = await this.db.select('SELECT * FROM graine WHERE session_id = $1', [
      sessionId,
    ]);
    const row = rows[0];
    if (!row) return { kind: 'absent' };
    const ivB64 = sealedIvB64(row.iv);
    // No IV, nothing to decrypt: corrupt, and as unreadable as a tag that does not verify.
    if (ivB64 === null) return { kind: 'unreadable', ivB64 };
    let payload: unknown;
    try {
      payload = await decryptData(
        base64ToUint8(row.cipher_text),
        base64ToUint8(ivB64),
        deviceKeyB64
      );
    } catch (e) {
      // ONLY the permanent answer: anything else may pass, and `unreadable` lets a write replace
      // the row. Rethrown as it is.
      if (e instanceof PayloadUnreadableError) return { kind: 'unreadable', ivB64 };
      throw e;
    }
    return { kind: 'held', session: decodeGraineSession(this.graineRowColumns(row), payload) };
  }

  /** Every session of a community, newest first. See {@link IStorage.getGraineSessionsForWorkspace}. */
  async getGraineSessionsForWorkspace(
    workspaceId: string,
    deviceKeyB64: string
  ): Promise<StoredGraineSession[]> {
    const rows: any[] = await this.db.select('SELECT * FROM graine WHERE workspace_id = $1', [
      workspaceId,
    ]);
    return this.decodeGraineRows(rows, deviceKeyB64);
  }

  /** A community's session rows, decryptable or not. See {@link IStorage.countGraineSessionsForWorkspace}. */
  async countGraineSessionsForWorkspace(workspaceId: string): Promise<number> {
    const rows: { n: number }[] = await this.db.select(
      'SELECT COUNT(*) AS n FROM graine WHERE workspace_id = $1',
      [workspaceId]
    );
    return Number(rows[0]?.n ?? 0);
  }

  /** Erase a community's seeds and report how many. See {@link IStorage.deleteGraineSessionsForWorkspace}. */
  async deleteGraineSessionsForWorkspace(workspaceId: string): Promise<number> {
    const rows: any[] = await this.db.select(
      'SELECT session_id FROM graine WHERE workspace_id = $1',
      [workspaceId]
    );
    await this.db.execute('DELETE FROM graine WHERE workspace_id = $1', [workspaceId]);
    return rows.length;
  }

  /** Drop the named sessions and report how many went. See {@link IStorage.deleteGraineSessions}. */
  async deleteGraineSessions(sessionIds: readonly string[]): Promise<number> {
    if (sessionIds.length === 0) return 0;
    const placeholders = sessionIds.map((_, i) => `$${i + 1}`).join(', ');
    const params = [...sessionIds];
    // Counted from what is really there, not from the length of the list: an id naming nothing is
    // an allowed request, and reporting it as a drop would overstate every sweep.
    const rows: { session_id: string }[] = await this.db.select(
      `SELECT session_id FROM graine WHERE session_id IN (${placeholders})`,
      params
    );
    await this.db.execute(`DELETE FROM graine WHERE session_id IN (${placeholders})`, params);
    return rows.length;
  }

  /** Every row, seeds still sealed, for a backup. See {@link IStorage.getAllEncryptedGraineRows}. */
  async getAllEncryptedGraineRows(): Promise<EncryptedGraineRow[]> {
    const rows: any[] = await this.db.select('SELECT * FROM graine');
    return rows.map((row) =>
      toEncryptedGraineRow(this.graineRowColumns(row), {
        iv: base64ToUint8(row.iv),
        cipherText: base64ToUint8(row.cipher_text),
      })
    );
  }

  /** Non-destructive restore of one row. See {@link IStorage.importEncryptedGraineRow}. */
  async importEncryptedGraineRow(row: EncryptedGraineRow): Promise<void> {
    // A row with no IV is corruption, and is refused at the door rather than stored to be met later.
    if (sealedIvB64(row.iv) === null) {
      throw new StoreWriteRefusedError(`the Graine session ${row.sessionId}`, 'it carries no IV');
    }
    await this.db.execute(
      `INSERT OR IGNORE INTO graine
         (session_id, workspace_id, channel_id, sender_id, first_index, created_at, sent_count, distribution_epoch, iv, cipher_text)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        row.sessionId,
        row.workspaceId,
        row.channelId,
        row.senderId,
        row.firstIndex,
        row.createdAt,
        row.sentCount ?? null,
        row.distributionEpoch ?? null,
        uint8ToBase64(row.iv),
        uint8ToBase64(row.cipherText),
      ]
    );
  }

  // -- Device key change ---------------------------------------------------

  /** See {@link IStorage.getSealedPayloads}. A message row carries its conversation, half its key. */
  async getSealedPayloads(store: SealedStore): Promise<SealedPayload[]> {
    const { table, key } = sealedStoreTable(store);
    const scope = store === 'messages' ? ', conversation_id' : '';
    const rows: any[] = await this.db.select(
      `SELECT ${key} AS id, iv, cipher_text${scope} FROM ${table}`
    );
    return rows.map((row) => ({
      id: row.id,
      ...(store === 'messages' ? { conversationId: String(row.conversation_id) } : {}),
      iv: base64ToUint8(row.iv),
      cipherText: base64ToUint8(row.cipher_text),
    }));
  }

  /**
   * See {@link IStorage.swapSealedPayloads}. One statement per batch (`sealedSwapStatement`): each
   * statement is atomic, the whole is not, and that is safe here because every swap is a
   * compare-and-swap - a batch that never ran leaves its rows under the old key, where the next
   * re-seal finds them.
   */
  async swapSealedPayloads(
    store: SealedStore,
    swaps: readonly SealedPayloadSwap[]
  ): Promise<number> {
    if (swaps.length === 0) return 0;
    // A message write must drop the reconciliation's cached state key (see IStorage).
    if (store === 'messages') invalidateAllHistoryStateKeys();
    let swapped = 0;
    for (const batch of chunk(swaps, SEALED_SWAP_ROWS_PER_STATEMENT)) {
      const { sql, params } = sealedSwapStatement(
        store,
        batch.map((s) => ({
          id: s.id,
          ...(s.conversationId !== undefined ? { conversationId: s.conversationId } : {}),
          expected: uint8ToBase64(s.expected),
          iv: uint8ToBase64(s.iv),
          cipherText: uint8ToBase64(s.cipherText),
        }))
      );
      const result = await this.db.execute(sql, params);
      swapped += result?.rowsAffected ?? 0;
    }
    return swapped;
  }

  // -- Stored feed pages ---------------------------------------------------

  /** Seal and replace one stored feed page. See {@link IStorage.saveFeedPage}. */
  async saveFeedPage(key: string, payload: unknown, deviceKeyB64: string): Promise<void> {
    const encrypted = await encryptData(payload, deviceKeyB64);
    await this.db.execute(
      'INSERT OR REPLACE INTO feed_pages (feed_key, iv, cipher_text) VALUES ($1, $2, $3)',
      [key, uint8ToBase64(encrypted.iv), uint8ToBase64(encrypted.cipherText)]
    );
  }

  /** One stored feed page, opened, or `null`. See {@link IStorage.getFeedPage}. */
  async getFeedPage(key: string, deviceKeyB64: string): Promise<unknown> {
    const rows: any[] = await this.db.select(
      'SELECT iv, cipher_text FROM feed_pages WHERE feed_key = $1',
      [key]
    );
    const row = rows[0];
    if (!row) return null;
    try {
      return await decryptData(base64ToUint8(row.cipher_text), base64ToUint8(row.iv), deviceKeyB64);
    } catch (error) {
      throw new FeedPageUnreadableError(key, { cause: error });
    }
  }

  /** Delete every stored feed page. See {@link IStorage.deleteFeedPages}. */
  async deleteFeedPages(keyPrefix?: string): Promise<number> {
    // `substr`, not `LIKE`: a prefix is literal text, never a pattern.
    const where = keyPrefix === undefined ? '' : ' WHERE substr(feed_key, 1, length($1)) = $1';
    const args = keyPrefix === undefined ? [] : [keyPrefix];
    const rows: Array<{ n: number | string }> = await this.db.select(
      `SELECT COUNT(*) AS n FROM feed_pages${where}`,
      args
    );
    await this.db.execute(`DELETE FROM feed_pages${where}`, args);
    return Number(rows[0]?.n ?? 0);
  }

  /** Delete one stored feed page. See {@link IStorage.deleteFeedPage}. */
  async deleteFeedPage(key: string): Promise<number> {
    const rows: Array<{ n: number | string }> = await this.db.select(
      'SELECT COUNT(*) AS n FROM feed_pages WHERE feed_key = $1',
      [key]
    );
    await this.db.execute('DELETE FROM feed_pages WHERE feed_key = $1', [key]);
    return Number(rows[0]?.n ?? 0);
  }

  // -- Misc ----------------------------------------------------------------

  /**
   * Delete every row from the messages, conversations, outbox, graine, owed-exit, distribution,
   * feed-page, pending-mutation and deleted-conversation tables, then the outbox blob store (account reset / testing). Rejects with
   * `OutboxBlobClearError` when only the blob store failed - every table is empty by then.
   */
  async clear(): Promise<void> {
    invalidateAllHistoryStateKeys();
    await this.db.execute('DELETE FROM messages');
    await this.db.execute('DELETE FROM conversations');
    await this.db.execute('DELETE FROM outbox');
    await this.db.execute('DELETE FROM graine');
    // See the IndexedDB twin: an account reset takes the owed exits with it, because a drain firing
    // afterwards would act on a decision taken by an account that is no longer here.
    await this.db.execute('DELETE FROM pending_group_exits');
    // The seeds go with the reset, so the classification that routes to them goes too.
    await this.db.execute('DELETE FROM distribution_groups');
    // A copy of the feed is the account's content too; a reset leaves none of it behind.
    await this.db.execute('DELETE FROM feed_pages');
    // A mutation waiting for a message of the account goes with the account.
    await this.db.execute('DELETE FROM pending_mutations');
    // So do the conversations it deleted: a mark left behind would fail the next account's shade
    // reply to a conversation it shares with this one, before that conversation's row is written.
    await this.db.execute('DELETE FROM deleted_conversations');
    await this.db.execute('DELETE FROM owed_rekeys');
    // LAST, and only once every row above is gone: a separate database that may refuse to open
    // must not be able to skip the deletes of the seeds (see `clearOutboxBlobsLast`).
    await clearOutboxBlobsLast(this.blobs);
  }
}
