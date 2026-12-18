import { BlobUrlPool } from '$lib/utils/blobUrlPool';

/** Exported so `deviceStorage.ts` can measure/clear it without duplicating the literal. */
export const CACHE_NAME = 'canari-association-logos-v1';

/**
 * How many logos the bucket keeps. Logos are small (tens of KB) and one is shown per association
 * the member sees, so a few hundred covers any real session; beyond it the OLDEST-WRITTEN go
 * first (`Cache.keys()` answers in insertion order). Without it the bucket only ever grew.
 */
export const LOGO_CACHE_MAX_ENTRIES = 200;

/**
 * Deletes the oldest-written entries beyond {@link LOGO_CACHE_MAX_ENTRIES}. Never throws: a failed
 * trim leaves the bucket as it was, said in the log.
 */
export async function trimLogoCache(cache: Cache, max = LOGO_CACHE_MAX_ENTRIES): Promise<number> {
  try {
    const keys = await cache.keys();
    const excess = keys.length - max;
    if (excess <= 0) return 0;
    console.log(`[associationLogoCache] ${keys.length} logos cached, evicting ${excess} oldest`);
    await Promise.all(keys.slice(0, excess).map((k) => cache.delete(k)));
    return excess;
  } catch (e) {
    console.warn('[associationLogoCache] trim failed', e);
    return 0;
  }
}

/**
 * This module's own pool - the counting is shared, the STATE is not.
 *
 * `evictDelayMs: 0` because these bytes are not worth keeping past their last holder: the delayed
 * eviction the pool defaults to exists for decrypted media, which is expensive to produce again.
 * Uncapped for the same reason it always was: the bound is how many faces are on screen.
 */
const blobs = new BlobUrlPool({ evictDelayMs: 0, maxEntries: Infinity });

/**
 * Whether this logo's blob is already held in memory, so showing it asks nothing of the network.
 * A question, not a hold: the avatar uses it to show a known logo at once instead of waiting to come
 * near the screen.
 */
export function isAssociationLogoHeld(httpUrl: string | null): boolean {
  return !!httpUrl?.trim() && blobs.has(httpUrl.trim());
}

/**
 * Resolves an association logo HTTP URL to a display URL.
 * Uses the Cache API when available so logos are kept across sessions until storage is cleared.
 * Falls back to the original URL when caching is unavailable or the fetch fails.
 */
export async function resolveAssociationLogoDisplayUrl(
  httpUrl: string | null
): Promise<string | null> {
  if (!httpUrl?.trim()) return null;
  const url = httpUrl.trim();

  const cached = blobs.tryRetain(url);
  if (cached) return cached;

  if (typeof caches === 'undefined') {
    return url;
  }

  try {
    const cache = await caches.open(CACHE_NAME);
    let response = await cache.match(url);
    if (!response) {
      const fetched = await fetch(url, { credentials: 'include', mode: 'cors' });
      if (!fetched.ok) {
        console.log('[associationLogoCache] fetch failed', fetched.status, url);
        return url;
      }
      await cache.put(url, fetched.clone());
      await trimLogoCache(cache);
      response = fetched;
    }
    const blob = await response.blob();
    if (!blob.size) {
      console.log('[associationLogoCache] empty blob', url);
      return url;
    }
    const blobUrl = URL.createObjectURL(blob);
    return blobs.retain(url, blobUrl);
  } catch (e) {
    console.log('[associationLogoCache] cache miss', e);
    return url;
  }
}

/** Decrements the ref count and revokes the blob URL when no consumer still uses it. */
export function releaseAssociationLogoDisplayUrl(httpUrl: string | null): void {
  // Trimmed exactly as the resolve side keys it, or a caller's stray space leaks a blob.
  blobs.release(httpUrl?.trim() ?? null);
}
