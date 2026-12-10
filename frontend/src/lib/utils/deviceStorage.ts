/**
 * WP-DEVICESTORAGE-1: measures and manages how much of the device Canari is using.
 *
 * Two genuinely different measurement paths, not a false uniform abstraction over them:
 * - The media/logo Cache Storage buckets are measured and cleared the SAME way on every
 *   platform (Cache Storage API works inside the Tauri WebView too), and are always safe to
 *   clear. `mediaCacheBytes` is the CIPHERTEXT bucket alone: the set the member's cap governs
 *   (`mediaCacheCap.ts`), so the figure shown beside the cap is the one the app enforces. The
 *   association logos (immutable, a few KB each, never capped) are counted with the local data.
 * - Message history and the MLS encryption state are measured differently per platform: native
 *   reads real file sizes via a Rust command (`get_local_storage_usage`), while the web build has
 *   no per-database size API and falls back to `navigator.storage.estimate()`'s origin-wide total
 *   minus the (precisely measured) cache size. `mls.bin` is reported separately ONLY on native,
 *   and must never be offered by a "clear cache" action - it is identity and key material.
 */

import { isTauriRuntime } from '$lib/utils/openExternal';
import { invoke } from '@tauri-apps/api/core';
import {
  CIPHER_CACHE_NAME,
  LEDGER_CACHE_NAME,
  dropMediaCacheLedgerMemory,
} from './mediaCacheLedger';
import { CACHE_NAME as ASSOCIATION_LOGO_CACHE_NAME } from './associationLogoCache';

/**
 * The buckets this panel measures and clears. BOTH ARE KEYED BY A CONTENT: an encrypted media id
 * and an immutable `/api/media/public/<mediaId>` logo. User avatars are NOT here and must not come
 * back: their URL names a person, so they are the browser's HTTP cache to keep and to expire
 * (`userAvatarCache.ts`).
 */
const MEDIA_CACHE_NAMES = [CIPHER_CACHE_NAME, ASSOCIATION_LOGO_CACHE_NAME];

/** The ciphertext bucket: the set the cap governs. */
const CAPPED_BUCKETS = [CIPHER_CACHE_NAME];
/** The logo bucket: measured, cleared, never capped. */
const UNCAPPED_BUCKETS = [ASSOCIATION_LOGO_CACHE_NAME];

export interface DeviceStorageUsage {
  /** The ciphertext media bucket, the set the cap governs - always safe to clear. */
  mediaCacheBytes: number;
  /** Message history, the local database and the association logos. On native this excludes
   * `mls.bin`; on web it is `estimate()`'s total minus the media cache, so it also includes the MLS
   * IndexedDB store there. */
  messagesBytes: number;
  /** `mls.bin` size - native only. Always `null` on web, where it is not separately measurable
   * and is folded into `messagesBytes` instead (never omitted from the total, never offered as
   * clearable). */
  encryptionStateBytes: number | null;
  /** Sum of the three above - the number to show as "total used by Canari". */
  totalBytes: number;
}

/** Sums the Content-Length of every entry across the given Cache Storage buckets. */
async function measureCacheStorageBytes(names: readonly string[]): Promise<number> {
  if (typeof caches === 'undefined') return 0;

  let total = 0;
  for (const name of names) {
    let cache: Cache;
    try {
      cache = await caches.open(name);
    } catch {
      continue;
    }
    const requests = await cache.keys();
    for (const request of requests) {
      const response = await cache.match(request);
      if (!response) continue;
      const contentLength = response.headers.get('content-length');
      if (contentLength) {
        total += parseInt(contentLength, 10) || 0;
        continue;
      }
      // No Content-Length header (rare, but happens for some opaque/synthetic responses) -
      // read the body itself. Already fully on disk in the cache, so this costs no network.
      total += (await response.clone().blob()).size;
    }
  }
  return total;
}

/** Deletes every media/logo Cache Storage bucket. Never touches messages or `mls.bin`. */
export async function clearMediaCache(): Promise<void> {
  if (typeof caches === 'undefined') return;
  await Promise.all([...MEDIA_CACHE_NAMES, LEDGER_CACHE_NAME].map((name) => caches.delete(name)));
  // The ledger described what was just deleted: the page's copy of it goes too.
  dropMediaCacheLedgerMemory();
}

/**
 * Reports how much local storage Canari is using, split into the categories above.
 * Never throws: an unmeasurable platform/browser combination reports zeros rather than failing
 * the whole Settings page.
 */
export async function getDeviceStorageUsage(): Promise<DeviceStorageUsage> {
  const mediaCacheBytes = await measureCacheStorageBytes(CAPPED_BUCKETS);
  const logoBytes = await measureCacheStorageBytes(UNCAPPED_BUCKETS);

  if (isTauriRuntime()) {
    try {
      const usage = await invoke<{
        messages_bytes: number;
        encryption_state_bytes: number;
        other_bytes: number;
      }>('get_local_storage_usage');
      const messagesBytes = usage.messages_bytes + usage.other_bytes + logoBytes;
      const encryptionStateBytes = usage.encryption_state_bytes;
      return {
        mediaCacheBytes,
        messagesBytes,
        encryptionStateBytes,
        totalBytes: mediaCacheBytes + messagesBytes + encryptionStateBytes,
      };
    } catch {
      // Fall through to reporting just the cache - better than failing the whole panel.
      return {
        mediaCacheBytes,
        messagesBytes: logoBytes,
        encryptionStateBytes: null,
        totalBytes: mediaCacheBytes + logoBytes,
      };
    }
  }

  let totalOriginBytes = 0;
  try {
    const estimate = await navigator.storage?.estimate?.();
    totalOriginBytes = estimate?.usage ?? 0;
  } catch {
    totalOriginBytes = 0;
  }
  // The media cache is a subset of the origin total (the logos stay in "everything else"); never
  // let rounding/timing between the two measurements (taken a moment apart) produce a negative
  // "everything else".
  const messagesBytes = Math.max(0, totalOriginBytes - mediaCacheBytes);
  return {
    mediaCacheBytes,
    messagesBytes,
    encryptionStateBytes: null,
    totalBytes: mediaCacheBytes + messagesBytes,
  };
}
