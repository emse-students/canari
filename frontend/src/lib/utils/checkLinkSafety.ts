import { m } from '$lib/paraglide/messages';
import { apiFetch } from '$lib/utils/apiFetch';
import { deliveryUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';
import { hashLink } from '$lib/utils/safeBrowsingHash';
import { showConfirm } from '$lib/stores/confirm.svelte';

/**
 * Client side of WP-SAFELINK-1, by PARTIAL HASH (owner, 2026-12-30): the device canonicalises the
 * address, hashes every expression Google may list it under and sends `chat-delivery-service` only
 * the 4-byte prefixes (`POST mls/link-safety/hashes`). The service relays them to Google and answers
 * the full hashes it holds; the DEVICE compares them with its own, so neither the service nor Google
 * ever sees the address - which a link shared in an end-to-end conversation is owed. A confirmation is
 * asked only when a hash matches.
 */

/**
 * Deduped per href for the page's lifetime - both `AppLink` and `LinkPreviewCard` may ask about
 * the same URL around the same time. The server's own cache of prefixes (`mls/link-safety/hashes`) is what actually
 * decides freshness across page loads; this Map only avoids firing the request twice at once.
 */
const safetyCache = new Map<string, Promise<boolean>>();

/**
 * Answers "not flagged" for a lookup that could not be made, and FORGETS it.
 *
 * The distinction the cache must keep is between an answer and the absence of one. A verdict may
 * be reused; a failure may not, because caching it converts one network blip into "this URL is
 * never checked again" - for the whole life of the page, which on mobile is days. The server keeps
 * the same distinction with a short `FAILURE_TTL_MS`, and a client cache that outlives it would
 * silently defeat it.
 */
function hostForLog(href: string): string {
  try {
    return new URL(href).hostname;
  } catch {
    return 'unparseable';
  }
}

function failOpen(href: string, why: string): boolean {
  safetyCache.delete(href);
  // WARN, not debug: a failed check shows NO warning for a link that may be dangerous, so its rate is
  // the measure of how often the protection is off. Only the host is logged, never the address.
  Log.w('checkLinkSafety', `lookup failed for ${hostForLog(href)} (${why}) - failing open`);
  return false;
}

/** True if `href` is flagged unsafe. Fails open (returns false) on any network or server error -
 * a safety check that cannot answer must never block a link, only skip the warning. */
export function checkLinkSafety(href: string): Promise<boolean> {
  const cached = safetyCache.get(href);
  if (cached) return cached;

  const promise = (async () => {
    try {
      // `apiFetch`, not `fetch`: the route is behind a guard since 2026-09-10, and nginx's
      // `auth_request` identifies a caller from the `Authorization` header alone - a bare
      // same-origin fetch would spend Canari's Safe Browsing quota for anybody who asked.
      const { full, prefixes } = await hashLink(href);
      const res = await apiFetch(`${deliveryUrl()}/api/mls/link-safety/hashes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefixes }),
      });
      if (!res.ok) return failOpen(href, `status ${res.status}`);
      const data = (await res.json()) as { hashes?: unknown; answered?: unknown };
      const returned = Array.isArray(data.hashes) ? data.hashes : [];
      // A prefix shared by an unrelated page returns a hash that is not ours: only a full match counts.
      const flagged = returned.some((hash) => typeof hash === 'string' && full.has(hash));
      if (flagged) {
        // The line that says the warning is about to be shown (host only, never the address).
        Log.w('checkLinkSafety', `match found for ${hostForLog(href)} - showing the warning`);
        return true;
      }
      // `answered: false` is the service saying some prefix got NO verdict from Google: an empty list is
      // then the absence of an answer, so the link is UNCHECKED, not clean, and nothing is cached.
      if (data.answered === false) return failOpen(href, 'the service had no verdict for a prefix');
      return false;
    } catch (e) {
      return failOpen(href, String(e).slice(0, 80));
    }
  })();

  safetyCache.set(href, promise);
  return promise;
}

/**
 * Resolves to `true` when it is fine to proceed with navigating to `href` - either the link is
 * not flagged, or the user confirmed anyway. Only ever prompts once the check comes back
 * positive: the warning belongs at the point of navigation intent, not decorating every link.
 */
export async function confirmUnsafeLinkIfNeeded(href: string): Promise<boolean> {
  const unsafe = await checkLinkSafety(href);
  if (!unsafe) return true;

  return showConfirm(m.link_safety_warning_message(), {
    confirmLabel: m.link_safety_continue_button(),
    danger: true,
  });
}
