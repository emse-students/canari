/**
 * THE MEDIA INDEX, HELD IN POSTGRES AND READ THROUGH SECTIONS (docs/wiki/services/media-state-postgres.md,
 * "Moving the state to Postgres (owner, 2026-12-05)", slice 1 - owner, 2026-12-05).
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
 *
 * THE UPLOAD LEDGER (slice 2). What a budget reserved and what upload is running are rows written by
 * the section that judged them ({@link MediaIndex.reserve}), read whole by every section
 * ({@link MediaIndex.ledgerRows}), and owned by the replica BOOT that wrote them: a row whose boot's
 * liveness lock is free belongs to a process that no longer runs, and the section deletes it.
 */
import { Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { ERASED_OWNER_KEY_REGEX } from './erased-owners';
import type { UploadSessionStore } from './upload-session-store';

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
 * What one row of the UPLOAD LEDGER counts (slice 2, migration `002_media_upload_ledger.sql`):
 *  - `member-upload`: bytes that passed the member's daily bound and are not registered yet;
 *  - `chat-reel`: bytes that passed the daily `chat-reel` budget and are not registered yet;
 *  - `upload-in-flight`: one upload running now (`MediaService.admitUploader`), with the mint time
 *    of the credential it was admitted on - what keeps an erased owner's record while it runs;
 *  - `restore`: one re-upload of a retention-purged media running now, keyed by a digest of its id,
 *    so two restorers of the same id never both write (`MediaService.restoreExpired`).
 */
export type LedgerKind = 'member-upload' | 'chat-reel' | 'upload-in-flight' | 'restore';

/**
 * One row of the upload ledger: what a process reserved or is running, written in the SAME section
 * as the check that granted it, so two replicas judge one budget as one process would. It belongs to
 * the replica boot that wrote it (`bootId`): a row whose boot's liveness lock nobody holds belongs
 * to a process that no longer runs, and every section deletes it (docs/wiki/services/media-state-postgres.md,
 * "Moving the state to Postgres (owner, 2026-12-05)").
 */
export interface LedgerRow {
  /** A UUID minted by the replica that reserves. */
  id: string;
  /** The boot of the replica that wrote it ({@link IndexBackend.acquireBoot}). */
  bootId: number;
  kind: LedgerKind;
  /** The owner's keyed pseudonym (`erasedOwnerKey`), never the account id. */
  ownerKey: string;
  /** Bytes reserved; 0 for `upload-in-flight`. */
  bytes: number;
  /** `upload-in-flight` only: when the admitting credential was minted, ms; null when undated. */
  issuedAt: number | null;
  /**
   * The upload SESSION this reservation was granted to (slice 3), or null. Such a row belongs to the
   * session, not to the boot that wrote it: it lives while the session is open, whichever replica
   * serves it, and every ledger section deletes it once the session is gone or completed.
   */
  sessionId: string | null;
}

/** What a section writes to the ledger: the rows it reserved, and the ids released. */
export interface LedgerWrites {
  inserts: LedgerRow[];
  deletes: string[];
}

/**
 * What a section reads from the store: the rows committed after the replica's watermark - or, when
 * `whole` is set, EVERY live row, because removal rows this replica had not read yet were reaped
 * (its watermark is below the `reaped` mark): the replica then replaces its tables rather than
 * applying a delta that no longer holds every removal.
 *
 * And the WHOLE upload ledger as it stands (a handful of rows: only what is in flight), minus the
 * rows of boots whose process is gone, which the same transaction deleted (`reclaimed`).
 */
export interface IndexChanges<E> extends IndexRows<E> {
  whole: boolean;
  /** The live ledger, or `null` when the section did not ask for it ({@link SectionOptions}). */
  ledger: LedgerRow[] | null;
  reclaimed: LedgerRow[];
  /**
   * The rows of upload sessions that ended (gone or completed), deleted by the same transaction: how
   * a session's reservation is released, whichever replica ended it (slice 3) - the ordinary path,
   * not a death.
   */
  ended: LedgerRow[];
}

/** What a section asks of the store beyond the index. */
export interface SectionOptions {
  /**
   * Reads the upload ledger (and checks this replica's own liveness lock): only the sections that
   * judge a budget or an upload in flight. Every other section - every download among them - pays
   * neither the read nor the `pg_locks` anti-join.
   */
  ledger?: boolean;
}

/**
 * Thrown by a section that reads the ledger when THIS replica's own liveness lock is no longer held:
 * every other replica already reads its rows as a dead process's, so it must not write one more. The
 * transaction rolls back; the store has told its owner (`onLivenessLost`).
 */
export class LivenessLostError extends Error {
  constructor(bootId: number) {
    super(
      `[LEDGER] boot ${bootId} no longer holds its liveness lock - refusing the section rather than write as a process the other replicas read as dead`
    );
    this.name = 'LivenessLostError';
  }
}

/** What a section writes: one row per key its body changed, in no particular order, and its ledger rows. */
export interface IndexWrites<E> extends IndexRows<E> {
  ledger: LedgerWrites;
}

/** The whole committed state and its watermark - what a replica starts from. */
export interface IndexState<E> {
  items: Record<string, E>;
  erasedOwners: Record<string, number>;
  seq: number;
}

/**
 * Thrown by the boot when the `import` mark of `media_index_marks` is absent: the legacy JSON index
 * (the `media_meta` volume) is no longer read by this build, so an estate that never imported it
 * would serve an EMPTY index over the objects it holds. A known-broken state, refused at the boot,
 * never skipped.
 */
export class ImportMarkMissingError extends Error {
  constructor(maxSeq: number) {
    super(
      `[INDEX] the media index has no \`import\` mark (rows up to seq ${maxSeq}) - this build no longer reads the legacy media_metadata.json, so booting would serve an index that never received it. Refusing to start. FIX, one of: (a) an estate that predates the move: run the previous release once (it imports the file and writes the mark) or restore a database that carries the mark; (b) a BRAND-NEW estate with an empty index and an empty media bucket: run once, in the media-service container, \`bun dist/cli/mark-fresh-index.js\` (it refuses unless the index tables and the bucket are empty, or you pass --acknowledge-bucket-objects=N naming the bucket count it prints); (c) a local stack: wipe the local database volume (TYPEORM_SYNCHRONIZE=1 then starts fresh on an empty one)`
    );
    this.name = 'ImportMarkMissingError';
  }
}

/**
 * THE ONE GATE ON THE `import` MARK, shared by both stores so the specs judge the real thing.
 *  - mark present: the legacy file was imported (or this database never needed it) - proceed;
 *  - absent on an EMPTY database (`maxSeq` 0) with `freshStart` (the local stack and the CI boot,
 *    `TYPEORM_SYNCHRONIZE=1`, never an estate): there is no legacy file to lose - the caller writes the mark;
 *  - absent otherwise: {@link ImportMarkMissingError}.
 */
export function judgeImportMark(
  facts: { markPresent: boolean; maxSeq: number },
  freshStart: boolean
): 'present' | 'fresh-start' {
  if (facts.markPresent) return 'present';
  if (freshStart && facts.maxSeq === 0) return 'fresh-start';
  throw new ImportMarkMissingError(facts.maxSeq);
}

/** The digest the `import` mark of a database started fresh carries: no file was ever imported. */
export const FRESH_START_DIGEST = 'fresh-start';

/**
 * Where the rows live. `PostgresIndexBackend` in every estate; `MemoryIndexBackend` in the specs
 * (one instance shared by two replicas is how a spec proves they see each other).
 */
export interface IndexBackend<E> {
  /** The upload sessions' rows (slice 3), in the same database as the ledger that reads them. */
  readonly sessions: UploadSessionStore;
  /**
   * Gives this replica a BOOT ID that no running process holds, and holds its liveness fact for the
   * life of the process: in Postgres, a session-level advisory lock on a connection of its own. A
   * ledger row whose boot id's lock is free was written by a process that no longer runs. Called once,
   * first, by {@link MediaIndex.boot}.
   */
  acquireBoot(): Promise<number>;
  /**
   * At an orderly stop: deletes every ledger row of `bootId` (what it reserved dies with it), so the
   * next section of another replica has nothing to reclaim. Returns how many went.
   */
  releaseBoot(bootId: number): Promise<number>;
  /**
   * Under the index lock: refuses the boot when the `import` mark is absent ({@link judgeImportMark},
   * `freshStart` allowing it on an empty database only, where it writes the mark), then reads everything.
   */
  boot(freshStart: boolean): Promise<IndexState<E>>;
  /**
   * The operator's one-shot ({@link judgeFreshMark}): under the index lock, writes the `import` mark
   * (digest {@link FRESH_START_DIGEST}) when it may be, else throws {@link FreshMarkRefusedError}.
   */
  markFresh(bucketObjects: number, acknowledged: number | null): Promise<'already' | 'marked'>;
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
   * `whole`, when `since` is below the `reaped` mark); when `ledgerOf` is given, checks that boot's
   * own liveness lock ({@link LivenessLostError} if it is free), deletes the ledger rows of dead boots
   * and reads the rest; hands them to `body` (synchronous), writes the index rows it returns with
   * fresh `seq` values and its ledger rows (deletes even when the ledger was not read: a release
   * needs no read), commits. Returns the new watermark. A throw from `body` rolls back and is
   * rethrown.
   */
  transact(
    since: number,
    body: (changes: IndexChanges<E>) => IndexWrites<E>,
    ledgerOf: number | null
  ): Promise<number>;
  /**
   * Releases what the store holds (the pool, and `bootId`'s liveness lock with its connection); the
   * replica is not used afterwards.
   */
  close(bootId: number): Promise<void>;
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

/**
 * A reservation (or an upload counted as running) this replica wrote to the ledger. `release` is a
 * one-way intent, idempotent: inside a section it is written by that section; outside one it is
 * written by the next section of this replica, which it queues. Until that section commits the row
 * still counts for the OTHER replicas (the safe direction: a budget judged tighter, a record kept
 * longer), never for this one.
 */
export interface LedgerHandle {
  readonly id: string;
  release(): void;
}

/** Thrown when the ledger is read or written outside a section, as the map is. */
function ledgerOutsideSection(): Error {
  return new IndexOutsideSectionError('(upload ledger)');
}

/** Thrown when a section that did not ask for the ledger touches it: a programming error. */
export class LedgerNotLoadedError extends Error {
  constructor() {
    super(
      'the upload ledger was touched in a section that did not load it - pass { ledger: true } to MediaIndex.section'
    );
    this.name = 'LedgerNotLoadedError';
  }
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
 * The replica: the two tables, the section queue and the watermark.
 *
 * `E` is the entry type (`MediaMetaEntry`, private to `media.service.ts`); the index never reads it.
 */
export class MediaIndex<E extends object> {
  private readonly logger = new Logger(MediaIndex.name);
  private open = false;
  private seq = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly itemTable: IndexTable<E>;
  private readonly erasedTable: IndexTable<number>;
  /** This replica's boot ({@link IndexBackend.acquireBoot}): every ledger row it writes carries it. */
  private bootId = 0;
  /**
   * The upload ledger as this replica's last section read it, plus what it wrote, minus what it
   * released: replaced at the start of every section from the store (the whole ledger is small -
   * only what is in flight - so it is read whole, never as a delta).
   */
  private ledgerView = new Map<string, LedgerRow>();
  /** The rows the open section reserved: inserted by its commit. */
  private readonly sectionInserts = new Map<string, LedgerRow>();
  /**
   * Released ids not yet deleted by a committed section: written by the next section, whichever it
   * is, and kept until one commits - so a release is never lost to a failed section. An insert whose
   * section failed joins them: its commit may have landed with the answer lost.
   */
  private readonly pendingReleases = new Set<string>();
  /** Whether the open section read the ledger: {@link ledgerRows} and {@link reserve} need it. */
  private ledgerLoaded = false;
  /** A section that writes the pending releases is queued and has not started: no second one. */
  private flushQueued = false;

  /** Every object's entry, by media id. Touchable inside {@link section} only. */
  readonly items: Record<string, E>;
  /** The erased-owner record: keyed digest -> time of the latest erasure call, in ms. Inside {@link section} only. */
  readonly erasedOwners: Record<string, number>;

  /**
   * @param backend      where the rows live
   */
  constructor(
    private readonly backend: IndexBackend<E>,
    planted?: {
      items: Record<string, E>;
      erasedOwners: Record<string, number>;
      seq: number;
      bootId: number;
    }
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
    this.bootId = planted?.bootId ?? 0;
  }

  /** This replica's boot id: the owner of every ledger row it writes. */
  get liveBootId(): number {
    return this.bootId;
  }

  /** The upload sessions' rows, in the store this index lives in (slice 3). */
  get sessions(): UploadSessionStore {
    return this.backend.sessions;
  }

  /**
   * The live ledger rows of `kind` (of `ownerKey` when given), every replica's, as of this section -
   * the rows of a process that no longer runs already deleted. Inside a section only.
   */
  ledgerRows(kind: LedgerKind, ownerKey?: string): LedgerRow[] {
    if (!this.open) throw ledgerOutsideSection();
    if (!this.ledgerLoaded) throw new LedgerNotLoadedError();
    const out: LedgerRow[] = [];
    for (const row of this.ledgerView.values()) {
      if (row.kind === kind && (ownerKey === undefined || row.ownerKey === ownerKey)) out.push(row);
    }
    return out;
  }

  /**
   * Writes one ledger row in the open section - in the SAME transaction as the check that granted it,
   * so no replica can pass the same budget in between. Inside a section only. `sessionId`: the upload
   * session the reservation is granted to, whose end releases it ({@link LedgerRow.sessionId}).
   */
  reserve(
    kind: LedgerKind,
    ownerKey: string,
    bytes: number,
    issuedAt: number | null,
    sessionId: string | null = null
  ): LedgerHandle {
    if (!this.open) throw ledgerOutsideSection();
    if (!this.ledgerLoaded) throw new LedgerNotLoadedError();
    if (!ERASED_OWNER_KEY_REGEX.test(ownerKey)) throw new IndexKeyError('ledger owner', ownerKey);
    const row: LedgerRow = {
      id: randomUUID(),
      bootId: this.bootId,
      kind,
      ownerKey,
      bytes,
      issuedAt,
      sessionId,
    };
    this.sectionInserts.set(row.id, row);
    this.ledgerView.set(row.id, row);
    let released = false;
    return {
      id: row.id,
      release: () => {
        if (released) return;
        released = true;
        this.releaseLedgerRow(row.id);
      },
    };
  }

  /**
   * Releases every ledger row granted to upload session `sessionId`, in the open section - so the
   * release is written in the same transaction as whatever else the section writes (the entry a
   * completing session registers). Inside a ledger section only.
   *
   * @returns how many rows were released
   */
  releaseSessionReservations(sessionId: string): number {
    if (!this.open) throw ledgerOutsideSection();
    if (!this.ledgerLoaded) throw new LedgerNotLoadedError();
    let released = 0;
    for (const row of this.ledgerView.values()) {
      if (row.sessionId !== sessionId) continue;
      this.releaseLedgerRow(row.id);
      released += 1;
    }
    return released;
  }

  /** The one-way release of a {@link LedgerHandle}: in this section, or queued for the next one. */
  private releaseLedgerRow(id: string): void {
    this.sectionInserts.delete(id);
    this.ledgerView.delete(id);
    this.pendingReleases.add(id);
    if (this.open) return;
    // Outside a section: the next one writes it. ONE flushing section is queued at a time - every
    // section writes every pending id, so releases asked before it starts all ride on it.
    if (this.flushQueued) return;
    this.flushQueued = true;
    this.enqueue(() => undefined, { ledger: true, flush: true }).catch((err: unknown) => {
      this.logger.error(
        `[LEDGER] ${this.pendingReleases.size} released ledger row(s) not written: the section writing them failed - the next section of this replica writes them: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    });
  }

  /**
   * A COPY of the ledger as this replica sees it after its last section, its own releases applied -
   * for an assertion in a spec, never for a decision.
   */
  ledgerCopy(): LedgerRow[] {
    return [...this.ledgerView.values()];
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
   * Boots the replica: refuses when the `import` mark is absent ({@link judgeImportMark}), then loads
   * every row. `freshStart` is the local stack and the CI boot only. Called once, before the service
   * answers anything.
   */
  async boot(freshStart = false): Promise<void> {
    this.bootId = await this.backend.acquireBoot();
    this.logger.log(`[LEDGER] boot ${this.bootId} holds its liveness lock`);
    const state = await this.backend.boot(freshStart);
    this.itemTable.replace(state.items);
    this.erasedTable.replace(state.erasedOwners);
    this.seq = state.seq;
    this.logger.log(
      `[INDEX] ${Object.keys(state.items).length} entries and ${Object.keys(state.erasedOwners).length} erased-owner record(s) loaded from Postgres, watermark ${state.seq}`
    );
  }

  /**
   * The sweep's call, past the privacy horizon: deletes the removal rows older than `olderThanMs`
   * (raising the `reaped` mark a lagging replica reloads by). A trimmed tombstone or a forgotten
   * erased-owner record stops being on this host within the horizon.
   */
  async reapRemovals(olderThanMs: number): Promise<number> {
    const reaped = await this.backend.reapRemovals(olderThanMs);
    if (reaped > 0)
      this.logger.log(`[INDEX] ${reaped} removal row(s) older than the horizon reaped`);
    return reaped;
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
  section<T>(body: () => T, options: SectionOptions = {}): Promise<T> {
    return this.enqueue(body, options);
  }

  /** The queue behind {@link section}; `flush` marks the one section a release queued. */
  private enqueue<T>(body: () => T, options: SectionOptions & { flush?: boolean }): Promise<T> {
    const run = this.queue.then(() => {
      return this.runSection(body, options);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async runSection<T>(
    body: () => T,
    options: SectionOptions & { flush?: boolean }
  ): Promise<T> {
    if (options.flush) this.flushQueued = false;
    let result!: T;
    let releasing: string[] = [];
    // Pending releases are written by any section; reading the ledger with them keeps this replica's
    // own liveness checked at every section that writes the ledger for a reason of its own.
    const readLedger = options.ledger === true || this.pendingReleases.size > 0;
    try {
      const transacted = this.backend.transact(
        this.seq,
        (changes) => {
          if (changes.reclaimed.length > 0) {
            // A process that held these rows no longer runs (its liveness lock is free): what it
            // reserved or counted as running died with it. Never an orderly stop, which deletes its own.
            const boots = [...new Set(changes.reclaimed.map((r) => r.bootId))].join(', ');
            this.logger.warn(
              `[LEDGER] ${changes.reclaimed.length} ledger row(s) of boot(s) ${boots} released: their liveness lock is free, so the process that wrote them no longer runs - after a Postgres restart or a terminated session that boot logged "lost its liveness lock" and exited (the expected pair); without that line it was killed`
            );
          }
          if (changes.ended.length > 0) {
            this.logger.debug(
              `[LEDGER] ${changes.ended.length} reservation(s) of ended upload session(s) released`
            );
          }
          if (changes.ledger) {
            this.ledgerView = new Map(changes.ledger.map((row) => [row.id, row]));
            for (const id of this.pendingReleases) this.ledgerView.delete(id);
          }
          this.ledgerLoaded = changes.ledger !== null;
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
            this.ledgerLoaded = false;
          }
          if (isThenable(result)) {
            throw new Error(
              'a media index section must be synchronous - its body returned a promise'
            );
          }
          releasing = [...this.pendingReleases];
          const writes: IndexWrites<E> = {
            items: this.itemTable.writes(),
            erasedOwners: this.erasedTable.writes(),
            ledger: { inserts: [...this.sectionInserts.values()], deletes: releasing },
          };
          return writes;
        },
        readLedger ? this.bootId : null
      );
      this.seq = await transacted;
    } catch (err) {
      this.itemTable.rollback();
      this.erasedTable.rollback();
      // An insert whose commit failed may have landed with its answer lost: deleted by the next
      // section, as a release is (a no-op when it never landed). Its handle never left the section.
      for (const id of this.sectionInserts.keys()) {
        this.pendingReleases.add(id);
        this.ledgerView.delete(id);
      }
      this.sectionInserts.clear();
      throw err;
    }
    this.sectionInserts.clear();
    for (const id of releasing) this.pendingReleases.delete(id);
    // A release asked while this section was in flight stays pending: its own section writes it.
    for (const id of this.pendingReleases) this.ledgerView.delete(id);
    this.itemTable.undo.clear();
    this.erasedTable.undo.clear();
    return result;
  }

  /**
   * At shutdown: the sections in flight settle, then this boot's ledger rows are deleted, then the
   * store is released (its liveness lock with it). Idempotent.
   */
  close(): Promise<void> {
    // Once: the drain on SIGTERM and the module's destroy hook may both ask.
    this.closing ??= this.closeOnce();
    return this.closing;
  }

  private closing?: Promise<void>;

  private async closeOnce(): Promise<void> {
    await this.queue;
    try {
      const released = await this.backend.releaseBoot(this.bootId);
      if (released > 0) {
        this.logger.log(
          `[LEDGER] boot ${this.bootId} stops: ${released} ledger row(s) of the uploads it still counted released`
        );
      }
    } catch (err) {
      // Not lost: the liveness lock goes with the store below, and the next section of any replica
      // deletes the rows of a boot whose lock is free.
      this.logger.error(
        `[LEDGER] boot ${this.bootId} could not release its ledger rows at stop - the next section of another replica reclaims them: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
    await this.backend.close(this.bootId);
    this.logger.log('[INDEX] closed');
  }

  /** Specs: the sections in flight, settled. */
  async settle(): Promise<void> {
    await this.queue;
  }
}

/** The live rows of a whole reload, as a map. */
function liveOf<V>(rows: Array<IndexRow<V>>): Record<string, V> {
  const out = Object.create(null) as Record<string, V>;
  for (const [key, value] of rows) if (value !== null) out[key] = value;
  return out;
}

/** Thrown by {@link judgeFreshMark} when the operator's one-shot may not write the `import` mark. */
export class FreshMarkRefusedError extends Error {
  constructor(reason: string) {
    super(`[INDEX] mark-fresh-index REFUSED: ${reason}`);
    this.name = 'FreshMarkRefusedError';
  }
}

/**
 * THE ONE JUDGEMENT of the operator's `mark-fresh-index` one-shot, shared by both stores. An empty
 * index beside a populated media bucket is a catalogue that names none of its objects: it must never
 * be accepted silently. So the mark is written only when
 *  - it is not already there (then: `already`, nothing written),
 *  - the index tables hold NO row (`maxSeq` 0): rows without a mark mean a lost import, not a new estate,
 *  - and the bucket holds no object, or the operator named the exact count they saw (`acknowledged`).
 */
export function judgeFreshMark(facts: {
  markPresent: boolean;
  maxSeq: number;
  bucketObjects: number;
  acknowledged: number | null;
}): 'already' | 'mark' {
  if (facts.markPresent) return 'already';
  if (facts.maxSeq > 0) {
    throw new FreshMarkRefusedError(
      `the index tables hold rows (up to seq ${facts.maxSeq}) but no import mark: a lost import, not a new estate - restore a database that carries the mark`
    );
  }
  if (facts.bucketObjects > 0 && facts.acknowledged !== facts.bucketObjects) {
    throw new FreshMarkRefusedError(
      `the media bucket holds ${facts.bucketObjects} object(s) that the empty index would not name (they would answer 404, and with MEDIA_ORPHAN_RECLAIM_APPLY on they are re-registered as unclassified private entries that the classification pass and the idle or reclaim rules can later delete). Re-run with --acknowledge-bucket-objects=${facts.bucketObjects} only if that is expected`
    );
  }
  return 'mark';
}
