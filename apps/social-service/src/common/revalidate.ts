/**
 * `Cache-Control` of a per-scope JSON read whose answer a caller DECIDES ON (a key group's reference,
 * a roster): `no-cache` means "keep it, but ask before every reuse", so the browser sends
 * `If-None-Match` with the weak ETag Express derives from the EXACT body and an unchanged answer
 * costs a 304 with no body, never a stale reuse. Without any `Cache-Control` the browser never
 * revalidated at all. `private`: the body speaks for the caller, so no shared cache keeps it. Never
 * `max-age`: that would serve a roster older than the request.
 *
 * Twin of `apps/chat-delivery-service/src/utils/revalidate.ts`; the request count of a boot is
 * unchanged, what is saved is the body of every unchanged answer.
 */
export const REVALIDATE_CACHE_CONTROL = 'private, no-cache';
