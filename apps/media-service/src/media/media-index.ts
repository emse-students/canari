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
import { createHash } from 'crypto';
import * as fs from 'fs-extra';
import * as path from 'path';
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
// Lowercase only: Postgres hands a uuid back lowercase, so an uppercase key would be a second name
// for the same row.
const UUID_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** One row of either table, as it travels between the store and a replica: `null` is a removal. */
export type IndexRow<V> = readonly [key: string, value: V | null];

/** Rows of both tables. */
export interface IndexRows<E> {
  items: Array<IndexRow<E>>;
  erasedOwners: Array<IndexRow<number>>;
}

/**
 * What a section reads from the store: the rows committed after the replica's watermark - or, when
 * `whole` is set, EVERY live row, because removal rows this replica had not read yet were reaped
 * (its watermark is below the `reaped` mark): the replica then replaces its tables rather than
 * applying a delta that no longer holds every removal.
 */
export interface IndexChanges<E> extends IndexRows<E> {
  whole: boolean;
}

/** What a section writes: one row per key its body changed, in no particular order. */
export type IndexWrites<E> = IndexRows<E>;

/** The whole committed state and its watermark - what a replica starts from. */
export interface IndexState<E> {
  items: Record<string, E>;
  erasedOwners: Record<string, number>;
  seq: number;
}

/** The index as a file holds it. */
export interface IndexMaps<E> {
  items: Record<string, E>;
  erasedOwners: Record<string, number>;
}

/** A JSON file WITHOUT `postgresSeq` (a build without Postgres wrote it), as the boot hands it over. */
export interface UnstampedFile<E> extends IndexMaps<E> {
  /** sha256 of the file's bytes: what the `import` mark remembers. */
  digest: string;
  /**
   * Reads the BASE: the copy of the last snapshot this build wrote beside the file
   * (`media_metadata.postgres.json`, which a build without Postgres never touches) - what that
   * build started from. `null` when there is none (the cutover, or a volume that lost it). Called by
   * the store only when the verdict needs it ({@link judgeFile}); an unreadable base throws.
   */
  readBase: () => IndexBase<E> | null;
  /**
   * Whether an entry is a removal in all but name (a tombstone): written by Postgres after the base,
   * it wins over the rollback's write of the same key, as a NULL row does ({@link mergeRows}).
   */
  isGone: (entry: E) => boolean;
}

/** A base file: the maps, and the watermark its snapshot was taken at. */
export interface IndexBase<E> extends IndexMaps<E> {
  postgresSeq: number;
}

/** A stored row as a merge judges it: its value (NULL a removal) and the seq that wrote it. */
export interface StoredRowView<V> {
  value: V | null;
  seq: number;
}

/** The durable facts an import is judged on, read under the index lock (`media_index_marks`). */
export interface ImportFacts {
  /** The highest `seq` committed. */
  maxSeq: number;
  /** The digest of the file imported last, or null when none ever was. */
  importedDigest: string | null;
  /** The seq of the last snapshot file written successfully, 0 when none was. */
  snapshotSeq: number;
}

/** What the boot does with an unstamped file. */
export type ImportVerdict = 'import' | 'merge' | 'already-imported' | 'refused';

/**
 * THE ONE JUDGEMENT OF AN UNSTAMPED FILE, shared by both stores so the specs judge the real thing.
 *  - the same bytes were imported before (a crash before the next snapshot, a second replica booting
 *    on it): never again - re-importing would revert every row written since;
 *  - nothing was ever committed, or nothing after the last snapshot (`maxSeq <= snapshotSeq`; an
 *    import marks its own seq as one, the file being equal to Postgres there): the cutover, or a
 *    rollback that started from the whole index - the file is the truth, IMPORTED;
 *  - otherwise, with a base: MERGED - only what the build without Postgres changed (the difference
 *    between the base it started from and the file it wrote) is applied over Postgres, so a row
 *    Postgres committed that the rollback never saw is kept. The rollback ran after every such row
 *    (the service is `exclusive`: the Postgres build was stopped), so its change wins a key both touched;
 *  - with no base and rows after the last snapshot - only a volume that lost the base file - it is
 *    REFUSED: Postgres stays the index, at ERROR.
 */
export function importVerdict(digest: string, facts: ImportFacts, hasBase: boolean): ImportVerdict {
  if (facts.importedDigest === digest) return 'already-imported';
  if (facts.maxSeq === 0 || facts.maxSeq <= facts.snapshotSeq) return 'import';
  return hasBase ? 'merge' : 'refused';
}

/**
 * The verdict, reading the base only when it decides between a merge and a refusal. Shared by both
 * stores, under their lock.
 */
export function judgeFile<E>(
  file: UnstampedFile<E>,
  facts: ImportFacts
): { verdict: ImportVerdict; base: IndexBase<E> | null } {
  const first = importVerdict(file.digest, facts, true);
  if (first !== 'merge') return { verdict: first, base: null };
  const base = file.readBase();
  return { verdict: base ? 'merge' : 'refused', base };
}

/**
 * A canonical form of a stored value (sorted keys), so equal values compare equal whatever their key
 * order - as jsonb's `IS DISTINCT FROM` compares them.
 */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))
        )
      : inner
  );
}

function changedRows<V>(base: Record<string, V>, file: Record<string, V>): Array<IndexRow<V>> {
  const out: Array<IndexRow<V>> = [];
  for (const key of new Set([...Object.keys(base), ...Object.keys(file)])) {
    const before = key in base ? canonical(base[key]) : null;
    const after = key in file ? canonical(file[key]) : null;
    if (before !== after) out.push([key, key in file ? file[key] : null]);
  }
  return out;
}

/** The keys a build without Postgres changed (what {@link mergeRows} judges), for a store to read. */
export function changedKeys<E>(
  base: IndexMaps<E>,
  file: IndexMaps<E>
): { items: string[]; erasedOwners: string[] } {
  return {
    items: changedRows(base.items, file.items).map(([key]) => key),
    erasedOwners: changedRows(base.erasedOwners, file.erasedOwners).map(([key]) => key),
  };
}

/**
 * What a build without Postgres changed, judged against what Postgres wrote AFTER the base (a row
 * whose seq is above `base.postgresSeq`, which that build never saw). Shared by both stores.
 *
 *  - An entry: the file's value (NULL where it removed the key) - EXCEPT where Postgres removed it
 *    after the base (a NULL row, or an entry `isGone` calls a tombstone): THE REMOVAL WINS. An erasure
 *    or a delete committed before an unclean stop is never undone by a rollback that touched the key.
 *  - An erased-owner record: never cleared, never lowered when Postgres wrote it after the base - the
 *    larger time is kept, so an erasure's window is never shortened by a build that did not see it.
 *
 * Everything else takes the rollback's value: it ran after every such row (the service is
 * `exclusive`), so its write is the later one. At boot the service then erases again any entry of an
 * erased owner created at or before the erasure (`MediaService.reapplyErasures`): an attribution the
 * merge brought back, or an erasure whose deletes failed. NOT an upload the rollback accepted on a
 * token minted before the erasure - its `createdAt` is after the erasure, and the build that wrote it
 * kept no token time (docs/wiki/services/media-service.md names that window and what closes it).
 */
export function mergeRows<E>(
  base: IndexBase<E>,
  file: IndexMaps<E>,
  current: {
    items: (key: string) => StoredRowView<E> | undefined;
    erasedOwners: (key: string) => StoredRowView<number> | undefined;
  },
  isGone: (entry: E) => boolean
): IndexRows<E> {
  const after = (row: StoredRowView<unknown> | undefined): boolean =>
    row !== undefined && row.seq > base.postgresSeq;
  const items = changedRows(base.items, file.items).filter(([key]) => {
    const row = current.items(key);
    return !(after(row) && (row?.value === null || isGone(row?.value as E)));
  });
  const erasedOwners: Array<IndexRow<number>> = [];
  for (const [key, value] of changedRows(base.erasedOwners, file.erasedOwners)) {
    const row = current.erasedOwners(key);
    if (!after(row)) {
      erasedOwners.push([key, value]);
      continue;
    }
    // Postgres wrote this record after the base: kept, and only ever raised.
    if (value === null) continue;
    const kept = row?.value ?? null;
    if (kept === null || value > kept) erasedOwners.push([key, value]);
  }
  return { items, erasedOwners };
}

/** What a boot answers: the state, and what it did with the file. */
export interface BootResult<E> extends IndexState<E> {
  facts: ImportFacts;
  verdict: ImportVerdict | null;
  /** Rows written and removed by an import or a merge. */
  imported: { written: number; removed: number } | null;
  /** Rows committed after the last snapshot (what a refused import would have reverted). */
  committedSinceSnapshot: number;
}

/**
 * Where the rows live. `PostgresIndexBackend` in every estate; `MemoryIndexBackend` in the specs
 * (one instance shared by two replicas is how a spec proves they see each other).
 */
export interface IndexBackend<E> {
  /**
   * Under the index lock: when `file` is given, judges it ({@link importVerdict}); on `import` makes
   * the store EQUAL to it (and marks that seq as a snapshot: the file equals Postgres there), on
   * `merge` writes {@link mergeRows}; either way the `import` mark goes in the same transaction, so
   * it happened once, durably, or not at all. Then reads everything.
   */
  boot(file: UnstampedFile<E> | null): Promise<BootResult<E>>;
  /** Records that the snapshot file holding every row up to `seq` was written (monotonic). */
  markSnapshot(seq: number): Promise<void>;
  /**
   * Under the index lock: deletes the REMOVAL rows (NULL value) last written more than
   * `olderThanMs` ago, never the row holding the highest seq (the next seq is computed from it), and
   * raises the `reaped` mark to the highest seq deleted - the PROOF a section reads: a replica whose
   * watermark is below it may have missed a removal, and reloads whole ({@link IndexChanges}). The
   * age is the privacy horizon only; correctness rests on the mark. Returns how many went.
   */
  reapRemovals(olderThanMs: number): Promise<number>;
  /**
   * ONE SECTION: under the index lock, reads the rows committed after `since` (every live row,
   * `whole`, when `since` is below the `reaped` mark), hands them to `body`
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

  /** Replaces the whole table (boot, or a section reloading whole). */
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
    planted?: { items: Record<string, E>; erasedOwners: Record<string, number>; seq: number },
    /** A tombstone in all but name: wins a roll-forward merge when Postgres wrote it after the base. */
    private readonly isGone: (entry: E) => boolean = () => false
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
   * Boots the replica: judges the JSON file (imported once, durably, when a build without Postgres
   * wrote it and that is safe - {@link importVerdict}), loads every row, then writes the snapshot file
   * at once, stamped, so the file on disk names Postgres from the first second. Called once, before
   * the service answers anything.
   */
  async boot(): Promise<void> {
    const read = this.readSnapshotFile();
    const state = await this.backend.boot(read.kind === 'unstamped' ? read.file : null);
    this.itemTable.replace(state.items);
    this.erasedTable.replace(state.erasedOwners);
    this.seq = state.seq;
    if (read.kind === 'stamped' && read.postgresSeq > state.seq) {
      // A restore paired a database OLDER than the file (or a file from another estate): the file
      // names rows Postgres does not hold. Never imported - a stamped file is never the truth - and
      // kept aside, as the evidence of what the database is missing.
      const aside = await this.keepAside('ahead-of-postgres', state.seq);
      this.logger.error(
        `[INDEX] the JSON index says postgresSeq ${read.postgresSeq} but Postgres holds rows up to ${state.seq} only: a restore paired a database older than the file - not imported, Postgres is the index; the file is kept as ${aside} (deleted with the removal rows, after ${KEPT_ASIDE_DAYS} days)`
      );
    }
    if (state.verdict === 'import') {
      this.logger.warn(
        `[INDEX] the JSON index was written by a build without Postgres - imported as the truth: ${state.imported?.written ?? 0} row(s) written, ${state.imported?.removed ?? 0} removed (marked imported, never again)`
      );
    } else if (state.verdict === 'merge') {
      this.logger.warn(
        `[INDEX] the JSON index was written by a build without Postgres after rows it never saw - merged: what it changed from its base, ${state.imported?.written ?? 0} row(s) written, ${state.imported?.removed ?? 0} removed; the ${state.committedSinceSnapshot} row(s) committed after the last snapshot are kept (marked imported, never again)`
      );
    } else if (state.verdict === 'already-imported') {
      this.logger.log(
        '[INDEX] the JSON index without postgresSeq is the one already imported (same digest): not imported again'
      );
    } else if (state.verdict === 'refused') {
      const aside = await this.keepAside('refused', state.seq);
      this.logger.error(
        `[INDEX] the JSON index was written by a build without Postgres, Postgres holds ${state.committedSinceSnapshot} row(s) committed after the last snapshot written (seq ${state.facts.snapshotSeq}, rows up to ${state.facts.maxSeq}), and the base ${this.baseFile} is gone, so what that build changed cannot be told apart - NOT imported, Postgres stays the index; the file is kept as ${aside} (deleted after ${KEPT_ASIDE_DAYS} days)`
      );
    }
    this.logger.log(
      `[INDEX] ${Object.keys(state.items).length} entries and ${Object.keys(state.erasedOwners).length} erased-owner record(s) loaded from Postgres, watermark ${state.seq}`
    );
    if (this.snapshotFile) await this.writeSnapshot(this.capture());
  }

  /** The base file beside the snapshot: a build without Postgres never touches it. */
  private get baseFile(): string {
    return baseFileOf(this.snapshotFile as string);
  }

  /**
   * Moves the file aside under a name no other file has (its kind, the watermark, the time in ms) -
   * a hard link, which FAILS rather than replace an existing name, then the unlink. A failure refuses
   * the boot: the next snapshot would otherwise overwrite the evidence.
   */
  private async keepAside(kind: 'ahead-of-postgres' | 'refused', seq: number): Promise<string> {
    const file = this.snapshotFile as string;
    const aside = `${file}.${kind}-${seq}-${Date.now()}`;
    try {
      await fs.link(file, aside);
      await fs.unlink(file);
    } catch (err) {
      throw new Error(
        `[INDEX] ${file} could not be kept as ${aside} - refusing to boot rather than overwrite it: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
    return aside;
  }

  /**
   * The sweep's call, past the privacy horizon: deletes the removal rows older than `olderThanMs`
   * (raising the `reaped` mark a lagging replica reloads by), and the kept-aside JSON files older
   * than it (their age is in their name). A trimmed tombstone, a forgotten erased-owner record or a
   * set-aside index stops being on this host within the horizon.
   */
  async reapRemovals(olderThanMs: number): Promise<number> {
    const reaped = await this.backend.reapRemovals(olderThanMs);
    if (reaped > 0)
      this.logger.log(`[INDEX] ${reaped} removal row(s) older than the horizon reaped`);
    if (this.snapshotFile) await this.reapAsides(olderThanMs);
    return reaped;
  }

  private async reapAsides(olderThanMs: number): Promise<void> {
    const file = this.snapshotFile as string;
    const dir = path.dirname(file);
    // The file's own name is a prefix, never part of a pattern: no escaping to get wrong.
    const prefix = `${path.basename(file)}.`;
    const horizon = Date.now() - olderThanMs;
    let names: string[];
    try {
      names = await fs.readdir(dir);
    } catch (err) {
      this.logger.error(
        `[INDEX] ${dir} could not be listed - kept-aside index files not reaped: ${err instanceof Error ? err.message : String(err)}`
      );
      return;
    }
    for (const name of names) {
      const at = name.startsWith(prefix)
        ? ASIDE_SUFFIX.exec(name.slice(prefix.length))?.[1]
        : undefined;
      if (at === undefined || Number(at) >= horizon) continue;
      try {
        await fs.unlink(path.join(dir, name));
        this.logger.log(`[INDEX] ${name} reaped: kept aside past the horizon`);
      } catch (err) {
        this.logger.error(
          `[INDEX] ${name} could not be reaped: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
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
        if (changes.whole) {
          // Removal rows this replica had not read were reaped: a delta would miss them.
          this.logger.warn(
            `[INDEX] watermark ${this.seq} is below the reaped removals: reloading the whole index (${changes.items.length} entries)`
          );
          this.itemTable.replace(liveOf(changes.items));
          this.erasedTable.replace(liveOf(changes.erasedOwners));
        } else {
          this.itemTable.apply(changes.items);
          this.erasedTable.apply(changes.erasedOwners);
        }
        if (!changes.whole && changes.items.length + changes.erasedOwners.length > 0) {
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
   * What the JSON file is: absent, stamped (a Postgres build wrote it), or unstamped (a build without
   * Postgres wrote it - a candidate import, with its digest). Unreadable refuses the boot.
   */
  private readSnapshotFile():
    | { kind: 'none' }
    | { kind: 'stamped'; postgresSeq: number }
    | { kind: 'unstamped'; file: UnstampedFile<E> } {
    if (!this.snapshotFile || !fs.existsSync(this.snapshotFile)) {
      this.logger.log('[INDEX] no JSON index file: nothing to import');
      return { kind: 'none' };
    }
    let bytes: Buffer;
    let raw: SnapshotFile<E>;
    try {
      bytes = fs.readFileSync(this.snapshotFile);
      raw = JSON.parse(bytes.toString('utf8')) as SnapshotFile<E>;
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
      return { kind: 'stamped', postgresSeq: raw.postgresSeq };
    }
    const dropped: string[] = [];
    const file: UnstampedFile<E> = {
      items: readItems<E>(raw?.items, dropped),
      erasedOwners: readErasedOwnerRecords(raw?.erasedOwners, dropped),
      digest: createHash('sha256').update(bytes).digest('hex'),
      readBase: () => this.readBase(),
      isGone: this.isGone,
    };
    if (dropped.length > 0) {
      // The import is the truth, so what it skips is lost: named, never silent.
      this.logger.warn(
        `[INDEX] the JSON index holds ${dropped.length} unreadable row(s), not imported: ${dropped
          .map((key) => key.slice(0, 12))
          .join(', ')}`
      );
    }
    return { kind: 'unstamped', file };
  }

  /**
   * The base, read when the main file is unstamped: what the build without Postgres started from.
   * Absent is `null`; unreadable REFUSES the boot (a merge against a guess would revert rows).
   */
  private readBase(): IndexBase<E> | null {
    const base = this.baseFile;
    if (!fs.existsSync(base)) {
      this.logger.log(`[INDEX] no base ${base}: an import, if any, is judged without one`);
      return null;
    }
    let raw: SnapshotFile<E>;
    try {
      raw = JSON.parse(fs.readFileSync(base, 'utf8')) as SnapshotFile<E>;
    } catch (err) {
      throw new Error(
        `the base ${base} is unreadable - refusing to boot rather than merge against a guess: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
    if (typeof raw?.postgresSeq !== 'number') {
      // Without its watermark a base cannot say which rows came after it: no merge on a guess.
      throw new Error(
        `the base ${base} carries no postgresSeq - refusing to boot rather than merge`
      );
    }
    const dropped: string[] = [];
    return {
      items: readItems<E>(raw?.items, dropped),
      erasedOwners: readErasedOwnerRecords(raw?.erasedOwners, dropped),
      postgresSeq: raw.postgresSeq,
    };
  }

  /** The committed state, as the snapshot file holds it. Called between sections only. */
  private capture(): Required<SnapshotFile<E>> {
    return {
      items: { ...this.itemTable.target },
      erasedOwners: { ...this.erasedTable.target },
      postgresSeq: this.seq,
    };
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
        return this.capture();
      });
      this.queue = capture.catch(() => undefined);
      await this.writeSnapshot(await capture);
    });
  }

  private snapshotQueued = false;

  /**
   * At shutdown: the sections in flight settle, then the snapshot writes they queued land (repeated
   * until nothing new was queued while waiting), then the store is released.
   */
  async close(): Promise<void> {
    let settled: Promise<void>;
    do {
      settled = this.snapshotWrites;
      await this.queue;
      await settled;
    } while (settled !== this.snapshotWrites);
    await this.backend.close();
    this.logger.log('[INDEX] closed');
  }

  /** The sections in flight and the snapshot writes they queued, settled (specs, orderly stop). */
  async flushSnapshots(): Promise<void> {
    await this.queue;
    await this.snapshotWrites;
  }

  /**
   * One write of the snapshot PAIR: the file a build without Postgres reads, and the base beside it
   * (the same bytes, a file that build never touches - what a roll-forward diffs against). Both are
   * written to temp files first, then renamed, the main file FIRST: a crash between the two renames
   * leaves a base OLDER than the main file, never one newer than what the rollback read. Its extra
   * differences carry the newer snapshot's values: a no-op to merge ONLY if nothing was committed
   * after that snapshot's capture. A removal committed since still wins ({@link mergeRows}); what is
   * left is a LIVE value Postgres changed after the newer capture and the rollback never touched,
   * which the merge sets back to the newer snapshot's value (a clock, a hold: never a revived entry).
   * The window needs a crash between two renames AND a commit after it AND a rollback. Then the `snapshot`
   * mark. A failure is logged at ERROR and swallowed: Postgres holds the truth, the files only matter
   * to a rollback, and an import's idempotence rests on the `import` mark.
   */
  private async writeSnapshot(state: Required<SnapshotFile<E>>): Promise<void> {
    const file = this.snapshotFile as string;
    const base = this.baseFile;
    try {
      await fs.writeJson(`${file}.tmp`, state, { spaces: 2 });
      await fs.writeJson(`${base}.tmp`, state, { spaces: 2 });
      await fs.rename(`${file}.tmp`, file);
      await fs.rename(`${base}.tmp`, base);
    } catch (err) {
      this.logger.error(
        `[INDEX] the rollback snapshot ${file} or its base could not be written (Postgres holds the index; a rollback to a build without Postgres would read an older file): ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return;
    }
    try {
      await this.backend.markSnapshot(state.postgresSeq);
    } catch (err) {
      this.logger.error(
        `[INDEX] the snapshot at seq ${state.postgresSeq} is on disk, but its mark could not be written to Postgres - a roll-forward will merge rather than import: ${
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

/** The suffix of a kept-aside file after `<snapshot file>.`: its kind, seq and time in ms. */
const ASIDE_SUFFIX = /^(?:ahead-of-postgres|refused)-\d+-(\d+)$/;

/** How long a kept-aside index file and a removal row stay: the sweep's horizon, in days. */
export const KEPT_ASIDE_DAYS = 7;

/** `media_metadata.json` -> `media_metadata.postgres.json`, in the same directory. */
export function baseFileOf(snapshotFile: string): string {
  return snapshotFile.replace(/(\.json)?$/, '.postgres.json');
}

/** The live rows of a whole reload, as a map. */
function liveOf<V>(rows: Array<IndexRow<V>>): Record<string, V> {
  const out = Object.create(null) as Record<string, V>;
  for (const [key, value] of rows) if (value !== null) out[key] = value;
  return out;
}
