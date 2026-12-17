# Chat attachment menu, GIF panel and GIF relay

What this is / where the code is: composer attachment menu and GIF panel in `frontend/src/lib/components/chat/`; GIF search and relay in `apps/chat-delivery-service/src/`.

Purpose: how the composer offers ONE attachment menu, how the GIF picker takes the keyboard's place, and how a GIF travels without a reader's browser ever contacting the GIF provider (KLIPY). It is not the composer's text logic ([chat-composer.md](chat-composer.md)) nor the generic [media frame](../media-frame.md).

## Where it lives

| Area | Files |
| --- | --- |
| Attachment menu table | `frontend/src/lib/utils/chat/attachSources.ts`, test `attachSources.test.ts` |
| One surface state | `frontend/src/lib/utils/chat/composerSurface.ts` (`idle`, `menu`, `gif`, `handoff`) |
| Keyboard memory | `frontend/src/lib/stores/keyboardHeightMemory.ts`, written by `keyboardViewport` |
| Composer, panel | `frontend/src/lib/components/chat/ChatComposer.svelte`, `ComposerGifPanel.svelte`, `GifGrid.svelte`, `GifTileImage.svelte`, desktop `GifPickerModal.svelte`, `shared/GlassMenuButton.svelte` |
| Native picks (iOS) | `frontend/src/lib/utils/nativeAttachPicker.ts` (page side), `frontend/src-tauri/src/commands/picked_files.rs` (Rust), vendored plugin `src-tauri/patches/tauri-plugin-dialog` |
| GIF client helpers | `frontend/src/lib/utils/chat/gifSearch.ts`, `gifMasonry.ts`, `gifImageGate.ts`, `gifSearchCache.ts`, `frontend/src/lib/utils/gifMediaProxy.ts`, `utils/previewTicket.svelte.ts`, `utils/chat/retiredKlipyCustomerId.ts` |
| GIF drawing | `components/messages/GifEmbed.svelte`, `ReplyGifThumb.svelte`, `MessageReplyQuote.svelte`; `gifPreviewUrl` in `utils/chat/messageDisplay.ts`; comment attach in `components/posts/CommentComposer.svelte` |
| GIF server | `apps/chat-delivery-service/src/controllers/gif-search.controller.ts`, `gif-media.controller.ts`, `utils/klipy.ts`, `utils/gif-media.ts`, `utils/previewTicket.ts` |

## The attachment menu

One "+" menu, and each entry goes straight to its picker. The table is `attachSourcesFor(runtime)`:

| Runtime | Library | Camera | All files |
| --- | --- | --- | --- |
| iOS app | native photo picker (`tauri-plugin-dialog`, `pickerMode: 'media'`) | in-app camera overlay | native document picker |
| Android app, Android browser | input `image/*,video/*` | in-app camera overlay | input, `accept="*/*"` |
| iOS browser | no Canari menu: the paperclip is a `<label>` around one input, WebKit's own sheet is the menu | - | - |
| Desktop | no menu: the paperclip opens the file dialog | - | - |

The runtime comes from `attachRuntimeFrom` (compile-time target in the apps, reported OS and layout width in a browser).

The camera entry opens Canari's own CanaReel camera (`components/reels/CameraOverlay.svelte`, `destination="chat"`) as an overlay, never a system camera: no `<input capture>`, no capture intent. In a chat it takes photos only; the review button stages the photo in the composer through `onFilesSelected`, exactly like a library pick, and the member presses send (an ordinary image message). The chat camera opens without the microphone (`openPhotoCamera`). A video filmed in a chat belongs to [reels-in-chat](reels-in-chat.md); a post take belongs to [posts](posts.md).

### Native picks on iOS

The dialog plugin copies each pick (library into the caches directory, documents into the temporary directory) and returns where.

- The page then reads it by ranges: `inspect_picked_file` returns the size, `read_picked_file_range` one slice of at most `MAX_RANGE_BYTES` (8 MiB), `release_picked_file` deletes the copy.
- `nativeAttachPicker.ts` names the `File` as the picker did and types it from its extension (the picker gives no MIME type); a photo usually arrives as HEIC, which `compressImage` decodes on WebKit.

The vendored plugin copies every item into its own directory, `canari-pick-<uuid>/<name>`, through a serial queue, so a multi-file pick cannot overwrite itself. `release_picked_file` removes the emptied directory (`remove_emptied_pick_dir`), and `pickNatively` warns with how many files were not taken.

## The menu, the panel and the keyboard are one state

`composerSurface.ts` is a pure machine with four states: `idle`, `menu`, `gif`, `handoff`. Events carry a `DismissReason` (`outside`, `escape`, `back`, `close`) or a `PickTarget` (`away`, `gif`). `ChatComposer` feeds it and renders from it.

- The menu closes on a pick, a tap outside, Escape (read on `window`, since a tap leaves focus on the button), Back, the text field taking focus and the keyboard opening. `GlassMenuButton` has a controlled mode for this (`open` plus `onOpenChange` with the reason); the header's menus do not use it.
- Back is ONE history entry for the whole surface: pushed when `menu` or `gif` begins (`pushHistoryOverlay`), abandoned (its popstate absorbed) when the surface ends any other way. So a pick that opens a modal never has the modal's own entry popped by ours, and menu then GIF keeps the one entry.
- `handoff` is the panel giving its room to the keyboard after the text field is tapped. The room stays reserved until the keyboard has risen into it (`keyboardOpened`) or the field blurs (a hardware keyboard: none is coming). It ends on those facts.

### The panel takes exactly the keyboard's room

- Its height is the keyboard last measured on this device, per orientation (`keyboardHeightMemory`, kept in `localStorage`). The `keyboardViewport` snapshot carries `keyboardHeight`, the baseline height minus the visual viewport height while open: one number on every platform, since each shrinks the visual viewport. With no keyboard seen yet the panel is `DEFAULT_KEYBOARD_SHARE` (0.40) of the screen, bounded to `PANEL_MIN_PX` 240 and `PANEL_MAX_PX` 420 (`gifPanelHeight`).
- The room under the composer is `panelSpacerPx`: reserved height minus what the keyboard covers now, recomputed on the viewport event that moves the keyboard. The panel is the footer's last child.
- The 0.75rem above the keyboard is the panel's top margin, and the footer pads nothing while a panel is reserved (`.has-keyboard-panel` in `app.css`): the panel reaches the screen edge and keeps its content clear of the home indicator itself. The margin is the panel's, so no step appears when it unmounts at the end of `handoff`.
- While the panel's own search field has the keyboard up and the layer is not full screen, the panel rides above the keyboard at `SEARCH_STRIP_PX` (200 px).

### The search is the whole screen

When the panel's search takes focus, `ChatComposer` sets `gifFullscreen` and `ComposerGifPanel` lifts its content into a fixed layer (`.composer-gif-fullscreen`, `app.css`): `top: --visual-viewport-offset-top`, `height: --app-viewport-height`, the box `[data-keyboard-aware-overlay]` already uses, so no keyboard height is computed in the layer.

- The mode is sticky until the surface ends (a tap on a result blurs the search first and must not collapse the layer under the finger); the trailing control is then Close, which keeps focus.
- The layer registers with `coversScreen` so the iOS native tab bar stays away.

## The GIF grid

`GifGrid.svelte` serves both the phone panel and the desktop dialog.

- Sizes: KLIPY declares `width` and `height` per rendition and the server's `mapKlipyItems` keeps them, leaving out (and counting at warn level) a result declaring none. `gifMasonry.ts` places every tile, shortest column first, from those sizes alone, using `normalizedAspectRatio` (the clamp `MediaFrame` draws with). Only tiles near the scrolled window are mounted.
- Each tile is a [MediaFrame](../media-frame.md) with `sizing="intrinsic"` at the box the masonry gave it, a skeleton tone until the picture lands (KLIPY sends no ThumbHash). The scroller carries `scrollbar-gutter: stable`, so the grid width never changes.
- A tap sends at once, with the size of the rendition sent in the URL: `withGifSize(full.url, full.width, full.height)` writes `#cn-size=WxH`, and every reader's frame reserves that box before the GIF arrives.
- Weight: the server adds the provider's smallest rendition as an optional `tiny` when it is strictly narrower than `preview`. `pickGridRendition(gif, tileWidth)` draws the lightest rendition that still covers the tile. A comment attaches the small rendition (`commentGifRendition`), not the medium one a chat sends.
- Order: `gifImageGate` lets `GIF_THUMBNAIL_CONCURRENCY` (6) thumbnails download together, in the order tiles asked; a tile that scrolls away before its turn leaves the queue. `GifTileImage` retries a failed thumbnail once, then shows an icon. It fails at once a rendition declared over the relay ceiling.
- Reopening: `gifSearchCache` keeps pages for `GIF_PAGE_TTL_MS` (5 minutes, in memory only, 40 pages). A failed page offers a retry , and a search that does not answer within `GIF_SEARCH_TIMEOUT_MS` (10 s) counts as failed.

## The GIF search goes through Canari

`gifSearch.ts` calls chat-delivery's `GET /api/mls/gifs?q=&page=` (`gif-search.controller.ts`), which asks KLIPY with the server's `KLIPY_API_KEY` and answers `{ gifs: [{ id, preview, full, tiny? }], hasNext }`: an id, URLs with their sizes, nothing else KLIPY sends. KLIPY sees chat-delivery's address, the query and one constant `customer_id` (`KLIPY_SHARED_CUSTOMER_ID`, shared by every reader). No API key is in any bundle.

| Case | Answer |
| --- | --- |
| Malformed query or page (`GIF_QUERY_MAX_LENGTH`, `GIF_MAX_PAGE`) | 400 |
| KLIPY unreachable, non-2xx, or a 200 that is not JSON | 502 (three typed errors, three log lines) |
| No key on this estate | 503 with `code: 'gif_search_not_configured'`, logged once per process |
| Success | `Cache-Control: private, max-age=300`; failures carry none |

The client reads the CODE (`GifSearchUnavailableError`, the grid's "not configured" state): nginx and the edge answer 503 of their own when the service is down, which is a load failure.

## The GIF relay

`GET /api/mls/gifs/media?url=<KLIPY CDN URL>&t=<ticket>` (`gif-media.controller.ts`, policy in `utils/gif-media.ts`) fetches the GIF and streams it to the reader, so KLIPY sees chat-delivery's address and a `User-Agent`, never a reader's.

- The client rewrites at render time only, through one helper, `proxiedGifUrl` (and `fetchGifFile`) in `gifMediaProxy.ts`, at the places that draw or read a GIF: `GifEmbed` (the bubble, via `MessageTextBody`), `ReplyGifThumb` (a quoted GIF and the composer's reply strip), `GifGrid`, and the comment attach in `CommentComposer`.
- A sent message keeps its original KLIPY URL on the wire, so an older client renders it as it always did.

| Constant | Value | Role |
| --- | --- | --- |
| `GIF_MEDIA_MAX_BYTES` | 12 MiB | ceiling, checked on the declared length (413 before a byte is read) and on the bytes (stream cut, `too-large`) |
| `GIF_MEDIA_CACHE_ENTRY_MAX_BYTES` | 4 MiB | largest GIF the byte cache keeps |
| `GIF_MEDIA_CACHE_MAX_BYTES`, entries, `GIF_MEDIA_TTL_MS` | 64 MiB, 500, 24 h | the byte cache (`TtlCache` with a weight budget) |
| `GIF_MEDIA_MAX_IN_FLIGHT` | 16 | concurrent upstream fetches, beyond: 503 `busy` |
| `GIF_MEDIA_FETCH_DEADLINE_MS` | 30 s | whole fetch, headers and body: 504 `timed-out` before any byte |
| `GIF_MEDIA_LIMIT_PER_MINUTE` | 600 per address | `ClientIpThrottlerGuard` on nginx's `X-Real-IP` |

Request path: the URL must be https on `static.klipy.com` with no credentials, no explicit port and no query (`parseKlipyCdnUrl`), then the same SSRF guard and pinned dispatcher as the link-preview proxy (`assertSafeExternalUrl`, `ssrfSafeFetch`).

- Redirects are refused (502 `redirected`), and only `image/gif` is relayed (415 `not-gif`).
- The body streams (`Readable.fromWeb(body)`, `GifByteCounter`, `res`) with backpressure, and a reader who leaves aborts the upstream request.
- A GIF is cached only when provably whole (KLIPY declared a length and that many bytes came).
- Identical misses wait on the one fetch in flight and are answered from the cache it fills, so a small GIF sent to a group is fetched once per 24 h.
- A GIF the cache did not keep releases every waiter to fetch in parallel, and the reader's browser keeps it (`private, max-age=86400`).

Every refusal is a typed `GifMediaRefusedError` with one reason per log line (`missing-url`, `invalid-url`, `not-https`, `host-not-allowed`, `credentials`, `non-default-port`, `query-not-allowed`, `busy`, `blocked-address`, `redirected`, `upstream-not-found`, `upstream-status`, `timed-out`, `not-gif`, `empty-body`, `too-large`), answered bodyless, status from `GIF_MEDIA_REFUSAL_STATUS`.

### The ticket

The URL is an `<img src>`, so there is no Bearer and, on `tauri://localhost`, no cookie: the route is ticket-gated like the preview proxy.

- The relay ticket (`gifTicket`, HMAC label of its own, bucket `GIF_MEDIA_TICKET_BUCKET_MS`) rides on the `GET /api/mls/link-preview/ticket` answer and changes once a day, because the ticket is part of the URL the browser caches under.
- Neither kind of ticket opens the other's route (`previewTicket.spec.ts`).
- The page reads it with `gifMediaTicket()` from `previewTicket.svelte.ts` and asks for it as the composer mounts.

### Size fragment, other hosts, no ticket

- The `#cn-size` fragment is cut from the relayed `url=` and put back on the END of the rewritten URL. The frame reads the size off the message's own URL (and `measureKey` too), so the size cache does not change when the ticket does.
- Until the ticket has landed `proxiedGifUrl` answers `''`: `GifEmbed` holds its frame empty and `ReplyGifThumb` shows its `[GIF]` label.
- A GIF from any other host (`isGifUrl` matches any `.gif` URL, and tenor and giphy pages through `getGifEmbedUrl`) still loads directly in the reader's browser.

## Controlled loading and comment GIFs

`fetchGifFile` (`gifMediaProxy.ts`) reads the body as it arrives (progress) under `GIF_FETCH_TIMEOUT_MS` (25 s) and throws a typed `GifRelayError` with `failure` one of `busy` (the relay's 503), `timeout`, `too-large`, `network`, `rejected`. `CommentComposer` shows the chip at once with a progress bar, the cause in words and a retry, and holds the send button while the GIF is still arriving.

## A quoted GIF is a picture

`gifPreviewUrl(text)` in `messageDisplay.ts` is the one test of "this message is a GIF and here is its picture".

- The list preview (`[GIF]`), the thread quote (`MessageReplyQuote`) and the composer's reply strip all use it, over the same `isGifUrl` and `getGifEmbedUrl` the bubble uses.
- `ReplyGifThumb` draws it at most 5 rem tall (`max-h-20`), dimmed (`opacity-60`), boxed from the `#cn-size` fragment, and becomes `[GIF]` if it cannot load.
- A GIF reply's stored `preview` keeps the URL whole (`messaging.ts`); every other preview goes through `cutReplyPreview` (cut at `REPLY_PREVIEW_STORED_MAX`, 100, with an ellipsis, never inside an `@[` mention token).
- A quote already stored cut short is no longer a GIF URL and stays text.

## Rules in force

- **Open no file input for an entry WebKit's sheet duplicates on iOS**, because a file input accepting images or videos without `capture` always raises WebKit's own sheet, so a second menu appears; test `ChatComposer.attachMenu.svelte.test.ts`.
- **Never use `capture` or a capture intent for the camera**, because wry's capture intents split photo and video into two entries; the frontend having no `capture` input closes the path (wry's generated Kotlin is rewritten on every build, so it is never edited).
- **Never read an iOS native pick whole into the page**, because a multi-gigabyte video kills the WebView: it is read by `MAX_RANGE_BYTES` slices; owner `picked_files.rs`.
- **The picked-file commands accept only picker copies** (a file directly inside a `canari-pick-*` directory under the canonical cache or temporary directory, or under the share inbox) and compare the canonical path, because they read and delete a path the page names, and neither `..` nor a symlink may reach outside; tests in `picked_files.rs`.
- **"+" and its entries never take focus** (`menuPressKeepsFocus`, their `mousedown` is cancelled), because focus moving onto the button blurs the field, drops the keyboard under a menu that only floats, and the panel then lifts the composer back; with it keyboard and panel swap in one frame.
- **A state that ends is never ended by a timer**: `handoff` ends on `keyboardOpened` or a blur, because a clock would be wrong on a slow or hardware keyboard; test `composerSurface.test.ts` walks every event in every state.
- **A GIF tile is laid out from declared sizes only, and a result with none is left out** (counted at warn level in `mapKlipyItems`), because without a size the grid would shift when it loads.
- **The picker never offers a rendition above the relay ceiling and never retries a 413**: `mapKlipyItems` passes over a rendition whose declared `bytes` exceed `GIF_MEDIA_MAX_BYTES` (md, then sm, then xs, never the other way; a result with none left is dropped and counted `oversized`), the client applies the same `fitsRelay` test in `pickGridRendition` and `commentGifRendition`, and `GifTileImage` fails such a rendition at once, because an `<img>` cannot read a status and would re-ask. Only a declared size is acted on.
- **The GIF search carries nothing of the reader**, because KLIPY must not tie searches together: no per-install id, no key in a bundle, one constant `customer_id`; `retiredKlipyCustomerId.ts` deletes the old `klipy_cid` from `localStorage` at the root layout's mount (removal condition in [legacy-compatibility](../../legacy-compatibility.md)).
- **The search route is authenticated and throttled per user** (`HeaderAuthGuard`, then `UserThrottlerGuard` at `GIF_SEARCH_LIMIT_PER_MINUTE`, 60), because the stock throttler keys on the address and behind nginx every reader has the same one.
- **The query reaches no log line**: chat-delivery logs only its length and this repository's nginx writes the route as `/api/mls/gifs?query-redacted` (and `/api/mls/gifs/media?query-redacted`), because that line carries the reader's address and the query beside it would rebuild the association the relay removes; test `.github/scripts/tests/access-log-redaction.test.mjs`. The host-level nginx and the edge are not covered, and log the full URL ([nginx](../../infrastructure/nginx.md)).
- **Search answers are cached in process 10 minutes** (`GIF_CACHE_TTL_MS`, 500 entries, shared across users) **and failures never**, because a KLIPY call per reader per page is the alternative.
- **The relay has its own route, never the link-preview proxy**, because that proxy's 3 MB ceiling would break many medium GIFs and its small-image cache would re-fetch larger ones per reader.
- **The relay allows one host and no query, and refuses redirects**, because the allowlist names a host (a redirect is another) and KLIPY's paths are content-addressed (a query would make every request a new cache key).
- **A sent message keeps its original KLIPY URL**, and the rewrite happens at render time only, because an older client must still render it and the wire format must not carry a relay URL.
- **CSP**: `connect-src` does not name `https://api.klipy.com`, asserted by `frontend/src/lib/security/csp.test.ts`; it still names `https://static.klipy.com` for an old bundle in a long-open tab, and `img-src` stays `https:` because the feed renders arbitrary user images.

## How to verify

- Frontend: `bun test` files `attachSources.test.ts`, `composerSurface.test.ts`, `gifMasonry.test.ts`, `gifImageGate.test.ts`, `gifSearchCache.test.ts`, `GifGrid.svelte.test.ts`, `GifTileImage.svelte.test.ts`, `ChatComposer.attachMenu.svelte.test.ts` (which input or native picker each entry opens, and the menu closing on pick, outside, Escape, Back, focus) and `ChatComposer.gifPanel.svelte.test.ts` (panel last in the footer at the remembered height, tiles from declared dimensions, send and Back close it, the hand-off).
- Server: the specs next to `klipy.ts`, `gif-media.ts`, the two controllers and `previewTicket.spec.ts`; Rust: the tests in `picked_files.rs`.
- Logs: `[GIF_SEARCH]` and `[GIF_MEDIA]` (`refused (status): reason`, `cut off mid-stream`) in chat-delivery.
- A network trace of a real browser on dev should show no request to `static.klipy.com`.

## See also

[chat.md](chat.md), [chat-composer.md](chat-composer.md), [chat-thread-scroll.md](chat-thread-scroll.md), [media-frame](../media-frame.md), [mobile](../mobile.md), [reels-in-chat](reels-in-chat.md), [posts](posts.md), [nginx](../../infrastructure/nginx.md), [legacy-compatibility](../../legacy-compatibility.md), [register of processing](../../compliance/register-of-processing.md).
