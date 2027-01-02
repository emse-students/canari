# chat-delivery: link safety by partial hash and sender-side previews (2026-12-30)

Split from [the security page](chat-delivery-security-and-link-preview.md) (page budget). The two owner decisions of
2026-12-30 that keep a shared link from reaching the server: the device asks Safe Browsing by 4-byte hash prefixes, and
the SENDER fetches the preview once and seals it into the message.

## Link safety by partial hash (owner, 2026-12-30)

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

**`answered` (2027-01-01 review).** The answer is `{ hashes, answered }`. `answered: false` means at least one prefix got
no verdict from Google (outage, refusal, missing key): an empty `hashes` is then the absence of an answer. The device
treats the link as UNCHECKED (a WARN naming the host only, nothing cached), never as clean; a match in the cached part
still warns. Every answer, cached or fresh, carries `Cache-Control: no-store`.

## Sender-side previews (owner, 2026-12-30)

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

## The live check on dev, 2027-01-02

Web, dev on `1.12.6-alpha.6`, two test accounts in one direct conversation, both the unsafe test address
`https://testsafebrowsing.appspot.com/s/phishing.html` and `https://example.com/`, each tapped by sender and receiver.

- **What left the device: PASS.** Each tap made one `POST /api/mls/link-safety/hashes` whose body held `prefixes`
  only (6 for the test address, 1 for `example.com`), no address. Answered 201.
- **Google's verdict: NOT TAKEN.** All 4 answers were `{"hashes":[],"answered":false}` and the server logged
  `[LINK_SAFETY_HASHES] no answer from Google (unconfigured)` 4 times: the `development` environment holds no
  `DEV_GOOGLE_SAFE_BROWSING_API_KEY`. The unsafe test address opened with no confirmation, as did `example.com`.
  That half was then taken from production instead (next bullet).
- **Google's half, from production: PASS (2027-01-02).** The exact `fullHashes:find` body the server builds
  (same client, threat types, platform and entry type, one base64 4-byte prefix) was sent from inside the
  production chat-delivery container with its own key, nothing printed but the verdict: `http 200`, one match,
  the test address's FULL hash listed, `SOCIAL_ENGINEERING`. So the request shape and the production key are
  right; the device-side comparison (a hash sharing only the prefix does not warn, `answered:false` is unchecked)
  is covered by `checkLinkSafety.test.ts`. Dev itself still checks nothing until it holds its own key
  ([owed](../backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks)).
- **A missing key writes no `[SAFE_BROWSING]` ERROR** and is not in the daily `refusals=N`: a check of this route
  reads the `no answer from Google` WARN.
- **Sender-side preview: PASS.** The sender made one `GET /api/mls/link-preview` per link while composing; the
  receiver made 0 while displaying both messages, and drew the `example.com` card with its title.
- A message from a build older than `1.12.6` carries no preview field, so its reader still asks the relay (above):
  that is the documented behaviour, not a bare host card, and it was not exercised here.

## See also

- [chat-delivery security, PIN and link endpoints](chat-delivery-security-and-link-preview.md)
- [legacy compatibility](../legacy-compatibility.md#the-link-safety-check-by-full-url-and-the-reader-fetched-preview-2026-12-30)
