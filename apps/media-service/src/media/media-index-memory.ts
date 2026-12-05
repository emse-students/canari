/**
 * The media index's rows in memory: the store the SPECS give {@link MediaIndex}, with the semantics
 * of `PostgresIndexBackend` (rows after a watermark, one `seq` per section, NULL as a removal). Each
 * call runs to completion in one synchronous run, which is what the advisory lock gives the real
 * store. One instance shared by two `MediaIndex` replicas is how a spec shows two processes seeing
 * each other's writes. Never wired into the module: no estate keeps its index in a process.
 */
import {
  MediaIndex,
  type IndexBackend,
  type IndexChanges,
  type IndexRow,
  type IndexState,
  type IndexWrites,
} from './media-index';

export class MemoryIndexBackend<E> implements IndexBackend<E> {
  readonly entries = new Map<string, { value: E | null; seq: number }>();
  readonly erased = new Map<string, { value: number | null; seq: number }>();
  /** How many sections committed a write: what a spec counts instead of file writes. */
  commits = 0;

  private maxSeq(): number {
    let max = 0;
    for (const row of this.entries.values()) max = Math.max(max, row.seq);
    for (const row of this.erased.values()) max = Math.max(max, row.seq);
    return max;
  }

  async boot(
    snapshot: { items: Record<string, E>; erasedOwners: Record<string, number> } | null
  ): Promise<IndexState<E> & { imported: { written: number; removed: number } | null }> {
    let imported: { written: number; removed: number } | null = null;
    if (snapshot) {
      const seq = this.maxSeq() + 1;
      let written = 0;
      let removed = 0;
      for (const [key, value] of Object.entries(snapshot.items)) {
        if (JSON.stringify(this.entries.get(key)?.value) === JSON.stringify(value)) continue;
        this.entries.set(key, { value, seq });
        written += 1;
      }
      for (const [key, row] of this.entries) {
        if (row.value !== null && !(key in snapshot.items)) {
          this.entries.set(key, { value: null, seq });
          removed += 1;
        }
      }
      for (const [key, value] of Object.entries(snapshot.erasedOwners)) {
        if (this.erased.get(key)?.value === value) continue;
        this.erased.set(key, { value, seq });
        written += 1;
      }
      for (const [key, row] of this.erased) {
        if (row.value !== null && !(key in snapshot.erasedOwners)) {
          this.erased.set(key, { value: null, seq });
          removed += 1;
        }
      }
      imported = { written, removed };
    }
    const items = Object.create(null) as Record<string, E>;
    for (const [key, row] of this.entries) if (row.value !== null) items[key] = row.value;
    const erasedOwners = Object.create(null) as Record<string, number>;
    for (const [key, row] of this.erased) if (row.value !== null) erasedOwners[key] = row.value;
    return { items, erasedOwners, seq: this.maxSeq(), imported };
  }

  async close(): Promise<void> {
    // Nothing held.
  }

  async transact(
    since: number,
    body: (changes: IndexChanges<E>) => IndexWrites<E>
  ): Promise<number> {
    const items: Array<IndexRow<E>> = [];
    const erasedOwners: Array<IndexRow<number>> = [];
    for (const [key, row] of this.entries) if (row.seq > since) items.push([key, row.value]);
    for (const [key, row] of this.erased) if (row.seq > since) erasedOwners.push([key, row.value]);
    const watermark = Math.max(since, this.maxSeq());
    const writes = body({ items, erasedOwners });
    if (writes.items.length + writes.erasedOwners.length === 0) return watermark;
    const seq = watermark + 1;
    // A clone, as Postgres would hand back: the stored row shares nothing with the replica's object.
    for (const [key, value] of writes.items) {
      this.entries.set(key, { value: value === null ? null : structuredClone(value), seq });
    }
    for (const [key, value] of writes.erasedOwners) this.erased.set(key, { value, seq });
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
  for (const [key, value] of Object.entries(items)) backend.entries.set(key, { value, seq: 1 });
  for (const [key, value] of Object.entries(erasedOwners)) {
    backend.erased.set(key, { value, seq: 1 });
  }
  return new MediaIndex<E>(backend, null, {
    items,
    erasedOwners,
    seq: backend.entries.size + backend.erased.size > 0 ? 1 : 0,
  });
}
