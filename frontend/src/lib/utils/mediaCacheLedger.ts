/**
 * THE LEDGER OF THE MEDIA CACHE: what each cached ciphertext weighs and when it was last used - the
 * facts `mediaCacheCap.ts` needs to keep the cache under its cap, least recently used first.
 *
 * WHERE IT LIVES. In a second Cache Storage bucket, {@link LEDGER_CACHE_NAME}: one body-less
 * response per cached object, under the SAME key as the ciphertext, the two facts in its headers.
 * Cache Storage keeps no per-entry time, size or recency, so something has to; a bucket beside the
 * ciphertext needs no database to open, enumerate in a wipe or migrate, and it is cleared by the
 * same gesture (`clearMediaCache`). It is device-wide, like the cache it describes.
 *
 * A COPY IN MEMORY, THE BUCKET AS THE TRUTH. Hits refresh recency in memory (the stored time moves
 * once a day), so the map is read from the bucket the first time it is asked and kept. But a PLAN is
 * never made from that copy alone: every enforcement pass re-reads the bucket first
 * (`refreshFromBucket`, inside the lock), because another tab may have written or evicted copies
 * since. A tab planning from its stale map would see a copy another tab just wrote as unrecorded,
 * give it `lastUsed` 0 and evict it first: a race that heals by downloading again is still a defect.
 * Reading the records is headers only, never a body, so the pass stays cheap. Where memory and the
 * bucket both know a copy, the newer time wins (a hit not yet stored must not be lost).
 *
 * A COPY WITH NO RECORD IS COUNTED AND EVICTED FIRST. A ciphertext an older build wrote has no
 * record, and a record can be lost with a crash between the two writes. `reconcileLedger` gives such
 * a copy a record with `lastUsed` 0 (the oldest there is), so the cap counts it and evicts it before
 * any copy it has seen used. The cost of the weight (one body read) is paid once per copy.
 *
 * ENFORCEMENT RUNS after each download write, on a change of the cap, and once at start-up
 * (`+layout.svelte`): a device already over its cap comes under it without waiting for a download.
 *
 * THE RECENCY WRITE IS PER DAY, like the touch report (`mediaTouch.ts`): a hit refreshes the
 * in-memory time at once and the stored one at most once per calendar day, so scrolling through
 * pictures writes to the cache by DAYS, not by renders. After a reload the order is therefore
 * exact to the day, which is all an LRU over weeks needs.
 */
import { appendLog } from './sessionLog';
import { planEviction, readMediaCacheCap, type LedgerRecord } from './mediaCacheCap';

/** The ciphertext bucket; `deviceStorage.ts` measures and clears it, `mediaBlobCache.ts` fills it. */
export const CIPHER_CACHE_NAME = 'canari-media-ciphertext-v1';
/** The ledger bucket beside it. */
export const LEDGER_CACHE_NAME = 'canari-media-ledger-v1';

const H_BYTES = 'x-canari-bytes';
const H_USED = 'x-canari-used';
const DAY_MS = 24 * 60 * 60 * 1000;

/** The key a ciphertext is cached under; the ledger uses the same one. */
export function cipherCacheKey(baseUrl: string, mediaId: string): string {
  return `${baseUrl.replace(/\/$/, '')}/__cached__/media/${encodeURIComponent(mediaId)}`;
}

/**
 * The form a cache reports a key in: `Cache.keys()` answers absolute URLs, so the ledger's map is
 * keyed by those, and a key given relative to the page is resolved the same way before it is used.
 */
function absoluteKey(key: string): string {
  return new URL(key, globalThis.location?.href ?? 'http://localhost/').href;
}

let loaded: Promise<Map<string, LedgerRecord>> | null = null;
/** What the ledger bucket holds, so a hit's recency is persisted once per day, not per render. */
const persistedUsed = new Map<string, number>();
let enforcing: Promise<void> | null = null;
let enforceAgain = false;
/**
 * THE ONE LOCK over everything that changes which copies exist: a download's write (the copy and its
 * record, together) and an enforcement pass. They never overlap, so a pass can never see a copy that
 * is stored and not yet recorded, and so never queues a fresh download as the oldest of all.
 */
let lock: Promise<unknown> = Promise.resolve();

function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = lock.then(fn, fn);
  lock = run.catch(() => undefined);
  return run;
}

function toResponse(record: LedgerRecord): Response {
  return new Response(null, {
    headers: { [H_BYTES]: String(record.bytes), [H_USED]: String(record.lastUsed) },
  });
}

/** Reads a record; the headers an older build also wrote (confirmation, window) are ignored. */
function fromResponse(res: Response): LedgerRecord | null {
  const bytes = Number(res.headers.get(H_BYTES));
  const lastUsed = Number(res.headers.get(H_USED));
  if (![bytes, lastUsed].every(Number.isFinite)) return null;
  return { bytes, lastUsed };
}

/** Writes one record to the bucket; a failure is said and costs only that record's persistence. */
async function persist(key: string, record: LedgerRecord): Promise<void> {
  try {
    const cache = await caches.open(LEDGER_CACHE_NAME);
    await cache.put(key, toResponse(record));
    persistedUsed.set(key, record.lastUsed);
  } catch (err) {
    appendLog(`[MEDIA_CAP] ledger record not written: ${String(err)}`);
  }
}

/** The in-memory ledger, read from the bucket the first time. */
async function ledger(): Promise<Map<string, LedgerRecord>> {
  loaded ??= (async () => {
    const map = new Map<string, LedgerRecord>();
    try {
      const cache = await caches.open(LEDGER_CACHE_NAME);
      for (const request of await cache.keys()) {
        const res = await cache.match(request);
        const record = res ? fromResponse(res) : null;
        if (record) {
          map.set(request.url, record);
          persistedUsed.set(request.url, record.lastUsed);
        }
      }
    } catch (err) {
      appendLog(`[MEDIA_CAP] ledger not readable: ${String(err)}`);
    }
    return map;
  })();
  return loaded;
}

/**
 * Makes `records` agree with the ledger bucket, the durable state another tab may have changed: a
 * record the bucket no longer holds is dropped, one only the bucket holds is adopted, and for one
 * both hold the newer `lastUsed` wins. Called inside the lock before every plan, so a plan always
 * comes from durable state and an unrecorded copy is one NO tab has recorded.
 */
async function refreshFromBucket(records: Map<string, LedgerRecord>): Promise<void> {
  const durable = new Map<string, LedgerRecord>();
  try {
    const cache = await caches.open(LEDGER_CACHE_NAME);
    for (const request of await cache.keys()) {
      const res = await cache.match(request);
      const record = res ? fromResponse(res) : null;
      if (record) durable.set(request.url, record);
    }
  } catch (err) {
    // Unreadable bucket: plan from what this tab knows rather than evict nothing for ever.
    appendLog(`[MEDIA_CAP] ledger not re-read, planning from memory: ${String(err)}`);
    return;
  }
  for (const key of records.keys()) {
    if (!durable.has(key)) {
      records.delete(key);
      persistedUsed.delete(key);
    }
  }
  for (const [key, record] of durable) {
    const known = records.get(key);
    if (known && known.lastUsed >= record.lastUsed) continue;
    records.set(key, known ? { bytes: record.bytes, lastUsed: record.lastUsed } : record);
    persistedUsed.set(key, record.lastUsed);
  }
}

/**
 * Gives every ciphertext that has no record one with `lastUsed` 0 (evicted first), weighing it from
 * its Content-Length or, failing that, its body. Drops a record whose ciphertext is gone, so the
 * total never counts bytes the cache no longer holds.
 */
async function reconcileLedger(records: Map<string, LedgerRecord>): Promise<void> {
  const cipher = await caches.open(CIPHER_CACHE_NAME);
  const present = new Set<string>();
  for (const request of await cipher.keys()) {
    present.add(request.url);
    if (records.has(request.url)) continue;
    const res = await cipher.match(request);
    if (!res) continue;
    const declared = Number(res.headers.get('content-length'));
    const bytes = declared > 0 ? declared : (await res.blob()).size;
    const record = { bytes, lastUsed: 0 };
    records.set(request.url, record);
    await persist(request.url, record);
  }
  const ledgerCache = await caches.open(LEDGER_CACHE_NAME);
  for (const key of records.keys()) {
    if (present.has(key)) continue;
    records.delete(key);
    persistedUsed.delete(key);
    await ledgerCache.delete(key);
  }
}

/**
 * A ciphertext is written by a download: `write` stores the copy and its record follows, both under
 * the lock, so no enforcement pass can run between the two (a pass there would find the copy with
 * no record and evict it first). The cap is enforced right after. A `write` that throws leaves no
 * record and the error goes to the caller.
 */
export async function recordCipherWritten(
  key: string,
  bytes: number,
  write: () => Promise<void>,
  now = Date.now()
): Promise<void> {
  await exclusive(async () => {
    await write();
    const record = { bytes, lastUsed: now };
    (await ledger()).set(absoluteKey(key), record);
    await persist(key, record);
  });
  void enforceMediaCacheCap();
}

/** A cached ciphertext was read: refreshes its recency, in memory at once, stored once a day. */
export async function recordCipherUsed(key: string, now = Date.now()): Promise<void> {
  const id = absoluteKey(key);
  const record = (await ledger()).get(id);
  if (!record) return;
  record.lastUsed = now;
  if (now - (persistedUsed.get(id) ?? 0) >= DAY_MS) await persist(id, record);
}

/** A ciphertext was deleted from the cache for another reason: its record goes with it. */
export async function forgetCipher(key: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  const id = absoluteKey(key);
  (await ledger()).delete(id);
  persistedUsed.delete(id);
  try {
    await (await caches.open(LEDGER_CACHE_NAME)).delete(id);
  } catch (err) {
    appendLog(`[MEDIA_CAP] ledger record not dropped: ${String(err)}`);
  }
}

/**
 * Brings the cache under the member's cap, now. COALESCED: a call while one runs asks for one more
 * pass after it, so a burst of downloads costs two passes at most and none runs beside another.
 * Never throws: an eviction that fails leaves the cache as it was, said once in the log.
 */
export function enforceMediaCacheCap(): Promise<void> {
  if (typeof caches === 'undefined') return Promise.resolve();
  if (enforcing) {
    enforceAgain = true;
    return enforcing;
  }
  enforcing = (async () => {
    try {
      do {
        enforceAgain = false;
        await exclusive(enforceOnce);
      } while (enforceAgain);
    } catch (err) {
      appendLog(`[MEDIA_CAP] enforcement failed: ${String(err)}`);
    } finally {
      enforcing = null;
    }
  })();
  return enforcing;
}

async function enforceOnce(): Promise<void> {
  const cap = readMediaCacheCap();
  if (cap === null) return;
  const records = await ledger();
  await refreshFromBucket(records);
  await reconcileLedger(records);
  const plan = planEviction(records, cap);
  // What each candidate's time was when the plan was made: a copy read during the pass's awaits is
  // no longer the least recently used, and is skipped rather than evicted from a stale plan.
  const planned = new Map(plan.evict.map((key) => [key, records.get(key)?.lastUsed]));
  let evicted = 0;
  if (plan.evict.length > 0) {
    const cipher = await caches.open(CIPHER_CACHE_NAME);
    for (const key of plan.evict) {
      const current = records.get(key);
      if (!current || current.lastUsed !== planned.get(key)) {
        // appendLog, not a debug line: it is a decision (the plan wanted this copy gone and it was
        // kept), it is rare (it needs a read inside the pass's own awaits, so it is no per-download
        // line), and a report of "the cache stayed over its cap" needs it to be explained.
        appendLog('[MEDIA_CAP] copy used during the pass, kept');
        continue;
      }
      try {
        const deleted = await cipher.delete(key);
        await forgetCipher(key);
        if (deleted) {
          evicted++;
        } else {
          // Another tab evicted it first: nothing of ours was freed, so it is not counted.
          appendLog('[MEDIA_CAP] copy already gone when evicted, not counted');
        }
      } catch (err) {
        appendLog(`[MEDIA_CAP] eviction of one copy failed: ${String(err)}`);
      }
    }
  }
  // ONE LINE PER PASS THAT DID SOMETHING; a pass that found the cache under its cap says nothing
  // (owner web log `1.8.3`: 110 identical lines, one per download).
  if (evicted > 0) {
    appendLog(
      `[MEDIA_CAP] ${evicted} cached media evicted (LRU), ${plan.totalBytes} bytes held before, cap ${cap}`
    );
  }
}

/** Forgets the in-memory ledger, after a wipe emptied the buckets (and between tests). */
export function dropMediaCacheLedgerMemory(): void {
  loaded = null;
  persistedUsed.clear();
  enforceAgain = false;
  // The lock and a running pass are NOT reset: a pass in flight still holds the lock, and a fresh
  // one would let the next pass start beside it. `enforcing` clears itself when its pass ends.
  lock = lock.then(
    () => undefined,
    () => undefined
  );
}
