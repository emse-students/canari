/**
 * `Cache-Control` of a per-group JSON read whose answer a caller DECIDES ON (membership guards, stray
 * sweeps, discovery): `no-cache` means "keep it, but ask before every reuse", so the browser sends
 * `If-None-Match` with the weak ETag Express derives from the EXACT body and an unchanged answer costs
 * a 304, never a stale reuse. Without any `Cache-Control` the browser never revalidated at all (dev
 * reading 2026-12-24: zero 304 in 239 requests). `private`: the body speaks for the caller, so no shared
 * cache keeps it. Never `max-age`: that would serve a roster older than the request.
 *
 * Not for an answer whose HEADERS carry meaning a 304 would not refresh (`mls/groups/:id` is read
 * `no-store` by its caller for its `Date`; the pull is `no-store` for its paging headers).
 */
export const REVALIDATE_CACHE_CONTROL = 'private, no-cache';
