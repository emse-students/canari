# The host WAF capped request bodies at 10 MiB (measured 2026-10-10), 50 MiB since 2026-12-13

**Fact.** On the production host (`canari.emse.fr`), a school-managed host-level **WAF** in front of
the origin (configuration we do not own) drops every request
whose body exceeds **10 485 760 bytes (10 MiB)**, for every user, on every connection. The client gets a
**403 with an HTML body** (a ban page, 5.75 KB), after the whole body has been sent.
It is not a slow-link problem and no retry changes it.

## Evidence

- **The user's console export** (`console-export-2026-10-10_1-8-22.log`, production web, 13.4 MB PDF):
  `[media] encryptAndUpload: application/pdf, 14049945 bytes, single block`, an XHR `POST
  /api/media/upload` answered **403 in ~1 s** with that HTML page, then the outbox logged `transient
  failure (attempt N): MediaUploadError: media upload failed (403 ) - <!DOCTYPE html>` and retried in a
  loop; the bubble spun for ever.
- **curl, by the coordinator**: a 1 KB POST gets the origin's own `401` JSON; a 14 MB POST gets
  `100-continue` then the `403` ban page.
- **The host's own log** records the drop as a body-size violation at exactly 10485760 bytes.
- **Do not probe it again with big bodies from a workstation**: each one is an alert on a school-managed
  security stack. Reproduce with
  the mock instead (`media.bodyBudget.test.ts`).

## What the app does about it (WP-OFF-8, [offline-and-weak-network](../frontend/offline-and-weak-network.md#13-audit-of-2026-10-10-a-13-mb-attachment-on-a-poor-link-and-what-navigation-waits-for))

- **No body over 8 MiB is built.** `utils/mediaRequestLimits.ts`: `GATEWAY_MAX_BODY_BYTES` = 10 MiB (the
  host) and `MEDIA_REQUEST_BODY_BUDGET_BYTES` = 8 MiB, the single-request ceiling and the chunk size
  (2 MiB left for the multipart envelope). A bigger ciphertext takes the existing chunked route
  (`upload/chunk/init`, chunks, `complete`); `fetchUpload` refuses to send a body over the host limit.
  The media-service 100 MB chunked policy and 50 MB `maxBytes` are unchanged.
- **A refusal is an answer, never transient.** `MediaUploadError` carries status and origin (HTML =
  `gateway`); the outbox ends the entry with `refused` / `too-large` (an error bubble with the delete
  action and a notice in the thread). A gateway 403 HTML page is `blocked`: PARKED, not ended (a ban is time-limited), with retry + delete, never auto-retried. Other gateway
  statuses are retried. A failed chunk session is released with `DELETE /api/media/upload/chunk/:id`.
- **Raise the constants only after the host's limit is raised AND re-measured.**

## What else POSTs a big body

Everything chat, salon, post, comment, reel and camera goes through `MediaService.encryptAndUpload` and is
covered. **Covered by a client cap, not the chunk route** (2026-10-17): the association document vault, `uploadRaw`
(avatars, community icons), the `associations/api.ts` logos, product, partnership and event images and the
`forms/api.ts` banners and question images call `assertWithinRequestBudget` (`mediaRequestLimits.ts`), which
refuses a body over 8 MiB BEFORE any byte leaves with a typed `RequestBodyTooLargeError`; the callers show its
Paraglide message (`chat_media_too_large`) through `uploadFailureText`. A cap and not chunks because these
endpoints take one multipart POST and an image or an icon has no reason to be that large; a vault document
over 8 MiB still needs the chunk route and is refused with the same message. The encrypted backup is a
download, not a POST. MLS blobs and history are small JSON/protobuf frames.

## The host limit is 50 MiB since 2026-12-13, and the app keeps its 8 MiB

**2026-12-13, by the owner's order** (for MinoWiki, whose editor posts one whole file per request), the
host's AppSec body limit was raised from 10 MiB to **50 MiB**: a local AppSec config added beside the
default one, the original acquisition file kept as a backup. It applies to the whole host, Canari
included. The owner informs the school IT department himself, after the fact: the standing rule is still
that a security setting on that host waits for their written agreement, asked BEFORE, so this change is
theirs to keep or revert. Measured after it: an 11 MB POST to the wiki reaches the application (its own
`401`) instead of the ban page, and Canari answers `200`.

**Canari changes nothing.** The 8 MiB request budget and the chunked route stay as they are: they work
under either limit, and a limit the host's owners may put back is not one the app can lean on. The
constants move only if the 50 MiB limit is confirmed by the school IT department AND re-measured on
Canari's own routes, the rule above.

## The WAF's own timeouts are the host's, not the app's (measured 2026-12-14)

The host log (read-only, from 2026-10-08 to 2026-12-14) holds three kinds of WAF error. None of them is an app defect:

- **808 lines** `Error checking auth for API key ... context deadline exceeded ..., extending cache duration`. The WAF's check against its own local decision service timed out, after its default auth timeout of 200 ms. The WAF kept its cached authorisation, and nothing was refused.
- **23 lines** `Error performing request ... context deadline exceeded`. The same local service did not answer while a request was being inspected. That request passed uninspected, because the WAF fails open.
- **Under ten lines** `Failed to process request body` (`multipart: NextPart: EOF`, `bufio: buffer full`, an XML syntax error). These are bodies the WAF could not parse. `buffer full` is the body-size limit above.

The timeouts are the WAF's configuration and capacity, on a host the school IT department owns. Canari changes nothing for them: its requests are answered either way. **What would make them the app's:** a request refused, or delayed past its own timeout, that coincides with one of these lines.
