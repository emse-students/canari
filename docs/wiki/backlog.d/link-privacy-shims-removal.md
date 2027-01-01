## P3 - Remove two old link-privacy routes once every phone is on 1.12.6 or later

target: 1.12.7

Two shims keep a build below `1.12.6` working after the partial-hash link safety and the sender-side previews
([legacy-compatibility](../legacy-compatibility.md#the-link-safety-check-by-full-url-and-the-reader-fetched-preview-2026-12-30)):

1. `GET /api/mls/link-safety?url=` (`getLinkSafety`, `checkSafeBrowsing`, `safeBrowsingCache`, their specs, the
   access-log redaction case and the `route-callers-exceptions.mjs` entry).
2. The reader-side fetch of `GET /api/mls/link-preview` for a chat message with no `link_preview` field
   (`LinkPreviewCard`, `sealed` absent): the card then draws the bare host with no fetch.

**Condition:** `minClientVersion` at or past `1.12.6` on both estates, read from `GET /api/version`, never inferred.
If the floor is still below it when `1.12.7` is planned, this entry moves to the version after.
