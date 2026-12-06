/**
 * The media index's rows in memory: the store the SPECS give {@link MediaIndex}, with the semantics
 * of `PostgresIndexBackend` (rows after a watermark, one `seq` per section, NULL as a removal, the
 * `import`, `snapshot` and `reaped` marks, the file judged by the same {@link judgeFile} and
 * merged by the same {@link mergeRows}, the upload ledger whose rows of a dead boot every section
 * deletes - a boot is alive while it is in {@link MemoryIndexBackend.liveBoots}, what a spec ends with
 * {@link MemoryIndexBackend.kill}, as a process's death frees its lock). Each call runs to
 * completion in one synchronous run, which is what the advisory lock gives the real store. One
 * instance shared by two `MediaIndex` replicas is how a spec shows two processes seeing each other's
 * writes. Never wired into the module: no estate keeps its index in a process.
 */
import {
  MediaIndex,
  canonical,
  judgeFile,
  mergeRows,
  type BootResult,
  type IndexBackend,
  type IndexChanges,
  type IndexRow,
  type IndexWrites,
  type LedgerRow,
  type UnstampedFile,
  LivenessLostError,
} from './media-index';
import { MemoryUploadSessionStore } from './upload-session-store';

/** One stored row: its value (NULL a removal), its seq, and when it was last written (ms). */
interface StoredRow<V> {
  value: V | null;
  seq: number;
  at: number;
}

export class MemoryIndexBackend<E> implements IndexBackend<E> {
  readonly entries = new Map<string, StoredRow<E>>();
  readonly erased = new Map<string, StoredRow<number>>();
  /** The `media_index_marks` rows. */
  readonly marks: {
    import: { seq: number; digest: string } | null;
    snapshot: number;
    reaped: number;
  } = { import: null, snapshot: 0, reaped: 0 };
  /** How many sections committed a write: what a spec counts instead of file writes. */
  commits = 0;
  /** The `media_upload_ledger` rows, by id. */
  readonly ledger = new Map<string, LedgerRow>();
  /** The boots whose liveness lock is held: Postgres's `pg_locks`, here. */
  readonly liveBoots = new Set<number>();
  /** The upload sessions' rows (slice 3): a claim of a boot not in {@link liveBoots} is free. */
  readonly sessions = new MemoryUploadSessionStore((bootId) => this.liveBoots.has(bootId));
  private lastBoot = 0;
  /** The store's clock, in ms: a spec moves it to age the rows. */
  now: () => number = () => Date.now();

  private maxSeq(): number {
    let max = 0;
    for (const row of this.entries.values()) max = Math.max(max, row.seq);
    for (const row of this.erased.values()) max = Math.max(max, row.seq);
    return max;
  }

  async boot(file: UnstampedFile<E> | null): Promise<BootResult<E>> {
    const facts = {
      maxSeq: this.maxSeq(),
      importedDigest: this.marks.import?.digest ?? null,
      snapshotSeq: this.marks.snapshot,
    };
    const judged = file ? judgeFile(file, facts) : null;
    const verdict = judged?.verdict ?? null;
    // Counted BEFORE any write: the rows the rollback never saw, not the merge's own.
    let committedSinceSnapshot = 0;
    if (verdict === 'refused' || verdict === 'merge') {
      for (const row of [...this.entries.values(), ...this.erased.values()]) {
        if (row.seq > facts.snapshotSeq) committedSinceSnapshot += 1;
      }
    }
    let imported: { written: number; removed: number } | null = null;
    if (file && (verdict === 'import' || verdict === 'merge')) {
      const seq = facts.maxSeq + 1;
      const at = this.now();
      let written = 0;
      let removed = 0;
      const put = <V>(table: Map<string, StoredRow<V>>, key: string, value: V | null) => {
        const current = table.get(key)?.value ?? null;
        // Key order ignored, as jsonb's IS DISTINCT FROM ignores it.
        if (canonical(current) === canonical(value)) return;
        table.set(key, { value, seq, at });
        if (value === null) removed += 1;
        else written += 1;
      };
      if (verdict === 'merge' && judged?.base) {
        const view =
          <V>(table: Map<string, StoredRow<V>>) =>
          (key: string) => {
            const row = table.get(key);
            return row && { value: row.value, seq: row.seq };
          };
        const rows = mergeRows(
          judged.base,
          file,
          { items: view(this.entries), erasedOwners: view(this.erased) },
          file.isGone
        );
        for (const [key, value] of rows.items) put(this.entries, key, value);
        for (const [key, value] of rows.erasedOwners) put(this.erased, key, value);
      } else {
        for (const [key, value] of Object.entries(file.items)) put(this.entries, key, value);
        for (const [key, row] of this.entries) {
          if (row.value !== null && !(key in file.items)) put(this.entries, key, null);
        }
        for (const [key, value] of Object.entries(file.erasedOwners)) put(this.erased, key, value);
        for (const [key, row] of this.erased) {
          if (row.value !== null && !(key in file.erasedOwners)) put(this.erased, key, null);
        }
        // The file equals the store at this seq: a snapshot as good as one written.
        this.marks.snapshot = Math.max(this.marks.snapshot, seq);
      }
      this.marks.import = { seq, digest: file.digest };
      imported = { written, removed };
    }
    const items = Object.create(null) as Record<string, E>;
    for (const [key, row] of this.entries) if (row.value !== null) items[key] = row.value;
    const erasedOwners = Object.create(null) as Record<string, number>;
    for (const [key, row] of this.erased) if (row.value !== null) erasedOwners[key] = row.value;
    return {
      items,
      erasedOwners,
      seq: this.maxSeq(),
      facts,
      verdict,
      imported,
      committedSinceSnapshot,
    };
  }

  /** A new boot, alive from now: synchronous so {@link memoryIndex} can plant one. */
  newBoot(): number {
    this.lastBoot += 1;
    this.liveBoots.add(this.lastBoot);
    return this.lastBoot;
  }

  /** Ends a boot as a process's death does: its lock is free, its rows are anyone's to reclaim. */
  kill(bootId: number): void {
    this.liveBoots.delete(bootId);
  }

  async acquireBoot(): Promise<number> {
    return this.newBoot();
  }

  async releaseBoot(bootId: number): Promise<number> {
    let released = 0;
    for (const [id, row] of this.ledger) {
      // A session's reservation is the session's: it outlives the boot that wrote it.
      if (row.bootId !== bootId || row.sessionId !== null) continue;
      this.ledger.delete(id);
      released += 1;
    }
    // The boot stays live until `close`, as the Postgres lock lives until its connection ends.
    return released;
  }

  async markSnapshot(seq: number): Promise<void> {
    this.marks.snapshot = Math.max(this.marks.snapshot, seq);
  }

  async reapRemovals(olderThanMs: number): Promise<number> {
    const top = this.maxSeq();
    const horizon = this.now() - olderThanMs;
    let reaped = 0;
    for (const table of [this.entries, this.erased] as Array<Map<string, StoredRow<unknown>>>) {
      for (const [key, row] of table) {
        if (row.value === null && row.seq < top && row.at < horizon) {
          table.delete(key);
          reaped += 1;
          this.marks.reaped = Math.max(this.marks.reaped, row.seq);
        }
      }
    }
    return reaped;
  }

  async close(bootId: number): Promise<void> {
    // The liveness lock goes with the connection, as in Postgres.
    this.liveBoots.delete(bootId);
  }

  async transact(
    since: number,
    body: (changes: IndexChanges<E>) => IndexWrites<E>,
    ledgerOf: number | null
  ): Promise<number> {
    // A boot whose own lock is free writes nothing more to the ledger: the others read it as dead.
    if (ledgerOf !== null && !this.liveBoots.has(ledgerOf)) throw new LivenessLostError(ledgerOf);
    const items: Array<IndexRow<E>> = [];
    const erasedOwners: Array<IndexRow<number>> = [];
    // Below the reaped mark, a removal this replica never read may be gone: every live row instead.
    const whole = since < this.marks.reaped;
    const wanted = (row: StoredRow<unknown>) => (whole ? row.value !== null : row.seq > since);
    for (const [key, row] of this.entries) if (wanted(row)) items.push([key, row.value]);
    for (const [key, row] of this.erased) if (wanted(row)) erasedOwners.push([key, row.value]);
    const watermark = Math.max(since, this.maxSeq());
    // The rows of a boot whose lock is free, and of a session that is gone or completed, are deleted
    // by this section (with its commit, as the Postgres DELETE is), and never handed to the body.
    const all = ledgerOf === null ? [] : [...this.ledger.values()];
    const reclaimed = all.filter(
      (row) => row.sessionId === null && !this.liveBoots.has(row.bootId)
    );
    const ended = all.filter(
      (row) => row.sessionId !== null && !this.sessions.isOpen(row.sessionId)
    );
    const writes = body({
      items,
      erasedOwners,
      whole,
      ledger:
        ledgerOf === null
          ? null
          : all
              .filter((row) => !reclaimed.includes(row) && !ended.includes(row))
              .map((row) => ({ ...row })),
      reclaimed,
      ended,
    });
    for (const row of [...reclaimed, ...ended]) this.ledger.delete(row.id);
    for (const id of writes.ledger.deletes) this.ledger.delete(id);
    for (const row of writes.ledger.inserts) this.ledger.set(row.id, { ...row });
    if (writes.items.length + writes.erasedOwners.length === 0) return watermark;
    const seq = watermark + 1;
    const at = this.now();
    // A clone, as Postgres would hand back: the stored row shares nothing with the replica's object.
    for (const [key, value] of writes.items) {
      this.entries.set(key, { value: value === null ? null : structuredClone(value), seq, at });
    }
    for (const [key, value] of writes.erasedOwners) this.erased.set(key, { value, seq, at });
    this.commits += 1;
    return seq;
  }
}

/**
 * A replica over a {@link MemoryIndexBackend} holding `items` and `erasedOwners` - what a spec puts
 * in place of the index a service builds at boot. The maps are ADOPTED, not copied: after a call has
 * settled, the spec reads the replica's state in its own `items`. Synchronous, so a spec's plain
 * factory can call it.
 */
export function memoryIndex<E extends object>(
  items: Record<string, E> = {},
  erasedOwners: Record<string, number> = {},
  backend: MemoryIndexBackend<E> = new MemoryIndexBackend<E>()
): MediaIndex<E> {
  const at = backend.now();
  for (const [key, value] of Object.entries(items)) {
    backend.entries.set(key, { value, seq: 1, at });
  }
  for (const [key, value] of Object.entries(erasedOwners)) {
    backend.erased.set(key, { value, seq: 1, at });
  }
  return new MediaIndex<E>(backend, null, {
    items,
    erasedOwners,
    seq: backend.entries.size + backend.erased.size > 0 ? 1 : 0,
    bootId: backend.newBoot(),
  });
}
