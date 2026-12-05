/**
 * THE MEDIA INDEX, HELD IN POSTGRES AND READ THROUGH SECTIONS (docs/wiki/services/media-service.md,
 * "Moving the state to Postgres", slice 1 - owner, 2026-12-05).
 *
 * WHAT IT REPLACES. The index (every object's class, owner, clocks and holds, and the erased-owner
 * record) was one JSON file on the `media_meta` volume, held whole in this process's memory and
 * rewritten whole after each change. Two replicas would each hold a copy, read each other's writes
 * stale and overwrite each other's file: that single writer is why media-service was `exclusive`.
 *
 * THE DESIGN, IN ONE SENTENCE: every piece of code that touched the in-memory map in one synchronous
 * run still does, but that run is now a SECTION - a Postgres transaction holding ONE advisory lock,
 * in which the replica first applies every row another replica committed since it last looked, then
 * runs the synchronous body, then writes the rows the body changed. Two replicas are therefore
 * indistinguishable from ONE process running both request streams: every argument the service makes
 * about "the same synchronous run" (the erasure against a registration, a sweep's tombstone against a
 * claim, a budget's check against its reservation) holds across processes unchanged, because no two
 * sections - in one process or in two - ever interleave.
 *
 * WHY THIS IS NOT A CACHE RECONCILED AFTERWARDS. Nothing is read outside a section: the map is a
 * Proxy that THROWS when touched outside one ({@link IndexOutsideSectionError}), so a stale read is
 * not a risk the code takes, it is a call that cannot be written. Inside a section the map is exactly
 * the committed state (every newer row applied under the lock that orders every writer), and an entry
 * is deep-frozen, so a change can only be an assignment the Proxy sees - an in-place edit throws.
 *
 * ORDERING: the rows carry `seq`, assigned under the lock from the highest one committed, so `seq`
 * order is commit order and "every row after my watermark" is exactly what this replica has not seen.
 * A removal (the sweep's trim of an old tombstone) is a row whose value is NULL, never a deleted row,
 * so a replica that has not looked yet still learns of it.
 *
 * WHAT A FAILURE DOES. A body that throws, or a transaction that fails, rolls back AND restores every
 * key the body changed to the value it had before (the undo log is exact because entries are frozen).
 * The watermark moves only on a commit, so a commit whose answer was lost is read back as somebody
 * else's rows by the next section.
 */
import { Logger } from '@nestjs/common';
import * as fs from 'fs-extra';
import { ERASED_OWNER_KEY_REGEX } from './erased-owners';

/** Thrown when the map is read or written outside a section: a programming error, never a state. */
export class IndexOutsideSectionError extends Error {
  constructor(key: string) {
    super(
      `the media index was touched outside a section (key ${key}) - every read and write goes through MediaIndex.section`
    );
    this.name = 'IndexOutsideSectionError';
  }
}

/**
 * A key that is not the shape its table's column holds (a UUID for an entry, a 64-hex digest for an
 * erased-owner record). Refused at the write, never stored: the key comes from a request, and an
 * unbounded one would be a property injection into the map and a failed cast in Postgres.
 */
export class IndexKeyError extends Error {
  constructor(table: string, key: string) {
    super(`media index: ${JSON.stringify(key.slice(0, 80))} is not a ${table} key - refused`);
    this.name = 'IndexKeyError';
  }
}

/** The shape of an entry's key: the `media_id uuid` column. */
const UUID_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One row of either table, as it travels between the store and a replica: `null` is a removal. */
export type IndexRow<V> = readonly [key: string, value: V | null];

/** What a section reads from the store: the rows committed after the replica's watermark. */
export interface IndexChanges<E> {
  items: Array<IndexRow<E>>;
  erasedOwners: Array<IndexRow<number>>;
}

/** What a section writes: one row per key its body changed, in no particular order. */
export type IndexWrites<E> = IndexChanges<E>;

/** The whole committed state and its watermark - what a replica starts from. */
export interface IndexState<E> {
  items: Record<string, E>;
  erasedOwners: Record<string, number>;
  seq: number;
}

/**
 * Where the rows live. `PostgresIndexBackend` in every estate; `MemoryIndexBackend` in the specs
 * (one instance shared by two replicas is how a spec proves they see each other).
 */
export interface IndexBackend<E> {
  /**
   * Under the index lock: when `snapshot` is given, makes the store EQUAL to it first (the JSON index
   * a build without Postgres wrote), then reads everything.
   */
  boot(
    snapshot: { items: Record<string, E>; erasedOwners: Record<string, number> } | null
  ): Promise<IndexState<E> & { imported: { written: number; removed: number } | null }>;
  /**
   * ONE SECTION: under the index lock, reads the rows committed after `since`, hands them to `body`
   * (synchronous), writes the rows it returns with fresh `seq` values, commits. Returns the new
   * watermark. A throw from `body` rolls back and is rethrown.
   */
  transact(since: number, body: (changes: IndexChanges<E>) => IndexWrites<E>): Promise<number>;
  /** Releases what the store holds (the pool); the replica is not used afterwards. */
  close(): Promise<void>;
}

/** Freezes a plain value and everything it holds, so no part of a stored entry can change in place. */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const inner of Object.values(value as Record<string, unknown>)) deepFreeze(inner);
  return Object.freeze(value);
}

/** Whether a value is a promise-like: a section's body must be synchronous. */
function isThenable(value: unknown): boolean {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/** What the JSON snapshot file holds: the index, and the watermark that says Postgres wrote it. */
interface SnapshotFile<E> {
  items?: Record<string, E>;
  erasedOwners?: Record<string, number>;
  postgresSeq?: number;
}

/** Absent marker for the undo log: the key held no value before the section changed it. */
const ABSENT = Symbol('absent');

/** One table of the replica: the target map, its guarded view, and what the open section changed. */
class IndexTable<V> {
  readonly view: Record<string, V>;
  readonly undo = new Map<string, V | typeof ABSENT>();

  /** `target`: the map itself - a fresh one, or the one a spec plants (`memoryIndex`). */
  constructor(
    isOpen: () => boolean,
    keyShape: { name: string; pattern: RegExp },
    readonly target: Record<string, V> = Object.create(null) as Record<string, V>
  ) {
    for (const value of Object.values(target)) deepFreeze(value);
    const guard = (key: string | symbol): void => {
      if (!isOpen()) throw new IndexOutsideSectionError(String(key));
    };
    const remember = (key: string): void => {
      if (!this.undo.has(key)) this.undo.set(key, key in target ? target[key] : ABSENT);
    };
    this.view = new Proxy(target, {
      get(t, key) {
        // A symbol is a runtime's own probe (inspection, iteration protocols), never an entry.
        if (typeof key === 'symbol') return undefined;
        guard(key);
        return t[key];
      },
      set(t, key, value: V) {
        if (typeof key === 'symbol') return false;
        guard(key);
        if (!keyShape.pattern.test(key)) throw new IndexKeyError(keyShape.name, key);
        remember(key);
        if (value === undefined) delete t[key];
        else t[key] = deepFreeze(value);
        return true;
      },
      deleteProperty(t, key) {
        if (typeof key === 'symbol') return false;
        guard(key);
        remember(key);
        delete t[key];
        return true;
      },
      has(t, key) {
        if (typeof key === 'symbol') return false;
        guard(key);
        return key in t;
      },
      ownKeys(t) {
        guard('(keys)');
        return Reflect.ownKeys(t);
      },
      getOwnPropertyDescriptor(t, key) {
        if (typeof key === 'symbol') return undefined;
        guard(key);
        return Reflect.getOwnPropertyDescriptor(t, key);
      },
    });
  }

  /** Applies committed rows (another replica's, or ours read back): no undo, no write. */
  apply(rows: Array<IndexRow<V>>): void {
    for (const [key, value] of rows) {
      if (value === null) delete this.target[key];
      else this.target[key] = deepFreeze(value);
    }
  }

  /** Replaces the whole table (boot). */
  replace(all: Record<string, V>): void {
    for (const key of Object.keys(this.target)) delete this.target[key];
    for (const [key, value] of Object.entries(all)) this.target[key] = deepFreeze(value);
  }

  /** The rows the open section changed, from the final value of each key it touched. */
  writes(): Array<IndexRow<V>> {
    const out: Array<IndexRow<V>> = [];
    for (const [key, before] of this.undo) {
      const now = key in this.target ? this.target[key] : ABSENT;
      // Set back to the very value it held: nothing to write.
      if (now === before) continue;
      out.push([key, now === ABSENT ? null : now]);
    }
    return out;
  }

  /** Puts every key the failed section changed back as it was. */
  rollback(): void {
    for (const [key, before] of this.undo) {
      if (before === ABSENT) delete this.target[key];
      else this.target[key] = before;
    }
    this.undo.clear();
  }
}

/**
 * The replica: the two tables, the section queue, the watermark, and the rollback snapshot file.
 *
 * `E` is the entry type (`MediaMetaEntry`, private to `media.service.ts`); the index never reads it.
 */
export class MediaIndex<E extends object> {
  private readonly logger = new Logger(MediaIndex.name);
  private open = false;
  private seq = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private snapshotWrites: Promise<void> = Promise.resolve();
  private readonly itemTable: IndexTable<E>;
  private readonly erasedTable: IndexTable<number>;

  /** Every object's entry, by media id. Touchable inside {@link section} only. */
  readonly items: Record<string, E>;
  /** The erased-owner record: keyed digest -> time of the latest erasure call, in ms. Inside {@link section} only. */
  readonly erasedOwners: Record<string, number>;

  /**
   * @param backend      where the rows live
   * @param snapshotFile the JSON index a build WITHOUT Postgres reads: written after every commit
   *   (carrying `postgresSeq`) so a rollback to such a build finds the index as it is, and read at
   *   boot - one WITHOUT `postgresSeq` was written by such a build and is imported as the truth.
   *   `null` in the specs that need no file.
   */
  constructor(
    private readonly backend: IndexBackend<E>,
    private readonly snapshotFile: string | null,
    planted?: { items: Record<string, E>; erasedOwners: Record<string, number>; seq: number }
  ) {
    // `planted` is the SPECS' door (`memoryIndex`): the state the backend holds, adopted BY
    // REFERENCE so a spec's own map is the replica's, with no boot. Every estate boots instead.
    this.itemTable = new IndexTable<E>(
      () => this.open,
      { name: 'media id', pattern: UUID_KEY },
      planted?.items
    );
    this.erasedTable = new IndexTable<number>(
      () => this.open,
      { name: 'erased-owner digest', pattern: ERASED_OWNER_KEY_REGEX },
      planted?.erasedOwners
    );
    this.items = this.itemTable.view;
    this.erasedOwners = this.erasedTable.view;
    this.seq = planted?.seq ?? 0;
  }

  /**
   * Writes one entry inside a section - THE way the service writes the index. The key is checked
   * here, beside the write, whatever its caller checked before: a check made outside the section's
   * closure is not one the write can be shown to follow.
   */
  putItem(key: string, entry: E): void {
    if (!UUID_KEY.test(key)) throw new IndexKeyError('media id', key);
    this.items[key] = entry;
  }

  /** Removes one entry inside a section (a NULL row for the other replicas). */
  removeItem(key: string): void {
    if (!UUID_KEY.test(key)) throw new IndexKeyError('media id', key);
    delete this.items[key];
  }

  /** Writes one erased-owner record inside a section. */
  putErasedOwner(key: string, at: number): void {
    if (!ERASED_OWNER_KEY_REGEX.test(key)) throw new IndexKeyError('erased-owner digest', key);
    this.erasedOwners[key] = at;
  }

  /** Removes one erased-owner record inside a section. */
  removeErasedOwner(key: string): void {
    if (!ERASED_OWNER_KEY_REGEX.test(key)) throw new IndexKeyError('erased-owner digest', key);
    delete this.erasedOwners[key];
  }

  /** The watermark: the highest `seq` this replica has applied. */
  get watermark(): number {
    return this.seq;
  }

  /**
   * Boots the replica: imports the snapshot file when a build without Postgres wrote it, then loads
   * every row. Called once, before the service answers anything.
   */
  async boot(): Promise<void> {
    const snapshot = this.readSnapshotForImport();
    const state = await this.backend.boot(snapshot);
    this.itemTable.replace(state.items);
    this.erasedTable.replace(state.erasedOwners);
    this.seq = state.seq;
    if (state.imported) {
      this.logger.warn(
        `[INDEX] the JSON index was written by a build without Postgres - imported as the truth: ${state.imported.written} row(s) written, ${state.imported.removed} removed`
      );
    }
    this.logger.log(
      `[INDEX] ${Object.keys(state.items).length} entries and ${Object.keys(state.erasedOwners).length} erased-owner record(s) loaded from Postgres, watermark ${state.seq}`
    );
  }

  /**
   * A COPY of the replica's state as of its last section - for an assertion in a spec. Never for a
   * decision: another replica may have committed since, which only a {@link section} applies.
   */
  committedCopy(): { items: Record<string, E>; erasedOwners: Record<string, number> } {
    return { items: { ...this.itemTable.target }, erasedOwners: { ...this.erasedTable.target } };
  }

  /**
   * Runs `body` as ONE SECTION: after every committed row newer than this replica's watermark is
   * applied, under the lock every replica's sections take, and with the rows it changed written in the
   * same transaction. Sections of one process run one at a time, in call order.
   *
   * `body` MUST be synchronous: an `await` inside it would let another section interleave, which is
   * the one thing a section exists to forbid. A promise returned from it is refused.
   *
   * @throws whatever `body` throws, or the store's failure - in both cases nothing it changed is kept
   */
  section<T>(body: () => T): Promise<T> {
    const run = this.queue.then(() => this.runSection(body));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async runSection<T>(body: () => T): Promise<T> {
    let result!: T;
    let wrote = 0;
    try {
      this.seq = await this.backend.transact(this.seq, (changes) => {
        this.itemTable.apply(changes.items);
        this.erasedTable.apply(changes.erasedOwners);
        if (changes.items.length + changes.erasedOwners.length > 0) {
          this.logger.debug(
            `[INDEX] ${changes.items.length} entry row(s) and ${changes.erasedOwners.length} erased-owner row(s) applied from other writers`
          );
        }
        this.open = true;
        try {
          result = body();
        } finally {
          this.open = false;
        }
        if (isThenable(result)) {
          throw new Error(
            'a media index section must be synchronous - its body returned a promise'
          );
        }
        const writes = { items: this.itemTable.writes(), erasedOwners: this.erasedTable.writes() };
        wrote = writes.items.length + writes.erasedOwners.length;
        return writes;
      });
    } catch (err) {
      this.itemTable.rollback();
      this.erasedTable.rollback();
      throw err;
    }
    this.itemTable.undo.clear();
    this.erasedTable.undo.clear();
    if (wrote > 0 && this.snapshotFile) this.queueSnapshot();
    return result;
  }

  // --- The rollback snapshot (the JSON file a build without Postgres reads) ---

  /**
   * The snapshot file to import, or null: absent, unreadable, or written by THIS kind of build
   * (it carries `postgresSeq`, so Postgres already holds everything it says).
   */
  private readSnapshotForImport(): {
    items: Record<string, E>;
    erasedOwners: Record<string, number>;
  } | null {
    if (!this.snapshotFile || !fs.existsSync(this.snapshotFile)) {
      this.logger.log('[INDEX] no JSON index file: nothing to import');
      return null;
    }
    let raw: SnapshotFile<E>;
    try {
      raw = fs.readJsonSync(this.snapshotFile) as SnapshotFile<E>;
    } catch (err) {
      // An unreadable file is NOT an empty index: importing it would remove every row. Refused.
      throw new Error(
        `the JSON index ${this.snapshotFile} is unreadable - refusing to boot rather than import nothing over Postgres: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
    if (typeof raw?.postgresSeq === 'number') {
      this.logger.log(
        `[INDEX] the JSON index carries postgresSeq ${raw.postgresSeq}: written by a Postgres build, not imported`
      );
      return null;
    }
    const dropped: string[] = [];
    const snapshot = {
      items: readItems<E>(raw?.items, dropped),
      erasedOwners: readErasedOwnerRecords(raw?.erasedOwners, dropped),
    };
    if (dropped.length > 0) {
      // The import is the truth, so what it skips is lost: named, never silent.
      this.logger.warn(
        `[INDEX] the JSON index holds ${dropped.length} unreadable row(s), not imported: ${dropped
          .map((key) => key.slice(0, 12))
          .join(', ')}`
      );
    }
    return snapshot;
  }

  /**
   * Queues one write of the snapshot file, coalesced: commits landing while one is queued ride on it.
   * The state is CAPTURED in the section queue - between two sections, never between a body and its
   * commit - so the file only ever holds committed state, under the watermark that names it.
   */
  private queueSnapshot(): void {
    if (this.snapshotQueued) return;
    this.snapshotQueued = true;
    this.snapshotWrites = this.snapshotWrites.then(async () => {
      const capture = this.queue.then(() => {
        this.snapshotQueued = false;
        return {
          items: { ...this.itemTable.target },
          erasedOwners: { ...this.erasedTable.target },
          postgresSeq: this.seq,
        };
      });
      this.queue = capture.catch(() => undefined);
      await this.writeSnapshot(await capture);
    });
  }

  private snapshotQueued = false;

  /** At shutdown: the queued snapshot write lands, then the store is released. */
  async close(): Promise<void> {
    await this.snapshotWrites;
    await this.backend.close();
    this.logger.log('[INDEX] closed');
  }

  /** The snapshot writes queued so far, settled (for the specs and an orderly stop). */
  flushSnapshots(): Promise<void> {
    return this.snapshotWrites;
  }

  /**
   * One temp-then-rename write of the snapshot. A failure is logged at ERROR and swallowed: Postgres
   * holds the truth, and the file only matters to a rollback, which the line warns about.
   */
  private async writeSnapshot(state: Required<SnapshotFile<E>>): Promise<void> {
    const file = this.snapshotFile as string;
    const tmp = `${file}.tmp`;
    try {
      await fs.writeJson(tmp, state, { spaces: 2 });
      await fs.rename(tmp, file);
    } catch (err) {
      this.logger.error(
        `[INDEX] the rollback snapshot ${file} could not be written (Postgres holds the index; a rollback to a build without Postgres would read an older file): ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }
}

/**
 * The entries of a snapshot file, keyed by UUID only (the `media_id uuid` column). A key that is
 * not one, or an entry that is not an object, is pushed to `dropped`.
 */
function readItems<E>(raw: unknown, dropped: string[]): Record<string, E> {
  const items = Object.create(null) as Record<string, E>;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return items;
  for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!UUID_KEY.test(key) || !entry || typeof entry !== 'object') {
      dropped.push(key);
      continue;
    }
    items[key] = entry as E;
  }
  return items;
}

/** The erased-owner records of a snapshot file: a digest key and a finite time, else `dropped`. */
function readErasedOwnerRecords(raw: unknown, dropped: string[]): Record<string, number> {
  const records = Object.create(null) as Record<string, number>;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return records;
  for (const [key, at] of Object.entries(raw as Record<string, unknown>)) {
    if (!ERASED_OWNER_KEY_REGEX.test(key) || typeof at !== 'number' || !Number.isFinite(at)) {
      dropped.push(key);
      continue;
    }
    records[key] = at;
  }
  return records;
}
