/**
 * WHETHER A FAILED ROW WRITE CAN EVER LAND - decided by a TYPE raised at the throw, never by a
 * message, and never by a name read off whatever reached the writer (rows before ratchet, reviews of
 * #3851).
 *
 * A row shown and not stored is KEPT: its frame's ack is withheld and every checkpoint is refused
 * until a later hold stores it (`useMessaging`, `unstoredRowWrites`). That is right for a failure a
 * retry can pass - a full disk (`QuotaExceededError`), an aborted or inactive transaction, a store
 * closing under a reload, a device key not loaded yet - and wrong for a row the store refuses for
 * WHAT IT IS: IndexedDB raises `DataError` for a key it cannot take and `DataCloneError` for a value
 * it cannot clone, SYNCHRONOUSLY from the `add`/`put` of that row. Such a row fails the same way at
 * every retry and after every reload (the frame is decrypted again and produces the same row), so
 * keeping it would stall the device for good: no checkpoint, so no commit and no join.
 *
 * CLASSIFIED AT THE THROW: the store wraps the refusal of ONE row's request into a
 * {@link RowRefusedError} (`IndexedDbStorage.saveMessagesIfAbsent`, the message merge). A `DataError`
 * from anywhere else is NOT that - `crypto.subtle.importKey` raises one for an empty device key, which
 * sign-in paths hand the store on purpose (second review of #3851): read by name, it would have
 * dropped every row of the page as poison and acknowledged their frames. So only the type decides.
 *
 * ANYTHING ELSE IS TRANSIENT, deliberately: withholding costs a re-listing and a refused checkpoint,
 * acking past a row a retry could have stored costs the message.
 * See docs/wiki/frontend/modules/chat.md#a-poison-row-is-dropped-not-kept-2026-11-19.
 */
import type { IStorage, StoredMessage, StoredMessageMerge } from './types';
import { reportRowHealth } from '$lib/mls-client/rowHealthReport';

/** What a failed row write is: a row the store will never take, or a failure a retry may pass. */
export type RowWriteFailureClass = 'poison' | 'transient';

/**
 * The refusals a store raises for the row ITSELF: IndexedDB's `DOMException` names for a key or a
 * value it cannot take, and the SQLite result codes for a value the schema refuses
 * ({@link sqliteRefusalOf}) - a constraint, a type mismatch, a value too big.
 */
const POISON_NAMES: ReadonlySet<string> = new Set([
  'DataError',
  'DataCloneError',
  'SQLITE_CONSTRAINT',
  'SQLITE_MISMATCH',
  'SQLITE_TOOBIG',
]);

/**
 * SQLite's primary result codes that refuse a row for what it is, by name. CONSTRAINT is read as the
 * row's own fault because this schema declares no FOREIGN KEY (`sqliteMigrations.ts` removed the last
 * one): a future foreign key would raise the same primary code for a row written BEFORE its parent -
 * an ordering a retry can pass - and be misclassified as poison here. Add one, and split
 * `SQLITE_CONSTRAINT_FOREIGNKEY` (extended code 787) out of this map first.
 */
const SQLITE_ROW_REFUSALS: ReadonlyMap<number, string> = new Map([
  [18, 'SQLITE_TOOBIG'],
  [19, 'SQLITE_CONSTRAINT'],
  [20, 'SQLITE_MISMATCH'],
]);

/**
 * THE SQLITE REFUSAL OF A ROW, read where the native store throws (`SqliteStorage`): the SQL plugin
 * rejects with its error rendered as text, and the only structured fact in it is the SQLite RESULT
 * CODE it carries (`(code: 1299) ...`, sqlx's rendering of the extended code). That number - never
 * the prose after it - is read here, once, at the store, and turned into a type
 * ({@link RowRefusedError}, {@link ConversationRefusedError}): its primary code (the low byte) names
 * a constraint, a type mismatch or a value too big, which the same row raises at every retry and
 * after every reload. Any other failure - busy, locked, full, an I/O error, no code at all - is
 * `null`: transient, so kept.
 */
export function sqliteRefusalOf(e: unknown): string | null {
  // The plugin's rendering of sqlx's `SqliteError`: `write!(f, "(code: {}) {}", self.code, ...)`
  // in sqlx-sqlite's `error.rs`, the code being `sqlite3_extended_errcode`.
  const code = /\(code: (\d+)\)/.exec(String(e))?.[1];
  if (code === undefined) return null;
  return SQLITE_ROW_REFUSALS.get(Number(code) & 0xff) ?? null;
}

/**
 * The store refused ONE message row's request (`add`/`put` threw synchronously): raised by the store
 * at that request, carrying the row and the refusal's `DOMException` name - the only evidence
 * {@link classifyRowWriteFailure} reads.
 */
export class RowRefusedError extends Error {
  /**
   * The refusal's name: the `DOMException` name (`DataError`, `DataCloneError`, ...), the SQLite
   * refusal the store read ({@link sqliteRefusalOf}), or `unknown`.
   */
  readonly domName: string;
  constructor(
    readonly rowId: string,
    cause: unknown,
    refusal?: string
  ) {
    const name = (cause as { name?: unknown } | null)?.name;
    super(`the store refused the row ${String(rowId).slice(0, 8)}: ${String(cause)}`, { cause });
    this.name = 'RowRefusedError';
    this.domName = refusal ?? (typeof name === 'string' ? name : 'unknown');
  }
}

/**
 * The store refused a CONVERSATION row for what it is (a value its schema or its clone cannot
 * take): raised at the write by the store, and only for a refusal that is one of the row refusals
 * above - the same row is refused at every retry, so a writer that keeps it would refuse every
 * checkpoint for good. A writer drops it at ERROR; anything else a conversation write throws is
 * transient.
 */
export class ConversationRefusedError extends Error {
  constructor(
    readonly conversationId: string,
    readonly refusal: string,
    cause: unknown
  ) {
    super(`the store refused the conversation row ${conversationId.slice(0, 8)} (${refusal})`, {
      cause,
    });
    this.name = 'ConversationRefusedError';
  }
}

/** Whether `name` is a refusal of the row itself ({@link POISON_NAMES}). */
export function isRowRefusal(name: string): boolean {
  return POISON_NAMES.has(name);
}

/**
 * Classifies a failed row write: POISON only for a {@link RowRefusedError} whose refusal is one of
 * {@link POISON_NAMES}; everything else - a bare `DOMException` of any name included - is transient.
 */
export function classifyRowWriteFailure(e: unknown): RowWriteFailureClass {
  return e instanceof RowRefusedError && POISON_NAMES.has(e.domName) ? 'poison' : 'transient';
}

/** What {@link writeRowsIsolatingRefused} could not write, by class. */
export interface IsolatedRowFailures<R> {
  /** Rows the store refused for what they are: never written, at any retry. */
  poison: Array<{ row: R; cause: unknown }>;
  /** Rows whose write failed in a way a retry may pass. */
  transient: Array<{ row: R; cause: unknown }>;
}

/**
 * Writes `rows` ONE BY ONE, once each, and sorts what failed by its class - how a write refused for
 * ONE row it holds (the store aborts it whole) stores every other row. One pass, no retry loop: it
 * terminates. The ONE isolation every writer of a batch uses (`useMessaging.writeOrKeep`,
 * {@link saveMessagesIfAbsentIsolated}).
 */
export async function writeRowsIsolatingRefused<R>(
  rows: readonly R[],
  writeOne: (row: R) => Promise<void>
): Promise<IsolatedRowFailures<R>> {
  const failures: IsolatedRowFailures<R> = { poison: [], transient: [] };
  for (const row of rows) {
    try {
      await writeOne(row);
    } catch (cause) {
      failures[classifyRowWriteFailure(cause)].push({ row, cause });
    }
  }
  return failures;
}

/**
 * `saveMessagesIfAbsent` for a writer that hands over a whole PAGE and keeps nothing itself - the
 * archive replay, a re-key's rows only memory held (third review of #3851). The store aborts a write
 * whole when it refuses one row, so a single poison row used to cost the page: here the write is
 * isolated row by row ({@link writeRowsIsolatingRefused}), the poison rows said at ERROR and left
 * out, the rest stored. A transient failure is thrown as before - the caller's own answer to it.
 * Resolves the ids written.
 */
export async function saveMessagesIfAbsentIsolated(
  storage: Pick<IStorage, 'saveMessagesIfAbsent'>,
  rows: StoredMessage[],
  deviceKeyB64: string,
  writer: string
): Promise<Set<string>> {
  try {
    return await storage.saveMessagesIfAbsent(rows, deviceKeyB64);
  } catch (e) {
    if (classifyRowWriteFailure(e) !== 'poison') throw e;
    console.warn(
      `[DB] ${writer}: a write of ${rows.length} row(s) was refused for a row it holds - writing them one by one to find it`
    );
    const written = new Set<string>();
    const { poison, transient } = await writeRowsIsolatingRefused(rows, async (row) => {
      for (const id of await storage.saveMessagesIfAbsent([row], deviceKeyB64)) written.add(id);
    });
    sayPoisonRows(
      poison.map(({ row, cause }) => ({ id: row.id, cause })),
      writer
    );
    if (transient.length > 0) throw transient[0].cause;
    return written;
  }
}

/**
 * Says the poison rows a page writer dropped - one ERROR each, they are lost from this device - and
 * reports them to the server once per refusal name (`[ROW_HEALTH]`, never one request per row).
 */
function sayPoisonRows(
  poison: ReadonlyArray<{ id: string; cause: unknown }>,
  writer: string
): void {
  const byName = new Map<string, number>();
  for (const { id, cause } of poison) {
    const name = cause instanceof RowRefusedError ? cause.domName : 'unknown';
    byName.set(name, (byName.get(name) ?? 0) + 1);
    console.error(
      `[DB] POISON ROW ${String(id).slice(0, 8)} (${writer}): the store refused it for what it is (${name}) - not written; the rest of the page is`,
      cause
    );
  }
  for (const [errorName, count] of byName)
    reportRowHealth({ kind: 'poison-row', count, errorName });
}

/** What {@link mergeMessagesIsolated} settled: the rows merged, and the poison rows dropped. */
export interface IsolatedMerge {
  /** The ids the store wrote (`mergeMessages`: a row absent or unreadable is not among them). */
  merged: Set<string>;
  /** The ids the store refused for what they are: said at ERROR, never merged at any retry. */
  dropped: Set<string>;
}

/**
 * `mergeMessages` for a writer that keeps nothing itself, under the same rule as
 * {@link saveMessagesIfAbsentIsolated}: a merge refused for a row it holds is run again row by row,
 * the poison rows said at ERROR and left out, the rest merged. A transient failure is thrown - the
 * caller's own answer to it. Resolves what was merged and what was dropped: a writer that tracks what
 * it stored counts both as done, and an id in neither (no row to merge yet) as owed.
 */
export async function mergeMessagesIsolated(
  storage: Pick<IStorage, 'mergeMessages'>,
  conversationId: string,
  ids: readonly string[],
  merge: StoredMessageMerge,
  deviceKeyB64: string,
  writer: string
): Promise<IsolatedMerge> {
  try {
    return {
      merged: await storage.mergeMessages(conversationId, ids, merge, deviceKeyB64),
      dropped: new Set(),
    };
  } catch (e) {
    if (classifyRowWriteFailure(e) !== 'poison') throw e;
    console.warn(
      `[DB] ${writer}: a merge of ${ids.length} row(s) was refused for a row it holds - merging them one by one to find it`
    );
    const merged = new Set<string>();
    const { poison, transient } = await writeRowsIsolatingRefused(ids, async (rowId) => {
      for (const id of await storage.mergeMessages(conversationId, [rowId], merge, deviceKeyB64)) {
        merged.add(id);
      }
    });
    sayPoisonRows(
      poison.map(({ row, cause }) => ({ id: row, cause })),
      writer
    );
    if (transient.length > 0) throw transient[0].cause;
    return { merged, dropped: new Set(poison.map(({ row }) => row)) };
  }
}
