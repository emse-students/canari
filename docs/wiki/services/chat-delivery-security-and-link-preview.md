# chat-delivery: PIN verifier, the outbound-fetch guard and its endpoints

## Purpose

The part of `chat-delivery-service` that guards two things: the account-wide PIN verifier (the server
never sees a PIN), and every server-side fetch of a URL a user chose (link preview, preview image,
link safety, GIF relay). It does not build the preview card (see
[chat-delivery-link-preview](chat-delivery-link-preview.md)) and it holds no message content.

## Where it lives

| What | Path |
| --- | --- |
| PIN, preview, image proxy, safety routes | `apps/chat-delivery-service/src/controllers/security.controller.ts` |
| SSRF guard, undici dispatcher, HTML/oEmbed parsing | `src/utils/url-guard.ts` |
| Safe Browsing client | `src/utils/safe-browsing.ts` |
| Bounded TTL/LRU cache | `src/utils/ttl-cache.ts` |
| Image/GIF tickets | `src/utils/previewTicket.ts` |
| GIF routes | `src/controllers/gif-search.controller.ts`, `gif-media.controller.ts`, `src/utils/gif-media.ts` |
| PIN tables | `pin_verifier`, `pin_reset_attempt` (entities `pin-verifier.entity.ts`, `pin-reset-attempt.entity.ts`) |
| Client callers | `frontend/src/lib/utils/checkLinkSafety.ts`, `openExternal.ts`, `previewImageProxy.ts` |

## How it works today

### Routes

| Method | Path | Guard | Purpose |
| --- | --- | --- | --- |
| POST | `/api/mls/security/pin-check` | header auth + user throttle | Compare or register the PBKDF2 verifier |
| GET | `/api/mls/security/pin-salt/:userId` | header auth | The account salt (mints one, with an empty-verifier placeholder row, when none exists) |
| GET | `/api/mls/security/pin-status/:userId` | header auth | `{ registered }`: true only for a non-empty verifier |
| POST | `/api/mls/security/pin-change` | header auth | Replace the verifier, given the old one |
| POST | `/api/mls/security/pin-reset` | header auth + user throttle | "Forgot PIN": delete the verifier and purge the device footprint |
| POST | `/api/mls/security/pin-reset-fence` | header auth + user throttle | Settle the fate of a reset attempt whose answer was lost |
| GET | `/api/mls/link-preview/ticket` | header auth | Mint the image ticket and the GIF ticket |
| GET | `/api/mls/link-preview?url=` | header auth | Page preview (cached). Asked by the SENDER's device while the person types a link (compose time), not by readers ([below](#sender-side-previews-owner-2026-12-30)); an old message's reader still asks |
| GET | `/api/mls/link-preview/image?url=&t=` | ticket | Proxy a preview image or favicon |
| POST | `/api/mls/link-safety/hashes` | header auth | `{ prefixes }` in, `{ hashes }` out: the full hashes Google holds for 4-byte prefixes ([below](#link-safety-by-partial-hash-owner-2026-12-30)) |
| GET | `/api/mls/link-safety?url=` | header auth | `{ unsafe }` from Google Safe Browsing. LEGACY: builds below `1.12.6` only ([legacy-compatibility](../legacy-compatibility.md#the-link-safety-check-by-full-url-and-the-reader-fetched-preview-2026-12-30)) |
| GET | `/api/mls/gifs?q=&page=` | header auth + user throttle (60/min) | GIF search and trending, asked of KLIPY with `KLIPY_API_KEY` |
| GET | `/api/mls/gifs/media?url=&t=` | day-long GIF ticket + per-address throttle (600/min) | One GIF from KLIPY's CDN, relayed |

The GIF mechanism seen from the client is in [chat](../frontend/modules/chat.md).

### PIN verifier

- The client sends a PBKDF2-SHA-256 verifier derived from the PIN and user id; the raw PIN is never sent.
- `pin-check` answers `registered`, `ok`, `mismatch`, `stale-salt` or `not-set`. `intent: 'create'`
  registers a verifier; `intent: 'unlock'` on an account with none answers `not-set`; a client sending no
  intent registers (the shim is listed in [legacy-compatibility](../legacy-compatibility.md)).
- Registration is one conditional write pinned to the row that was read (`UPDATE ... WHERE verifier = ''`
  on the placeholder, `INSERT ... ON CONFLICT DO NOTHING` otherwise). A write lost to a replaced row
  answers `stale-salt`.
- A reset attempt id is 64 lowercase hex: the first 32 are `pinSaltPrefix(salt)`, the last 32 a nonce
  (`PIN_RESET_ATTEMPT`). `pin-reset` deletes the verifier (the commit point), and in the SAME transaction
  clears the revocation markers and deletes the database rows of the devices that held a key package
  (`purgeAtCommitPoint`). Outcomes: `applied`, `superseded`, `fenced`.
- Group-member rows are kept: the user stays a member and is re-added once a fresh device registers.
  Community channels and social data are untouched (their keys do not derive from the PIN).
- Redis routes the purge leaves behind are recorded as `device_routes_owed` rows in the same transaction,
  dropped after the commit by `MessagingService.dropOwedRoutes` (and again by the fence when it reads
  `applied`); the hourly stale-device GC retires the rows.
- Every purged device except the asking one is told `pin_reset_elsewhere`.
- `LEGACY_UNSALTED_VERIFIER` marks a PIN chosen before salts: it reads as registered, and its next
  `pin-check` re-registers the PIN typed.

### The outbound-fetch guard

`assertSafeExternalUrl` (`utils/url-guard.ts`) refuses non-http(s) schemes, embedded credentials,
`localhost`, and any host resolving to a non-public address. `isPrivateIpAddress` covers RFC 1918, loopback,
`0.0.0.0/8`, CGNAT, benchmark and reserved blocks, multicast, and on IPv6 the unspecified address, the whole
`fe80::/10`, unique-local and multicast; any form embedding an IPv4 (`::ffff:a.b.c.d`, hex form,
`::a.b.c.d`, NAT64) is judged on the embedded address; an unparseable host counts as private.
`unbracketHost` strips the brackets `URL.hostname` keeps on an IPv6 literal before the literal check.

Two barriers: the URL check above, with redirects walked by hand (`redirect: 'manual'`, one walk
`fetchThroughCheckedHops`, 3 hops for a page, 5 for an image, each hop re-validated), and
`ssrfSafeDispatcher`, which re-checks at connect time through undici's `lookup` (`ssrfSafeLookup`) so the
socket reaches the validated IP.

`OUTBOUND_BUDGET_MS` (4000) arms the endpoint's `AbortController` for the whole operation and the
dispatcher's connect, headers and body timeouts for each leg.

### Link preview endpoint

`GET /mls/link-preview` hashes the URL (`urlCacheKey`, SHA-256: a query string may carry a credential),
answers from `previewCache`, else runs `resolveLinkPreview` (payload building is on the
[link-preview page](chat-delivery-link-preview.md)).

| Cache | Capacity | TTL |
| --- | --- | --- |
| preview, success | 500 | 6 h |
| preview, refused (400: 404, non-HTML, over 1 MB, redirect to a private address) | same cache | 10 min |
| preview, unreachable (502) | not stored | - |
| proxied image (only bodies <= 256 KB) | 200 | 6 h |
| Safe Browsing verdict | 1000 (`TtlCache<boolean>`) | see below |

Answers carry `Cache-Control: private, max-age=21600`; unreachable and unexpected answers `no-store`.

### Link safety endpoint

`GET /mls/link-safety` runs `assertSafeExternalUrl` (for the cache key) then `checkSafeBrowsing`, whose
verdict has a `kind`: `answered`, `refused`, `unavailable`, `unconfigured`.

| Case | Result | TTL |
| --- | --- | --- |
| clean verdict | not flagged | 30 min |
| flagged | flagged | Google's `cacheDuration` (longest wins) |
| no `GOOGLE_SAFE_BROWSING_API_KEY` | not flagged, `unconfigured` | 5 min |
| network error, 5xx, 429 | not flagged, `unavailable`, WARN | 5 min |
| 400 | not flagged, `unavailable`, ERROR with Google's status, not counted | 5 min |
| 401/403 | not flagged, `refused`, ERROR with Google's `error.status`/`message`, counted | 1 h (`REFUSAL_TTL_MS`) |

The route sends `Cache-Control: public, max-age=<ttl>`. `reportSafeBrowsing` (daily, `app.controller.ts`,
not in the boot sweep) prints `[SAFE_BROWSING] refusals=N` per replica, at ERROR when N > 0.

Client side, `openExternal()` is the only gate: it calls `confirmUnsafeLinkIfNeeded`, which shows a
danger-styled confirm only at the click on a flagged link. `checkLinkSafety` dedups concurrent asks with a
`Map<string, Promise<boolean>>`.

### Link safety by partial hash (owner, 2026-12-30)

Charter principle 1 (your messages are yours): a link shared in an end-to-end conversation must not reach
the service or Google in clear when somebody opens it. `POST /mls/link-safety/hashes` takes up to 30
`prefixes` (8 lowercase hex characters, the first 4 bytes of a SHA-256) and asks Google's v4
`fullHashes:find` (`lookupFullHashes`, `safe-browsing.ts`; v5 `hashes:search` is the later move, the v4
call needs no new key). It answers the full hashes Google lists under those prefixes; the DEVICE compares them
with its own, so a prefix shared by an unrelated page is a collision only the device discards.

The device half is `frontend/src/lib/utils/safeBrowsingHash.ts`: Google's canonicalisation (repeated
unescape, host lower-cased and its address forms normalised, `.` and `..` resolved, escaping of bytes
<= 32, >= 127, `#` and `%`), then the host suffixes (up to five components, never the bare TLD) crossed with the
exact path and query, the exact path, and the root plus three directories: at most 30 expressions. The test
file asserts Google's published canonicalisation and expression examples and the FIPS `abc` SHA-256 vector.

Caches are per prefix (`TtlCache<string[]>(5000)`, shared by every caller since a prefix names no address);
the TTL is Google's `negativeCacheDuration` for a clean answer (30 min when absent), the shortest match
`cacheDuration` for a listed one, and the short failure TTL for an unavailable Google. Failure modes are those
of the old route: no key, a network error, a timeout or a 5xx is an empty list (fail open, WARN), a 401/403 is
`refused` (ERROR, counted for the daily report), a 400 is `refused` too (below). Prefixes are never logged.
Nginx logs a POST with no query string, so nothing of a prefix reaches an access log. The warning dialog and
its confirmation are unchanged. The route is behind `HeaderAuthGuard` and a per-user throttle (60 a minute),
and only an ANSWER is cached per prefix: a 429, a 5xx, a refusal or a missing key is not "clean". A Google 400
is counted as a refusal (`refused`, ERROR, in the daily `[SAFE_BROWSING] refusals=N`), because the prefixes
are validated before the call, so a 400 can only mean our request shape is wrong. **A refusal opens a 60-second window** (`noteFullHashRefusal`, `safe-browsing.ts`): the first logs the ERROR, and for the rest of the window every call answers `refused` WITHOUT calling Google or logging again, still counted in `refusalsSinceReport`, so a dead key costs one call and one line a minute per replica, not one per tap of every user. This is a RATE BOUND on a failing dependency, never a correctness clock: a wrong window means one more refused call, and the answer stays "no hashes" (fail open). The throttle and its limit are pinned by `throttle-keys.spec.ts`.

**What this does and does not hide.** The service and Google receive no address, but a set of prefixes lets a
holder of CANDIDATE addresses confirm that one of them was opened (hash it, compare). A hostile service can
suppress a warning (answer an empty list) but can never forge a match: the device compares full hashes it
computed itself.

### Sender-side previews (owner, 2026-12-30)

The Signal model: `GET /mls/link-preview` used to be called by EVERY reader of a message, so the service
learned who looked at which link. Now the SENDER's device makes it while the person types: `ChatComposer` tells
`notifyComposeText` (`frontend/src/lib/linkPreview/senderLinkPreview.ts`) about every change, which after a
`COMPOSE_DEBOUNCE_MS` rest fetches the draft's first external link (the latest link wins, a superseded fetch is
aborted; not a GIF, not an in-app link): one relay call for the page, one through the image relay for the cover,
which is re-encoded to 640 px (`compressImage`, metadata cleaned) and uploaded as an ordinary encrypted
`ephemeral` attachment. Title, description, site name and the cover's `MediaRef` (key included) travel in
`TextMsg.link_preview` / `ReplyMsg.link_preview` (field 3, `LinkPreviewMsg`), inside the MLS or community
payload. THE SEND NEVER WAITS FOR IT: `sendChatMessage` reads `sealedPreviewForSend` synchronously before its first
await - a finished preview is sealed, anything else (pending, failed, a forward or a quick reply that had no
compose box) is the bare `{ url }` marker. The fetch is bounded by `PREVIEW_BUDGET_MS` (6 s). A draft never sent
leaves an `ephemeral` blob for the idle sweep.

Three states are told apart on the wire: a preview (the card is drawn from the message, offline, with no
request, not even a favicon); `url` alone (the sender could not make one: the bare host card, still no
request); and no field at all (a message from before, or from a build below `1.12.6`: the reader's card
asks the relay as before, [legacy](../legacy-compatibility.md#the-link-safety-check-by-full-url-and-the-reader-fetched-preview-2026-12-30)).
A hostile SENDER can write whatever it likes in the title, the description and the cover, but the card's host
label comes from the URL the reader sees, never from the preview. **Size:** a sealed preview adds a title,
a description, a site name and a cover `MediaMsg` (media id, a 32-byte key, a 12-byte IV, mime and size:
roughly 150 to 900 bytes), so against the 256-byte padding steps of the sealed-sizes change (#5555) a link
message with a preview lands in a larger bucket than the same text with none: an observer of sizes can tell
"a link with a rich preview" from a bare one. Accepted, and said here rather than padded away. **A reader
still contacts the media service** to download the encrypted cover (it learns that this account fetched an
opaque blob, not which link). **Quick replies**: the native quick reply (`build_text_app_message`, `proto_fields.rs`) has no webview to fetch
a preview, so a reply holding an external link carries the bare `{url}` marker (first link, trimmed like the TS side; GIF, `<url>` and code-span links skipped; simpler than the TS rule, harmless because a reader honours the marker only when its own first link equals it), tested by `a_quick_reply_with_a_link_carries_the_bare_marker`. **Reuse:** a ready
preview is keyed by link and reused by any send of that link among the last five, in any conversation, so two
conversations of the same sender can carry the same sealed cover. An edit keeps the preview while the first link is unchanged and turns it into the bare marker when the link
moves, never into "absent". The preview lives in the envelope (`linkPreview`), the outbox entry and the
salon unsent ledger, so a retry, a reload and the native mirror seal the same bytes. The card is
`LinkPreviewCard`'s `sealed` prop; the feed's public posts pass none and keep fetching.

### Preview image proxy

`GET /mls/link-preview/image` verifies the ticket (`verifyPreviewTicket`, 5-minute buckets), runs the guard
and the redirect walk with a 5 s timeout, then accepts only `image/*` that is not SVG, at most 3 MB
(checked on `content-length` and on the received body). Refusals are bodiless: 401 bad ticket, 400 bad URL,
404/502 upstream, 415 type, 413 size, 502 unreachable. Headers go through `writeRelayedImageHeaders`
(`nosniff`); the answer is `public, max-age=21600`. The client rewrites `og:image` and every favicon
candidate through `previewImageProxy.ts` and skips URLs already on Canari's origin.

### GIF relay

`gif-media.controller.ts`: KLIPY's CDN only, no query on the upstream call, streamed, 12 MiB ceiling
(`GIF_MEDIA_MAX_BYTES`), byte cache 24 h (64 MiB total, 4 MiB per entry), single-flight, 16 fetches in
flight (`busy` 503 beyond). `gifTicket` has a 24 h bucket and is returned by the ticket route.

## Rules in force

- A PIN is registered only when the client says it is creating one, because an unlock keypad drawn by
  mistake must not store the first PIN typed, unconfirmed.
- `pin-status` counts only a non-empty verifier, because the `pin-salt` placeholder is not a PIN.
- A PIN route is the account's own: a global admin is not exempt (`assertSelf`), because a PIN is its
  holder's alone and a reset purges their devices.
- The verifier deletion is the reset's commit point and the device purge is in the same transaction,
  because the client settles a lost answer from the attempt's fate and the salt, which must prove
  nothing was done when the salt is unchanged.
- A link preview is a user-controlled fetch: the URL guard AND the connect-time lookup both apply, because
  one barrier alone is bypassed by a redirect or DNS rebinding.
- Every call site uses `ssrfSafeFetch`, never `dispatcher:` on the global `fetch`, because Node's bundled
  undici and the `undici` package disagree on the dispatch handler and every call fails as a bare `fetch failed`
  (`url-guard.spec.ts` pins `ESSRFBLOCKED` for `localhost`).
- Only an answer may be cached and only an answer may be a 400; failing to reach the site is
  `UpstreamUnreachableError`, typed at the throw, a 502, never cached, because a transient outage
  replayed as "your request was malformed" blames the caller.
- A resolver failure other than `ENOTFOUND`/`ENODATA` (for example `EAI_AGAIN`) is
  `UpstreamUnreachableError` (502, one WARN), because it is a passing hiccup and not a bad URL; any other
  error from the lookup is rethrown as our bug.
- An unexpected error in the preview path is a 500 logged at ERROR, neither cached nor blamed on the caller.
- The outbound timeout is set on the dispatcher and the abort signal from one constant, because a stated
  budget that is not the one that fires is a comment.
- The preview answer is `private`, because it is authenticated and a MiGallery card can name a private
  album's title and place.
- The caches are per process, because the service runs as one instance; replication would cost hit rate,
  never correctness.
- Preview images are proxied, because an `<img>` pointed at the remote host would tell that site each
  reader's IP and the moment they scrolled to a message of an end-to-end encrypted conversation.
- The image proxy and the safety route need a session or ticket, because an unauthenticated proxy or
  Safe Browsing lookup is free capacity for anyone.
- The ticket gates the image route instead of a header guard, because an `<img src>` carries no
  `Authorization` header.
- SVG is never relayed, because it can carry script and would be served from Canari's origin.
- Link safety is its own endpoint, because a page with a broken `<title>` must not take the verdict down
  with the metadata fetch; it fails open, because a check that cannot answer must not become an outage
  for every link; a refusal (401/403) is distinct and counted, because it means our configuration is dead.
- The safety gate lives in `openExternal`, not in the components that render a link, because a
  capture-phase handler on Tauri opens URLs through `openExternal` directly and would bypass any
  per-component check.
- No per-site "shell page" detector exists, because a rule narrow enough to avoid false positives cannot
  catch a shell with non-empty title, description and image, and a defence with false positives is worse
  than none; the fix for such a site is its user agent (`LINK_PREVIEW_USER_AGENT`, one browser-shaped
  string with our bot name, used by every outbound preview call).
- Text fields are decoded once through `decodeHtmlEntity` and never twice, because the card renders text.

## How to verify

- `url-guard.spec.ts`, `url-guard.dns.spec.ts`, `url-guard.oembed.spec.ts`, `safe-browsing.spec.ts`,
  `ttl-cache.spec.ts`, `previewTicket.spec.ts`, `security.controller.spec.ts`,
  `security.controller.link-preview.spec.ts`, `pin-registration.integration.spec.ts`,
  `pin-reset-attempt.integration.spec.ts`, `gif-media.controller.spec.ts`, `gif-search.controller.spec.ts`
  (in `apps/chat-delivery-service/src`), `frontend` `checkLinkSafety.test.ts`, `openExternal.test.ts`,
  `previewImageProxy.test.ts`.
- Log tags: `[LINK_PREVIEW]`, `[LINK_PREVIEW_IMAGE]`, `[LINK_SAFETY]`, `[SAFE_BROWSING]`, `[PIN_RESET]`.

## See also

- [chat-delivery](chat-delivery.md) (index), [link preview cards](chat-delivery-link-preview.md)
- [legacy-compatibility](../legacy-compatibility.md), [durable-rules](../durable-rules.md)
