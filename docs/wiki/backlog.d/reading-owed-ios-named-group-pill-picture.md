## P2 - Reading owed - iOS: the header pill of a named group draws its picture

target: 1.12.6
deferred: 2026-12-27 owner-decision: owner, 2026-12-27, "Reporter encore a la 1.12.5" (not a regression).
deferred: 2026-12-27 hardware-absent: the bench iPhone is not detected over USB, so no iOS reading can be taken.
deferred: 2026-12-31 hardware-absent: the bench iPhone is still not detected over USB on 2026-12-31 (usbmux lists no device), and the stable moves to 2027-01-01 by owner decision; no iOS reading can be taken before it.

_2026-12-27: moved to `1.12.5` owner, 2026-12-27: "Reporter encore à la 1.12.5" (the bench iPhone is not detected). Not a regression._

Deferred from 1.12.3 (owner, 2026-12-23): the bench iPhone was not reachable over USB; not a regression.

_2026-12-21: retargeted from `1.12.1` by the owner: the bench iPhone was off that evening and the stable shipped read on the Mi 9T and dev ([decision](../decisions/2026-12-21/stable-1-12-1-without-the-iphone.md)). Not a regression._

_2026-12-23: deferred again, to `1.12.3`, by the lead: the bench iPhone was still not connected ([decision](../decisions/2026-12-23/stable-1-12-2-deferred-readings.md)). Not a regression._
reading-bucket: E
reading-when: next-alpha
reading-procedure: On the bench iPhone, signed in, open a named group that has a picture: the glass pill shows the picture (light and dark) beside the name, and so does the list row; a named group with no picture and an unnamed group are unchanged. On the Mi 9T, the same named group shows its picture in the chat header. PASS on both deletes this entry. A list row falling back to initials while the picture exists means the media server refused CORS for the WebView origin (the image failed in CORS mode): read the response headers of one public media URL.

Read on `1.11.2-alpha.1` (twice, readings): the glass pill of a NAMED group with a picture drew only the name. **Cause found:** `GroupAvatar` hands its `<img>` the public media URL, which on the native apps is another origin; `avatarBitmap.ts` refuses a photo the canvas may not read (it would taint it) and so rasterised nothing. An unnamed group draws member faces (blob URLs), which is why only the named case failed.

**The fix is at the image, with no second request:** `GroupAvatar`'s `<img>` now carries `crossorigin="anonymous"`, so it loads only in CORS mode (media-service allows the WebView origins) and its pixels are clean; `avatarBitmap.ts` draws a loaded CORS-mode image as it is. A `fetch` of the same URL was rejected as a design: the `<img>` loaded it without an `Origin` header, so the HTTP cache could answer the fetch from an entry with no `Access-Control-Allow-Origin`, and the WebView's own `fetch` (this read is kept native, `shouldUseNativeFetch`) would refuse it. Tests: `avatarBitmap.test.ts` and `GroupAvatar.crossorigin.svelte.test.ts`; each fails without its half.
