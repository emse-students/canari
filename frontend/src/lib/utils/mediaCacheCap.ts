/**
 * THE MEDIA CACHE'S CAP: the choices, the member's pick, and the ORDER of eviction.
 *
 * `canari-media-ciphertext-v1` grew without bound. Owner decision of 2026-11-22
 * (docs/wiki/decisions/owner-decisions-of-2026-11-22.md, items 8 and 9): a default of 500 MB, the
 * member choosing 250 MB, 1 GB or unlimited. Eviction is LRU. This file is the PURE half - what to
 * evict, given what the ledger holds - so the order is pinned by a test without a Cache API.
 *
 * THE LOCAL COPY FOLLOWS THE LIMIT (owner, 2026-12-10,
 * docs/wiki/decisions/2026-12-10/media-cache-follows-the-cap.md). Every cached copy is evictable,
 * including one the server may no longer hold: the server's retention is the product rule, the
 * device cache is a cache. An earlier rule kept "possibly sole" copies whatever the cap said, and a
 * device whose such copies outweighed the cap stayed above it for ever. Nothing is exempt: the
 * app has no "keep this media" mark for the cache, and an upload still pending is not in this
 * bucket (it lives in the outbox, `db/outboxBlob.ts`).
 */

/** The choices the member is offered, in bytes; `null` is "unlimited". */
export const MEDIA_CACHE_CAP_CHOICES: readonly (number | null)[] = [
  250 * 1024 * 1024,
  500 * 1024 * 1024,
  1024 * 1024 * 1024,
  null,
];

/** What a member who never chose gets (owner, 2026-11-22). */
export const DEFAULT_MEDIA_CACHE_CAP_BYTES = 500 * 1024 * 1024;

/** Where the member's pick lives: per device, not per account, like the cache itself. */
const STORAGE_KEY = 'canari-media-cache-cap';
const UNLIMITED = 'unlimited';

/** What the ledger knows of one cached ciphertext. Times are epoch milliseconds. */
export interface LedgerRecord {
  /** The ciphertext's size. */
  bytes: number;
  /** The last time the copy was read or written on this device (LRU order); 0 = never recorded. */
  lastUsed: number;
}

/** What {@link planEviction} decided. */
export interface EvictionPlan {
  /** The cache keys to delete, least recently used first. */
  evict: string[];
  /** Bytes the ledger counts before the plan. */
  totalBytes: number;
}

/**
 * The member's cap in bytes, `null` for unlimited, the default when nothing valid is stored. A
 * stored value that is not one of the offered choices is ignored (said), never trusted.
 */
export function readMediaCacheCap(): number | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return DEFAULT_MEDIA_CACHE_CAP_BYTES;
    if (raw === UNLIMITED) return null;
    const bytes = Number(raw);
    if (MEDIA_CACHE_CAP_CHOICES.includes(bytes)) return bytes;
    console.warn(`[mediaCacheCap] stored cap ${raw} is not an offered choice - default used`);
  } catch (err) {
    // Storage unavailable: the default holds for this page, and nothing is lost by it.
    console.debug('[mediaCacheCap] cap not readable, default used', err);
  }
  return DEFAULT_MEDIA_CACHE_CAP_BYTES;
}

/** Stores the member's pick. A storage that refuses is said and leaves the previous pick in force. */
export function writeMediaCacheCap(cap: number | null): void {
  try {
    localStorage.setItem(STORAGE_KEY, cap === null ? UNLIMITED : String(cap));
    console.debug(`[mediaCacheCap] cap set to ${cap === null ? UNLIMITED : `${cap} bytes`}`);
  } catch (err) {
    console.warn('[mediaCacheCap] the cap could not be stored', err);
  }
}

/**
 * Which copies to delete so the cache fits `capBytes`: every copy is a candidate, least recently
 * used first (a copy no record ever described has `lastUsed` 0, so it goes first), as many as it
 * takes. `capBytes` `null` plans nothing.
 */
export function planEviction(
  records: ReadonlyMap<string, LedgerRecord>,
  capBytes: number | null
): EvictionPlan {
  let totalBytes = 0;
  for (const record of records.values()) totalBytes += record.bytes;
  const plan: EvictionPlan = { evict: [], totalBytes };
  if (capBytes === null || totalBytes <= capBytes) return plan;

  const candidates = [...records].sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  let remaining = totalBytes;
  for (const [key, record] of candidates) {
    if (remaining <= capBytes) break;
    plan.evict.push(key);
    remaining -= record.bytes;
  }
  return plan;
}
