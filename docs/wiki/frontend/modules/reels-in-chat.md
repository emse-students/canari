# CanaReels in a conversation - an ephemeral video message (DESIGN STUDY, decisions taken 2026-10-09 and 2026-10-30; RC-1 to RC-7 and RC-12 to RC-14 merged, the writer ON in dev builds only; what stands between `main` and the production flip is section 21; the two paths into "Envoyer à...", decided 2026-11-16, are section 22)

**Decided by the user, 2026-10-09** (French, relayed): generalise CanaReels *like Snapchat*, so a
member can SEND a reel in a group, a DM or a community salon. **The chosen form is an EPHEMERAL VIDEO
MESSAGE filmed in the chat - end-to-end encrypted like any message, expiring like a reel (30 days) -
and NOT a link to a published public reel.** This page is the study that precedes the build: it reads
the code and wiki as of `main` at `13d633aec` (2026-10-09), decides what can be decided, and names what
the user must rule on. **No product code was written by the study.** **The user's rulings of 2026-10-09 are recorded in
section 9, and where the text below still says otherwise (it was written before them) section 9
wins.** The published reel (feed, public, post row)
stays exactly as [reels](reels.md) and [reels (server)](../../services/reels.md) describe it.

**Not on `main` when this was written: `docs/wiki/frontend/offline-and-weak-network.md`** (searched on
`origin/main` after a fetch; no open pull request found by title). Section 5 therefore states what the
weak-network work must provide and WP-RC-5 is blocked on it; when that page lands, reconcile the two
before building (the upload path below is the one most likely to overlap).

## 0. What is reused, what is new - in one table

| Piece | State today | In a conversation |
| --- | --- | --- |
| Camera, one shutter (tap = photo, hold = video), 90 s ring, framed capture | `ReelCapture` / `CameraScreen` / `framedCapture.ts` ([reels](reels.md#the-capture-screen-c4)) | **reused as is** behind a `destination` prop |
| Review: full-bleed, looping, top mute, editor, sound removal | `ReelReview`, `ReelEditor` ([reel-editor](reel-editor.md)) | **reused as is**; its "Suivant" becomes "Envoyer" |
| Publish step (caption, identity picker) | `ReelPublishSheet`, `publishReel.ts` | **not used** (no identity, no feed); an optional caption reuses `MediaMsg.caption` |
| Preparation on the phone, one H.264/AAC MP4 | `prepareVideoForUpload` ([video-preparation](../video-preparation.md)) | reused with a **chat profile** (lower bitrate, section 4) |
| Segmented encryption, ranged reads, streamed play | `mediaSegmented.ts`, `PostMedia` ([media-service](../../services/media-segmented-format.md)) | reused for the full-screen viewer |
| The CEK inside the MLS / Graine body | `MediaMsg.key` ([channel-encryption](../../protocols/channel-encryption.md)) | reused: nothing about key custody changes |
| Retention class `reel` + social-service worker | posts only | **not reusable**: a conversation has no social-service row (new class, section 2) |
| A message type | `MediaMsg` (`MEDIA_KIND_VIDEO`, `voice_note` precedent) | **one declared intent field**, not a new top-level message |
| Tombstone when the blob is gone | `410` + `MediaPurgedError` on every media surface | reused, with a reel-shaped tile |
| Push for a message | decrypted on device (Android service, iOS NSE), `mediaKind` carried | **built (RC-7, section 12)**: `mediaKind` `reel` and one `PushText::Reel` sentence in the Rust scanner, fr + en |

## 1. Entering the camera from a conversation

**STATUS (2026-10-11, the D-camera package): the OVERLAY AND THE `destination` PROP ARE BUILT, the reel message is NOT.** `ReelCapture` takes `destination: 'feed' | 'post' | 'chat'` (a string form of the object sketched below; `reels/reelCapture.ts` `destinationRules` is the one table) and `CameraOverlay.svelte` mounts it as a full-screen layer over a composer, with its own history entry (Back closes the camera when idle; a take pushes its own above it). **Both entries leave the stack at once, whenever the overlay goes away with a take still held** (a take handed back, or the composer unmounted under a review), and their history entries stay as ghosts: the next overlay takes the one under the pointer over, and the next Back closes the overlay on screen (the conversation), never a dead entry - pinned by `CameraOverlay.svelte.test.ts`. In a CHAT it takes PHOTOS ONLY and a photo goes out as an ordinary image message (RC-3..RC-5 add the video, which is the reel message); in the new-post composer a photo produces a POST and a filmed video a CANAREEL since 2026-10-19 (user: one camera, one behaviour - [reels](reels.md#the-two-ways-into-the-camera-publish-the-same-thing-2026-10-19)); the post editor attaches both. The camera entry is the composer's "Ouvrir la camera"; no system camera is reachable from a COMPOSER or the CanaReels tab - in the iOS app the post composer's "Photo/video" and the tab's gallery open the native library (`pickNatively`), since WebKit answers an image/video input with a sheet that offers the system camera. **NOT covered, deliberately named (2026-10-15):** the single-image inputs outside the composers - an event cover (`EventFormModal`), a form cover (`FormBuilder`, `forms/[id]/edit`), a community icon (`SidebarCommunityAdminPanel`), an association picture (`SquareImageCropper`), a calendar export background and the carte admin background - still get WebKit's sheet, "Prendre une photo" included, in the iOS app. They are not capture surfaces of D-camera (a cover or an icon, not a message or a post) and the user's decision named the composers; routing them natively is a change of each picker's crop flow, not of this package. The overlay does NOT set `fullscreen-place-open`: that class re-lays the page out (shell and scroller padding, `overflow: hidden`), and under an opaque layer its only effect was to clamp a scroller sitting at its bottom, so the conversation came back shifted. **It IS a screen cover (`{@attach fromAction(coversScreen)}`)**: on iOS the conversation's glass chrome (back, title pill, menu, the composer's "+") and the tab bar are NATIVE views above the WebView that no `z-index` reaches, and they painted over the viewfinder until the overlay registered (iPhone 12, `1.2.9-alpha.1`, 2026-10-15; the post composer's camera was clean only because its modal already covered) - pinned by `CameraOverlay.svelte.test.ts`. A lens the OS takes back (another app, a revoked permission) ENDS its track, and `CameraSession` turns that `ended` into `error`/`busy` instead of a frozen `live`. **Staged files are per conversation** (`useMessaging` `pendingMediaFilesFor`): a photo staged in A and not sent stays in A's composer, never in B's; a send removes only the files it took, in the tick it reads them and before its membership barrier, so a second Send during the barrier finds nothing to send (13 taps once queued 13 copies of one video, 2026-10-31) and a file staged during it stays for the next send; a refusal after the barrier gives the taken files back; a sign-out forgets every staging and armed reply (`forgetAccount`, called by `handleSignedOut`), since the next account may open the same conversation ids. A lens that ends gives the fault `interrupted` ("La camera s'est arretee": another app or a withdrawn permission, the track does not say which), a microphone that ends mid-session turns the camera to photos only (`CameraSession.microphone`), and both listeners leave with the tracks. **The iOS native picker reads every pick WHOLE into memory before any check** (`pickNatively`: the dialog plugin hands back paths only, no size or duration), so the 90 s cap of the CanaReels gallery is applied after the read; the gallery opens a ONE-file picker (`single: true`) so nothing it would drop is read, and the bound on that one file is the device memory - measured on no phone yet.

### The Mi 9T reading of v1.2.9-alpha.1 - five findings fixed (2026-10-15)

The reading ([device-verification](../../device-verification.md), PR #1917) passed the camera and named five defects; the causes, each read from its console:

- **Back on a taken photo closed the camera first, then asked; "La garder" kept nothing** (P2, 2 of 2, `Back closed 2 overlay(s)`). Not the camera's code: the "+" menu's pick ABANDONS the menu's entry (`history.back()`, asynchronous) and the camera mounts in the same task and PUSHES its own (synchronous). The traversal then went back off the camera's entry, the take's push truncated it, and the next Back landed below both. `historyOverlayStack` now NEVER traverses to close: a UI close, an abandon and a release take the overlay off the stack at once and leave its entry as a ghost, and a push made while the pointer stands on a ghost TAKES that entry (`replaceState`, a hand-off at the same depth) instead of pushing. A member's Back closes every overlay above the entry it lands on, or the top one when none is above; a Back that leaves a ghost with nothing open walks on, as before. Two earlier designs held the push until the app's own traversal landed, and a model check over every sequence of push/close/abandon/Back/navigation (length 5, router and bfcache at 4) found holds that never ended - a back at the history's first entry fires no `popstate`, two backs predict the same landing, a shallow route or a bfcache restore loses the one in flight (reviews of #1925). The redesign has no state to get stuck: 111,110 and 30,940 sequences, no failure. One cost, accepted: a Back that closes the overlay whose own entry it landed on leaves the pointer on that ghost, so the press that then leaves the page crosses it. Pinned in `historyOverlayStack.test.ts` (a history fake whose pointer moves when the traversal RUNS) and `CameraOverlay.svelte.test.ts`.
- **A refused camera was asked twice** (P2). Android's permission dialog backgrounds the WebView, and `CameraScreen` stopped the session on `hidden`: the request the dialog was answering went stale, its refusal was dropped, and the return opened the camera again - a second dialog. `CameraSession.suspend()` now leaves an open in flight to land (released at once if granted while away), and `resume()` reopens only a session the background stopped: a refusal is shown once, as the refusal screen. Any OTHER failure while away (busy, unavailable: Android does not start a camera for a hidden app) is the background's, so the session is stopped and the return opens it again.
- **The refusal screen asked for the microphone in the chat** (P3). Only the reel tab asks it in the lens's own request; `CameraScreen` takes `microphoneAsked` (`destinationRules().microphone === 'with-lens'`) and otherwise says `reels_camera_denied_body_camera_only`.
- **The post take arrived as `canari-video-*.bin` with a grey tile** (P3). Asked for `video/webm;codecs=h264,opus`, the Android WebView reports `video/x-matroska;codecs=avc1,opus`; `captureFileFrom` names it from a table (`.mkv`) and accuses an unknown type. The same table missed the editor's flattened photo (`image/webp`, `reelEditor.ts`), named `.bin` on alpha.3; it now lists every type a canvas encode here returns (JPEG, WebP, and PNG where an engine cannot encode WebP), HEIC deliberately not. The tile was grey because a recorder's file has no seek index, so `PickedMediaPreview`'s `#t=0.1` decodes nothing: the camera takes a still of the preview (`ReelClip.poster`, `takeFramedThumbnail`: 360 px long edge, ~4 % of a full photo's pixels) BEFORE the drawing loop and the recorder start, so its synchronous encode costs the take no frame, and attaches it to the file (`reels/capturePoster.ts`), which the preview draws.
- **Back closed the new-post composer and dropped its video** (P3). The composer asks nothing about unsent TEXT, it keeps it as a draft; media now follow that rule, held in memory per account (`holdPostComposerMedia`, not `localStorage`: a reload still loses them; dropped at sign-out by `forgetPostComposerMedia`; each open makes and revokes its own preview URLs) and restored at the next open, with the banner saying "texte, options et médias".

**Owed on a device:** all five on the Mi 9T (Back + "La garder" on a chat photo and a post video, a refusal from a fresh permission, the post video's name and tile), and the iPhone 12 for the permission and Back paths, whose WebKit timing nothing here models.

### The iPhone 12 reading of v1.2.9-alpha.2 - the edge swipe is the iOS Back (2026-10-16)

The iOS app has NO system Back: Tauri's WKWebView does not enable the back-forward swipe, so no `popstate` ever comes from the left edge. Its only Back is the swipe the conversation draws itself (`swipeBack` on `ChatArea`), and that swipe called `onBack` (`goBackToMenu`) directly, outside the overlay stack. Two findings, 2 of 2 each, both of that one cause:

- **With the "+" menu open, ONE swipe closed the menu AND left the conversation.** The swipe closed the conversation; the menu went with the composer's teardown. It now asks the stack first (`backHistoryOverlayFromGesture`): the TOP overlay closes, told `'back'`, as Android's Back would; the conversation's own entry closes it when nothing is over it, and `onBack` is left for a layout where nothing holds an entry.
- **A swipe over the photo review did nothing.** `CameraOverlay` is portalled to `document.body`, out of `ChatArea`, so no touch over it reached the only swipe there was. The layer now carries the same `swipeBack`, closing the top overlay: the take (which asks), then the camera.

What the review of #1936 added:

- **No swipe arms inside `[data-swipe-back-off]`** - `ReelCapture`'s root carries it while the editor is open (a paint stroke or a sticker drag from the left edge dragged the whole layer, then asked to leave the editor mid-stroke) or a take is being FILMED (the swipe dropped the recording unasked; a recording ends by its own shutter, so the swipe is ignored there rather than asking).
- **One predicate for the swipe and the entries**: the stack is asked only in the overlay layout (`isOverlayLayout`, below `xl`), where the conversation holds an entry. On a touch screen of 1280 px and more (an iPad in landscape) the swipe is the conversation's `onBack` again; it had closed an unrelated top entry (a community admin panel) instead.
- **Leaving a thread ends the salon selection on every exit** (`onThreadLeft`, registered once in `globalChatSingleton`): the history close (Android's Back, the iOS swipe) left the salon row highlighted, since only the in-app back cleared it.
- **The iOS app writes NO history entry for an overlay** (`initHistoryOverlayStack({ systemBack: false })`): nothing there ever pops one, and closing N nested overlays by swipe left N ghosts of which only the one under the pointer is taken again - N-1 entries for good per cycle.

Pinned by `ChatArea.swipeBack.svelte.test.ts`, `CameraOverlay.svelte.test.ts`, `ReelCapture.svelte.test.ts`, `swipeBack.test.ts`, `useConversations.backOutOfLanding.svelte.test.ts` and `historyOverlayStack.test.ts`; the model check gained the gesture Back as an operation (177,155 sequences to length 5, 41,370 with router and bfcache to 4) and an iOS mode with no entries (579,194 sequences to length 5, router, shallow and bfcache included), no failure. **A `Modal` or sheet portalled over a conversation** carries the same `swipeBack` since 2026-10-17 (`Modal.svelte`, when narrow and `dismissible`); its iPhone reading is a row of [the readings owed](../../plan.md#readings-owed). **Owed on the iPhone 12:** the two sequences above, then a swipe on the review answered "La garder" (the review stays, a second swipe asks again).

### The iPhone 12 reading of v1.2.9-alpha.3 - one gesture, one close (2026-10-16)

**With the "+" menu open, ONE swipe still closed the menu AND left the conversation (3 of 3, DM and salon); a tap at the edge closed only the menu.** The commit closed the stack's top AT THE END of the stroke, and the logic is right on a model: mounting `ChatArea` with the real composer, opening "+" and swiping leaves the conversation open in happy-dom. So on the device the menu is already off the stack by the commit, and the conversation, now on top, is what the swipe closes. What takes the menu off mid-stroke is NOT read (the `[historyOverlay]` lines were debug, which the in-app log does not record), so the fix holds whatever it is:

- **A gesture closes at most the overlay that was on top when its finger came down.** `swipeBack` gained `onArm`, where `ChatArea` and `CameraOverlay` record `armHistoryOverlayGesture()`; `backHistoryOverlayFromGesture(arm)` closes nothing when that overlay is gone by the commit - the gesture was spent on it - and the owner does not act either.
- **The commit waits for the panel's OWN `transitionend`, or its `transitioncancel`.** The event bubbles, and the `{ once: true }` listener committed the Back on the first transition any descendant ended. A node hidden mid-slide fires only `transitioncancel`.
- **One stroke commits once.** At most one release handler waits, and a new gesture that arms drops it. The arm is handed over ONCE: a second commit gets `null`, which is spent too. Unarmed, it would close the next overlay down, which is exactly "the menu AND the conversation".
- **The one real candidate for the device cause, unproven:** a `keyboardOpened` flicker (`ChatComposer.svelte`'s keyboard effect, `composerSurface.ts`: `menu` + `keyboardOpened` -> `idle`). A `visualViewport` change during the stroke would close the menu mid-gesture. The info line tells it apart: `gesture Back spent` says something closed the menu before the commit.
- **The two decisions log at `info`** (`[historyOverlay] gesture Back closes overlay N` / `gesture Back spent: ...`), one line per committed swipe, so the next reading names which one ran.

Pinned by `ChatArea.swipeBack.svelte.test.ts` (a menu closed during the stroke; a descendant's transition). **Owed on the iPhone 12:** the "+" menu open, one swipe: only the menu closes, in a DM and in a salon; then the in-app log names `gesture Back closes overlay` or `gesture Back spent`. A `spent` line means something else closed the menu during the stroke, and that closer is the next thing to find.

**An OVERLAY over the conversation, never the `/camera` tab.** The tab is a swipe place left of the feed
(`CAMERA_PLACE`, [reels](reels.md#the-tab-c5)) and its origin logic (`cameraOriginFrom`) returns to a
PATH. A conversation is selected by state, not by a route a Back can restore (`notifNav`, the
`conversationId` in the layout), so leaving through the tab and coming back would drop the draft, the
scroll position and the selected conversation. So `ReelCapture` is mounted by the conversation itself
inside a full-screen layer carrying `fullscreen-place-open` on the document (today set from
`isFullScreenPlace`, a ROUTE predicate: the overlay needs the same class, set and removed by the layer),
and it takes the same history entries a take already takes (`pushHistoryOverlay`), so Android Back and
the iOS edge swipe end a recording, then discard a review, then close the camera - the contract of
the tab, unchanged.

**The prop.** `ReelCapture` gains `destination: { kind: 'feed' } | { kind: 'conversation', target }`
(`target` = the chat target the composer already holds: a DM or group conversation id, or a channel
id). `feed` is the current behaviour byte for byte. `conversation` changes exactly three things:

1. the review's primary action is "Envoyer" (it opens NO publish sheet - there is no identity to
   choose and nothing to caption mandatorily);
2. the 90 s ceiling comes from the same `GET /api/posts/reel-limits` call, so there is still ONE copy
   of the number (**decision: the chat shares C4's 90 s**, the user said "the 90 s limit"; a shorter
   chat cap is a one-line change in that route's answer, never a client constant);
3. the take is handed to the conversation's pipeline (section 2 and 5), **not** to `publishReel`, and the
   camera closes at once - the member returns to the conversation and watches the bubble work.

**The entry points (composer).**

| Where | Control | Notes |
| --- | --- | --- |
| Composer, EMPTY field | a camera button beside the microphone (Snapchat's place) | disappears when text is typed, as the mic does; the mic keeps its own hold gesture, the camera is a TAP target - two hold gestures side by side is how a slide turns into the wrong one |
| The composer's "+" menu ([chat](chat-gif.md)) | an entry "CanaReel" | the discoverable path and the desktop one; same handler |
| The same "+" menu (phone apps; `addMenuItems`, one list for the web glass menu and the iOS native one) | NO CanaReels entry since 2026-11-01 | WP-REELS-MENU (2026-10-18) added an entry that NAVIGATED to the camera TAB; it is removed. **Decision (owner, 2026-11-01): the conversation offers one camera entry ("Ouvrir la camera", the overlay); the CanaReels tab stays in the navigation.** Pinned by `ChatComposer.attachMenu.svelte.test.ts` |
| Camera inside the overlay | exactly the tab's controls | the camera opens on the lens LAST USED ANYWHERE in the app, the front one when none is remembered (owner, 2026-11-01; below) |

**One lens memory for every camera (owner, 2026-11-01).** The chat camera, the CanaReels tab, the new-post camera and the live all run on `CameraSession`, which reads the lens in `reels/cameraLens.ts` (`localStorage` key `canari_camera_lens`, per DEVICE, not per account, so a sign-out keeps it) when it is built and writes it when the member flips the lens, outside a take or during one. An absent value is the first run and opens the front lens quietly; a value that is no lens, or a store that throws, opens the front lens and warns. A remembered REAR lens the device does not have opens the other one instead (`unavailable` on the first open: one retry, logged), and a track that reports no facing (a desktop webcam) reads as the front lens so the mirroring is right; the memory is left as the member chose it. The call camera (`CallService.cameraFacing`) is a separate path and is not covered.

**Tap vs hold inside the overlay.** The shutter is unchanged: a HOLD films a reel. A TAP takes a photo,
and **a photo from this camera goes out as an ORDINARY image message, not a reel** - the same rule the
feed applies (a photo is published as an ordinary post because "a reel is exactly one video",
[reels](reels.md#one-shutter-and-a-capture-that-is-the-preview-2026-10-05)). It is the one place a
member could expect ephemerality and not get it, so the review for a photo says "Photo" and not
"CanaReel" (decision D6, section 7: do the user want ephemeral photos as well - a different class and a
different bubble, a later package, not smuggled in here).

**Accessibility of the gesture.** The tab's shutter has been hold-only since 2026-10-05, and a hold
is not available to every hand. The conversation overlay adds an accessible alternative at once: the
shutter exposes `role="button"` with `aria-pressed` toggling record/stop through the keyboard
(Space/Enter) and a "tap to start, tap to stop" lock offered by a short sliding gesture, as Snapchat's
lock is. The same alternative should then be given back to the tab (a separate, small fix noted in
section 6; the study does not widen the scope).

## 2. The message model

### 2.1 One message type, two declared fields

**No new `AppMessage` kind.** A reel message is a `MediaMsg` with `kind = MEDIA_KIND_VIDEO`, the
declaration the sender alone can make, exactly as the voice note did: `voice_note = 11` was added
because "a voice note and an imported `.m4a` are the same bytes" and a file-name rule is "a distinction
carried in prose that the next file manager breaks" ([chat](chat.md)). A camera take and a picked clip
are the same bytes too. So `MediaMsg` gains (field numbers to be taken from the proto at build time):

```proto
// How this media was made and what it is for. DECLARED BY THE SENDER; 0 reads as an ordinary attachment.
enum MediaIntent { MEDIA_INTENT_NONE = 0; MEDIA_INTENT_REEL_MESSAGE = 1; /* 2 reserved: VIEW_ONCE (section 3.4) */ }
MediaIntent intent      = 14;
uint32      duration_ms = 15; // declared, drawn on the tile before a byte is fetched; never trusted for a limit
int64       expires_at_ms = 16; // display hint (section 2.4); the SERVER's clock is the authority
```

An enum, not a bool, because the decided later mode (view once) is a second value, and because an
unknown VALUE must be read as "ordinary video", never as an error.

**Compatibility is free in the direction that matters.** A client older than the build reads the
message as an ordinary video attachment (proto3 skips unknown fields; `MediaRef` decoders drop what
they do not know). It plays it like a chat video, from a bubble with a download - which is a
softer ephemerality (it can save it, see 3.3) but never a broken message, and the blob still goes at
30 days. **This is the one reason the intent must not be the file name or a mime parameter.** No
`minClientVersion` bump is needed for the plain reel message; **view once WOULD need one** (an old
reader would treat it as a durable video), see 3.4.

**The payload, field by field**, all inside the MLS application message (DM/group) or the Graine body
(salon) - so the server never sees any of it:

| Field | Source | Notes |
| --- | --- | --- |
| `media_id` | the upload's answer | opaque |
| `key` (CEK), `iv`, `encoding = SEGMENTED_V1` | `encryptAndUpload` | segmented, so the viewer streams |
| `mime_type` | the prepared file's `type`, codecs included | `chooseSegmentedPlayback` reads the codecs from it |
| `size` | plaintext bytes | |
| `width`, `height` | `PreparedVideo` | 720x1280-ish: reserves the 9:16 box before the first byte |
| `duration_ms` | `PreparedVideo.durationSeconds`, clamped to the cap as `declaredReelDurationMs` does | |
| `placeholder` | a ThumbHash of the FIRST frame | existing field 13, the box paint ([media-frame](../media-frame.md)) |
| `caption` | optional text typed in the review | existing |
| `intent`, `expires_at_ms` | new | |

**No separate poster blob.** The bubble paints the ThumbHash (25 bytes, blurred) and a play glyph; it
fetches nothing before a tap. A recognisable poster would be a second upload under the same class, an
extra leak in a notification preview or an OS-level thumbnail, and Snapchat itself shows an opaque tile
on purpose. Owed to the user as D5 only if they want a real preview frame (it would be a <= 24 KB JPEG
carried as `bytes poster`, encrypted with the rest, and nothing else changes).

### 2.2 The retention class: a NEW one, swept by AGE, by media-service alone

The published reel's `reel` class cannot be reused: its lifecycle belongs to social-service (the
claim after publication, the hourly `ReelRetentionScheduler` selecting due ROWS, then calling
`reel-purge` per owner - [reels (server)](../../services/reels.md#the-retention-class-reel-and-the-claim)).
A DM or a group message has no social-service row, and the message queue is chat-delivery's. Making a
conversation reel depend on a social-service row would invent a table to hold a clock.

So media-service gains a fifth class, **`chat-reel`**:

| | |
| --- | --- |
| Set by | the client at upload (`encryptAndUpload`'s REQUIRED class argument, so no call site can forget it). A client labelling something `chat-reel` gains only a SHORTER life (30 days from upload against 90 days idle) - nothing here can make a blob last longer, which is why the client may set it, unlike `association` |
| Swept | **by AGE from `createdAt`, not idleness** (`lastAccessAt` is refreshed on every download: an idle clock would let a reel watched every 29 days live for ever, the opposite of the decision). Window: `CHAT_REEL_RETENTION_DAYS = 30`, ONE constant in media-service, overridable by env on the bench so a verification can cross it |
| Mechanism | the existing sweep (boot, hourly, on `download()`), whose allowlist predicate `isSweepable` is the ONE copy (`getStorageStats` calls it too): it gains `chat-reel && createdAt + window < now`. **Still an allowlist** - nothing becomes sweepable by omission |
| Tombstone | the existing tombstone with `purgeReason = reel_expired` (the 90-day tombstone trim stays), so the client's `410` handling needs no new wire shape |
| Account deletion | takes it (`removeAllOwnedBy`), like `reel` |
| Stats | `chatReelCount` / `chatReelBytes` and an `overdue` figure on `/admin/storage` - an exempt or new class folded into a total is one whose growth nothing can see |
| Deleting a message for everyone | the sender's client calls a new owner-only `DELETE /api/media/:id` for a `chat-reel` blob. Allowed here and refused for ordinary media because **a reel message cannot be forwarded** (3.3): the "a blob can be cited from conversations the deleter cannot see" reason in [media-service](../../services/media-retention.md#the-classes) does not apply. The owner check is the allowlist, as in `reel-purge` |

**Cost to decide, with a number.** A 90 s reel at the post profile is ~28-35 MB of ciphertext, kept 30
days; one blob serves a whole group (the CEK is shared, the ciphertext is stored ONCE). At the chat
profile (section 4) it is ~14-17 MB. The storage forecast ([storage-forecast](../../infrastructure/storage-forecast.md))
has to be re-read with the expected sends per active member per day before the build ships (WP-RC-0 owes
it: nothing here has been measured on production).

### 2.3 Salons

A community salon message is server-authoritative and carries its encrypted body in `channel_messages`
(Graine v2: the author is proven, the ciphertext is bound to its place,
[channel-encryption section 21](../../protocols/channel-encryption.md)). The `MediaMsg` rides in that
body like any attachment, so nothing in the cryptography changes. Two things are salon-specific:

- **The row outlives the blob.** `channel_messages` keeps messages for 365 days
  (`CHANNEL_MESSAGE_RETENTION_DAYS`); the reel's blob goes at 30. The bubble is therefore a tombstone
  for eleven months, which is the intended behaviour and the reason the tile must read well expired
  (2.4).
- **A moderator can delete the message, and the blob must go with it.** Social-service holds the
  author (`channel_messages` is the place the proven author lives), so it calls an internal
  `chat-reel-purge { mediaId, ownerId: <author> }` - the same ownership allowlist as `reel-purge`,
  never "class is chat-reel". A moderator is not the uploader, and the allowlist still holds because
  the OWNER named is the author the row proves.

**Verified for RC-8 (2026-12-24, [section 23](#23-what-the-salon-package-rc-8-built-2026-12-24)):** any
signed-in account may `GET /api/media/:id` for a blob a salon message cites - there is no membership
check, accepted explicitly (the key travels in the sealed message), the same as every salon attachment.

### 2.4 What the recipient sees after expiry

A **tombstone tile**, not a vanished message and not an error: the same 9:16 box, no ThumbHash (an
expired ephemeral should not keep a blurred ghost of itself), the label "CanaReel expire" and the age
of the message. Two facts make it, in this order:

1. the message's own `expires_at_ms` (a DISPLAY hint set by the sender from `sentAt + 30 days`): the
   tile draws expired without a request. This exists because *never learn by failing what a fact could
   have told you* - without it the first sight of an expired tile costs a `410` per bubble per
   scroll. It is never the authority: a tampering sender can only SHORTEN, since the server sweeps on
   its own clock.
2. the `410` (`MediaPurgedError`) - the truth, for every early loss (account deletion, a moderator,
   the sender's delete) and for a hint that disagrees. `404` keeps its own `media_error_not_found`.

The message row, its reactions and replies stay (a conversation's history is not edited by a blob's
life). The caption survives under the tombstone only if the member wrote one - their words, not the
video's. **No "deleted in N days" chip** (the user ruled it out for the feed on 2026-10-02: it is "pas
discret"); a reel message shows its AGE like a reel does.

## 3. The viewer

### 3.1 In the conversation: a tile, not a player

`MessageMediaRenderer` gets a branch for `intent === REEL_MESSAGE` BEFORE the generic video branch (and
**the study repeats the lesson of #1229: that file once lost every photo to the video branch and no test
had ever mounted it - this branch needs a mounting test on day one**). The tile is 9:16 at the media
width the chat already fixes (`w-68`, a fixed width, never a percentage), drawn from `width`/`height` so
the layout never shifts; ThumbHash fill, a play glyph, the duration (`0:42`), the caption in the bubble
as for any media.

- **No autoplay, no prefetch in the bubble.** The chat reads media WHOLE (bubbles do not stream) and a
  reel is 14-35 MB; auto-fetching it on arrival would spend a member's mobile data on a message they
  may never open and would defeat the whole weak-network posture (section 4). The tile fetches on
  TAP.
- States the tile draws, each a typed state, never a string compare: `idle`, `fetching` (a ring and the
  fraction), `failed-retryable` (a retry), `expired` (2.4), `sending` / `failed-send` for the sender
  (section 5).

### 3.2 Full screen: the existing viewer, single-slide plus the unseen ones

A tap opens `ReelViewer` in a **conversation mode**: the touched reel first, then the other reel
messages of THIS conversation in the order the member would watch them - Snapchat's chain. The
vertical swipe/next machinery, the preload of the next one, the single mounted player and the "ONE
sound answer" are `reelViewerNav.ts` / `reelPreload.ts` / `VideoPlayer` unchanged; only the source of
the list changes (the conversation's loaded messages instead of `GET /api/posts?kind=reel`). The
viewer plays through `PostMedia` in gallery mode, i.e. it STREAMS a segmented blob as it arrives.
Chrome in the viewer: close, the sender's name and age, the caption, **no** save, **no** share, **no**
forward (3.3), mute follows the app's one sound switch (muted until the member has turned sound on
anywhere, the rule `VideoPlayer` already enforces), loop on.

**Autoplay muted vs sound.** On open it plays (a tap is a user gesture, so the engine's autoplay policy
allows sound); sound follows the app-wide switch, exactly as a published reel does. No second setting.

### 3.3 Save, forward, screenshot - what is and is NOT preventable

| Action | Policy decided here | What is truly preventable |
| --- | --- | --- |
| The SENDER saves their own take | allowed, at the review ("Enregistrer", `ReelSaveButton` + the gallery plugin, C6) - the member's own footage, kept before it is gone | n/a |
| The RECIPIENT saves | **no button in v1** | a button is a courtesy, not a barrier (below) |
| Forward / copy | **not offered** for a reel message; the action sheet drops them | forwarding copies the `MediaRef` (so the CEK) - a modified client can always do it |
| Screenshot | not blocked, not announced | **Web/desktop: nothing.** **Android: `FLAG_SECURE` blocks screenshots and screen recording of the viewer** (also blanks the app-switcher thumbnail) but is native work on the window and still loses to a second phone. **iOS: no supported way to block a screenshot**; `UIScreen.isCaptured` and the screenshot notification can DETECT, and the secure-text-field trick can blank a recording, but it is undocumented and brittle |
| Screen recording | same | same, Android 14+ also offers a capture callback |
| A camera pointed at the screen | nothing | nothing, anywhere |
| A modified client or devtools | nothing | the recipient's client holds the CEK and fetches the ciphertext; whoever runs it can write the plaintext out. The 30-day deletion removes the SERVER's copy, not what a recipient kept |

**What the product may therefore claim, and what the UI must never say.** "Disappears after 30 days"
is true of the server's ciphertext. "Cannot be saved" is NEVER true and the copy must not suggest it
(no "protected" badge, no "screenshots are blocked"). The sentence for the sender, once, in the review:
"Ce CanaReel est supprime des serveurs apres 30 jours. Un destinataire peut toujours en garder une
copie." (D4: whether to add `FLAG_SECURE` on Android anyway, as a deterrent that costs a plugin
command and a per-viewer toggle - recommended **no** for v1, because a protection that works on one
platform of three is a promise with a hole in it.)

**A reel's local copy.** The ciphertext sits in the Cache API (`canari-media-ciphertext-v1`) and the
decrypted blob URL in the pool for 5 minutes. For a `chat-reel` message the cache entry is dropped at
the expiry (the hint, then the `410`) and the blob URL is revoked when the viewer closes; the Cache
API's persistence is otherwise a "kept after the server forgot it" copy that the tombstone would
contradict.

### 3.4 Read semantics, and "view once" as a later, partial mode

**Read.** Today a read receipt is a per-conversation WATERMARK (the last message a member read), drawn
as heads under that message and for a salon the server's `read-marks`
([chat](chat.md)). It says "reached the screen", not "watched". For a reel message that
is the wrong grain only if the product wants to say "OPENED". Recommendation for v1: **change nothing**
- the reel tile counts as read when it is on screen like any bubble, the heads say who has been past
it, and NO "opened" signal exists. A distinct "Ouvert" is a per-message, per-recipient fact that in a
group reveals WHO watched (a viewers list, Instagram's, which the feed does not have for reels
either) - a privacy decision, not an implementation detail (D3). If the user wants it, it is a silent
control event (`reel_opened { message_id }`, the same family as reaction/edit/read, "Every message
mutation travels as a control event", [chat](chat.md)), DMs first, and the sender's tile says
"Ouvert".

**View once (optional, LATER, and honest about what it is).** What it can guarantee in an E2E app is
narrow, and the study lists the holes so nobody sells it as stronger:

- *A DM (two people)*: the recipient's client, on the first full open, (1) tells the server to delete
  the blob (a new owner-or-recipient allowlisted route - the "owner" here is not the caller, so the
  allowlist needs a second rule: the named DM peer), (2) drops the Cache API entry and the URL, and (3)
  rewrites its own stored message row to the tombstone. **It guarantees the SERVER's copy is gone
  after the first view by an honest client.** It does NOT guarantee the recipient did not record it, and
  a recipient who fetches the ciphertext and never reports the open leaves the blob alive until the 30
  days - the delete is a client-asserted fact.
- *A group or a salon*: **not possible as stated.** One blob serves N recipients; deleting it on the
  first view denies it to the rest, and "deleted when all N have opened" needs per-recipient opened
  facts nobody can verify and a membership that changes. The only honest group form is per-recipient
  copies (N uploads of the same video under N CEKs) - a different cost model, not proposed.
- *Old clients*: an older reader would show a view-once as an ordinary video that outlives the
  promise. It therefore needs a `minClientVersion` at or above the reader that understands
  `VIEW_ONCE` - and is gated like the Graine writer was (reader release first).
- *Multi-device*: the same account's second device holds the same message; "once" would have to be once
  per ACCOUNT, i.e. another cross-device fact.

So: **view once is a DM-only, best-effort, honest-client feature, shipped after the plain reel message
has run for a while, and labelled as such.** It is not in WP-RC-1 to 8.

## 4. The weak network

**A reel is 14-35 MB, the one big thing a chat message has ever carried, so the weak-network posture
is the feature, not a polish.** What the code does TODAY, read from it:

- **Preparation is a foreground, in-WebView encode.** Measured 2026-10-01: a 20 s clip took 8-28 s on
  the two phones ([video-preparation](../video-preparation.md)); a 90 s take is **unmeasured** (WP-RC-0).
  It runs in the WebView, so a backgrounded app can pause it (iOS suspends) and a killed app loses it.
- **Upload is ONE POST up to 50 MB.** `media.ts` only chunks above `CHUNK_SIZE = 50 MB`, and a ciphertext
  cannot exceed the 50 MB ceiling - so **a reel is always a single request with no resume**: a cut at
  90 % restarts from byte 0. (The chunked routes exist - `upload/chunk/init`, `/:id`, `/complete` - but
  nothing reports how many bytes the server holds, and a chunk may be as big as 50 MB.)
- **The outbox persists a queued media file INSIDE the row** (`outboxCodec.ts`: `fileBytes` ->
  `fileBytesB64`), then, once uploaded, keeps only the `uploadedRef` (idempotent, a crash after the
  upload does not re-upload). A 28 MB prepared video is a ~37 MB base64 string in one row, in a
  database that mirrors to disk and, on the phones, to a native copy (`outbox_pending.ndjson`,
  [mobile](../mobile.md)). That is the wrong place for it.

**The design, in order of what it needs from whom:**

1. **A chat PROFILE for the preparation** (`prepareVideoForUpload` option, `videoEncodingPlan.ts` the
   only copy): short side 540 px, ~1.2 Mb/s, 30 fps, AAC 96 kb/s, bounded by `maxBytes`. At 90 s that
   is ~14 MB instead of ~28-35 MB, and the post profile stays 720p/2.5 Mb/s untouched. **The trade is
   real**: a chat reel is smaller and softer than a feed reel. D2 (the user decides the numbers); the
   code makes it a profile table, not a second pipeline, because C3's "one format" is about the CONTAINER
   and codecs, which do not change.
2. **A raw-take safe place before anything else.** The recorder's `Blob` is written to a file in the app's
   cache directory (OPFS or the native cache) the moment the take ends, so a kill during preparation
   loses nothing, and the camera can close.
3. **The prepared file is stored OUTSIDE the outbox row**, in a blob store keyed by the entry id; the row
   carries a reference and the size. The row stays kilobytes; the file is deleted when the entry is
   sent or dismissed. The send is queued like any media message - the existing outbox states and
   `uploadedRef` idempotence are reused, not rebuilt.
4. **A resumable upload with small parts, REQUIRED of the weak-network work and of media-service**:
   parts of 1 MiB aligned to the segment size (so a part is a whole sealed segment and the server needs
   no knowledge of the cipher), a `GET /api/media/upload/chunk/:id` answering the byte count the server
   holds, and the client resuming from it after any failure - **a fact the server reports, never a
   guess by the client**. Under 1 MiB per request, a Mi 9T on a flaky 3G does not lose 30 MB to one
   timeout. This is the dependency: if the weak-network page already decides a resumable upload for
   media in general, this design defers to it and WP-RC-5 shrinks to wiring.
5. **The sender sees the truth.** The bubble goes `preparing 43 %` -> `sending 12 %` -> `sent`, cancel
   at every stage, `failed` with a retry that resumes; the member may leave the conversation (the outbox
   owns it). Offline: queued exactly like a text; the prepared file waits locally; the flush uploads
   when `canFlush` opens (the outbox's gate, which "answers MAY I SEND", not "now").
6. **The recipient's data is protected by the tile**: nothing downloads before a tap (3.1); the
   viewer streams the first segment (R2) so playback starts without the whole file; the preload of the
   NEXT reel in the conversation is skipped on a metered or slow connection (the same signal the
   weak-network work defines).
7. **Caps, in the server's voice**: the 50 MB ciphertext ceiling still holds and `too-large` stays the
   typed refusal; the 90 s comes from `reel-limits`; a per-member daily byte cap for `chat-reel` is a
   decision (D7) so one account cannot fill the store - proposed 500 MB/day, enforced by media-service
   from `ownerId` (the only attribution it has), answered `429` as an ANSWER and never retried blindly.

**Prepare while the member reviews?** An optimisation, not a requirement: start preparing when the
review opens and throw the result away if the member edits (a stroke or removing the sound changes the
input). It hides ~10-30 s of encode behind the member's own look at the take. Left to a later package
(WP-RC-11) because it costs battery on takes that are discarded.

## 5. Platforms - and which parts need native work

| Part | Web | Desktop (Tauri) | Android | iOS |
| --- | --- | --- | --- | --- |
| Camera, review, editor | `getUserMedia` | the same | the app's WebView, the existing camera permission | the same; iOS asks mic then camera ([reels](reels.md#the-first-camera-open-read-on-both-phones-2026-10-01-before-anything-was-built-on-it)) |
| Preparation (WebCodecs + mediabunny) | works where WebCodecs does | **WebKitGTK on Linux: unmeasured** - WP-RC-0 reads it | measured 2026-10-01 | measured 2026-10-01 |
| Raw-take / prepared-file store | OPFS | OPFS or the cache dir | the cache dir via the existing plugin, or OPFS | same |
| Resumable upload, tile, viewer | web | web | web | web |
| **Push text and kind** | n/a (no push) | n/a | **the shared Rust scanner** (`proto_fields.rs`, `push_text.rs`) returns `mediaKind: "reel"` and the line; Kotlin passes both through (built, RC-7) | the same Rust, called by the NSE and `canari_push.mm`; no `Localizable.strings` entry (built, RC-7) |
| Deterrent against capture | none possible | none | `FLAG_SECURE` is native, optional (D4) | none supported |
| Save own take | download | download | gallery plugin (exists) | gallery plugin (exists) |

**So the build is almost entirely shared TypeScript.** Native work is limited to the push surfaces
(since WP-PUSH-I18N, one Rust branch and its tests: section 12) and an optional Android window
flag. The camera needs none - the point of building the capture screen in the WebView.

## 6. Push, moderation, accessibility, i18n

### Push text

Push for a DM, group or salon message is composed ON THE DEVICE from the decrypted message, in the
LANGUAGE THE MEMBER CHOSE inside Canari (mirrored into `push_context.json`,
[mobile](../mobile.md#the-language-a-notification-speaks)). The server writes no sentence for a chat
message and cannot: it holds ciphertext, so no `contentKey` is involved (those are social-service's,
for posts and events). **As built (RC-7, section 12), and as it changed from this study's first
draft:**

- The line is written by the **Rust push scanner**, not by three native tables: since WP-PUSH-I18N
  (#2037) every sentence the scanner composes - the voice note's included - lives once, in fr and en,
  in `mobile/push_text.rs`, and Android, the NSE and `canari_push.mm` post what Rust returns. A reel is
  `PushText::Reel`: `🎬 CanaReel`, and with a caption `🎬 CanaReel : <caption>` / `🎬 CanaReel: <caption>`
  (the caption FOLLOWS, where a photo's caption replaces "Photo": the banner must still say a reel is
  waiting). The sender's name is the title (DM) or the prefix in the group/salon line, exactly as for
  every message. The emoji follows the four media lines beside it (`📷 Photo`, `🎥 Vidéo`, `🎤 Message
  vocal`); the study's "no emoji" was written for native tables that no longer hold these lines.
- `mediaKind` is `"reel"`, derived from the DECLARED `intent` (field 14 = 1 on a video, the rule of
  `isReelMessage`), never from the mime type, so a picked clip stays `🎥 Vidéo`. An intent value the
  reader does not know (2, view-once) stays a video.
- **No thumbnail, ever, as a fact in Rust**: a reel never hands over its `mediaKey`/`mediaIv`, whatever
  its encoding, so no native caller has anything to fetch (the native `mediaKind == "image"` checks are
  a second, independent refusal). Decrypting a 9-35 MB blob inside a background service to draw a
  preview would be the wrong cost and an exposure the tile deliberately avoids.
- When the decrypt fails (a newer epoch in the NSE, [mobile](../mobile.md)) the generic line stays as
  it is for every message - no new fallback.
- Muting, "do not disturb" and per-conversation settings are the conversation's, unchanged.

### Moderation and the report path

**The honest limit first**: a DM or group message is ciphertext; the server has nothing to show a
moderator, and [moderation-and-blocking](../../moderation-and-blocking.md) removed `message` from
`content_reports` for exactly that reason ("reporting a message would mean the client attaching the
decrypted excerpt, which is a privacy decision about what a reporter discloses"). A reel is a harsher
case of the same: a video cannot be an excerpt. So:

| Surface | What exists / is proposed |
| --- | --- |
| DM, group | **Block** (a block is between two people, silent) and **report the USER** (`contentType: 'user'`, exists). No server-side removal of an E2E message. Optional later (D8): "report this message" where the reporter chooses to DISCLOSE the CEK and `mediaId` so a moderator can fetch and decrypt the video - an explicit act, in the report, never automatic |
| Salon | The community's existing moderator delete, which now also purges the blob through the allowlisted internal route (2.3); the salon's report path is whatever the salon has, plus the user report |
| A reel ABOUT to be sent | a mute check at send, as `publishReel` does ("the mute check"): a muted member cannot send a reel to a community they are muted in |

A hidden-by-moderation salon message must hide the tile too (the renderer reads the same row flags as
any message). **A reel message is not forwardable (3.3), which is also a moderation property**: it can
only be as widely seen as the audience it was sent to.

### Accessibility

- The tile is a real `button`, with an accessible name built from typed parts: "CanaReel de <name>,
  0:42, envoye il y a 3 h" (and "expire" for a tombstone), never from the caption alone.
- The viewer announces open/close, has a visible close, an Escape key and the arrow keys (the wide-screen
  step buttons exist), and respects `prefers-reduced-motion`: no swipe animation, **no autoplay-on-open
  motion** - the player starts paused with a visible play control (an OS-level reduced-motion member
  should not be handed a looping video).
- A reel has no captions (no speech-to-text exists here). The mitigation is the optional TEXT caption
  the sender types, read by the screen reader, and the sound-off default that makes the video usable
  without audio. Said plainly in the page so nobody claims otherwise.
- The hold-only shutter needs the toggle alternative (section 1).
- Focus returns to the tile that opened the viewer. Contrast: the tile's glyph and duration sit on a
  scrim token, never a raw colour (design-reference).

### i18n keys (Paraglide, French default, English second; none inline)

`reel_chat_camera_button` ("Camera"), `reel_chat_attach_entry` ("CanaReel"), `reel_chat_send`
("Envoyer"), `reel_chat_photo_note` ("Cette photo sera envoyee comme une image ordinaire"),
`reel_chat_sender_note` (the 30-day sentence of 3.3), `reel_chat_preparing`, `reel_chat_sending`,
`reel_chat_send_failed`, `reel_chat_send_retry`, `reel_chat_tile_label` (the accessible name, with
parameters), `reel_chat_expired`, `reel_chat_expired_label`, `reel_chat_open_error`,
`reel_chat_muted_in_community`, and the viewer's `reel_chat_viewer_*` set. The push line is NOT a
Paraglide key nor a native-table key: it is `PushText::Reel` in the Rust scanner (`mobile/push_text.rs`,
RC-7), where every push sentence the scanner composes lives since WP-PUSH-I18N.

## 7. The work packages, in order

Each is one pull request, small, with its test named, and none starts before the one it names. Efforts
are for one engineer including tests, in days.

| WP | What | Tests / verification | Effort | Needs |
| --- | --- | --- | --- | --- |
| **RC-0** | **Measure and audit, no code.** Prep time of a 90 s IN-APP take on both phones at the post profile and a chat profile (output size, thermal); WebCodecs on WebKitGTK; the salon media-download access rule (2.3); outbox row size with a real 14 MB and 28 MB payload; the storage forecast re-read with an expected volume; the weak-network page's decisions | numbers and a table added to this page; nothing merged but docs | 1.5 | the weak-network PR on `main` |
| **RC-1** | **The wire contract**: `MediaIntent`, `duration_ms`, `expires_at_ms` in `MediaMsg`; `MediaRef` / `MediaEnvelope` / `OutboxMediaPayload` carry them (written ONLY when set, as `voiceNote` is, so an old message reads unchanged); bindings regenerated | proto round trip both ways, the envelope decoders drop an absent intent, an unknown value reads as ordinary, an OLD reader fixture still plays | 1 | RC-0 |
| **RC-2** | **media-service `chat-reel`**: class, age sweep through `isSweepable`, `reel_expired` tombstone, stats and the `/admin/storage` line, owner `DELETE`, the env-overridable window; client `encryptAndUpload` accepts the class | unit: sweep by age not idleness, allowlist (an untouched `reel`/`archive`/`association`/none), tombstone reason, stats, owner-only delete; **real** media-service over HTTP on the bench with the window shortened | 2.5 | none (parallel to RC-1) |
| **RC-3** | **The chat profile** in `prepareVideoForUpload` / `videoEncodingPlan.ts` | plan unit tests (sizes at 20/60/90 s fit `maxBytes`), and the device table of RC-0 re-run for the shipped numbers | 1 | RC-0 |
| **RC-4** | **Capture destination**: `destination` prop, the overlay layer with its history entries and `fullscreen-place-open`, the composer camera button and "+" entry, "Envoyer", the photo-as-image branch, the accessible shutter toggle, the mute check; i18n | component tests (the overlay mounts, Back ends take then review then layer, the photo goes the image path, the feed destination is byte-identical), harness row on both phones | 3 | RC-1, RC-3 |
| **RC-5** | **Outbox**: the raw-take store, the prepared file OUTSIDE the row, states `preparing`/`sending`/`failed`, cancel, resume; the resumable chunk upload and its server offset route | outbox tests for each state and a crash at each stage (no double upload, no lost take); chunk-resume unit on media-service; a throttled-network run (`offline-and-weak-network` is the model) | 4-5 | RC-2, RC-4, the weak-network PR |
| **RC-6** | **Built 2026-11-02 ([section 18](#18-what-the-tile-and-viewer-package-rc-6-built-2026-11-02)).** **The tile and the viewer**: `MessageMediaRenderer` reel branch, tombstone, conversation mode of `ReelViewer`, no save/forward, cache hygiene at expiry, accessibility. **Amended 2026-10-30 (15.4)**: a `410` met in the viewer is reported back to the tile and kept on the message's local row (`purged`), drawn "CanaReel supprimé" before the hint's expiry and "expiré" after - a shared blob can now vanish from a conversation nobody in it touched | **a mounting test of the branch** (lesson of #1229), every state, reduced motion, the action sheet drops forward/copy, `410` and the hint both draw the tombstone; a `410` from the viewer persists `purged` and survives a reload | 3.5 | RC-1, RC-2 |
| **RC-7** | **Push** (BUILT 2026-10-19, section 12): `mediaKind` reel and the `PushText::Reel` line in the shared Rust scanner, which Android, the iOS NSE and `canari_push.mm` all call; no thumbnail | Rust unit tests (Kotlin changed by comments only, nothing to unit-test there; no native string table changes); on a phone with the app killed, a DM, a group and a salon each read on the lock screen (the device-verification check B pattern) | 2 | RC-1 |
| **RC-8** | **Salons and moderation**: the salon send path, social-service's moderator delete purging through `chat-reel-purge` (ownership allowlist), the user-report entry from the tile's menu, optionally the disclosed report (D8) | social-service unit and the real-database path for the delete; a moderator run on the bench | 2.5 | RC-2, RC-6 |
| **RC-9** | **Campaign rows and the hardware pass**: DM, group and salon, web + Android + iOS, a weak-network run, the 30-day crossing on a bench with the window shortened, an expiry read of every surface. **Amended 2026-10-30**: one take sent from the tab to a DM, a group and a salon at once (one upload on the server, three messages); a send refused in one target while the others go; a moderator's purge in the salon read as a tombstone in the DM; the two encoders never running together (15.2) | new rows on [cross-client-testing](../../cross-client-testing.md) through `bun rows.mjs`; the user's look on both phones | 3 | RC-4 to RC-8, RC-12 to RC-14 |
| RC-10 | *Later*: "opened" signal (D3), then view once for DMs (3.4, with its own `minClientVersion` gate) | its own study when asked | - | RC-9 |
| RC-11 | *Later*: prepare while the member reviews | measured battery cost on discarded takes | 1.5 | RC-5 |
| **RC-12** | **Built 2026-11-02, switch off outside dev builds ([section 19](#19-what-the-send-to-sheet-rc-12-built-2026-11-02)).** **The "Envoyer à..." sheet** (15.1, 15.8): the tab's review action, `ReelSendSheet` with "Publier sur CanaReels" first, the list source and its permission filter, the search, multi-select and the server's target cap, the hand-over to `ReelPublishSheet` when the feed row is ticked, i18n, accessibility | component tests: the feed row is first and alone reproduces today's path byte for byte; a read-only or muted salon is not listed; the cap; Back returns to the take; a press writes ONE take and N sends (asserted on the outbox fake) | 3 | RC-13 (to send); RC-8 for the salon rows |
| **RC-13** | **Built 2026-11-01, switch OFF ([section 17](#17-what-the-multi-target-outbox-rc-13-built-2026-11-01)).** **The multi-target outbox** (15.2, 15.7): the take row and N send rows written in one transaction, the take withdrawn when no send names it (durable reference, no counter), per-send failure and retry, the "expired before it was sent" refusal, the sent-take record and "Supprimer partout", the encoder lease shared with `publishReel`; the take ADOPTING the publish step's upload (`awaitsPublish`, the ref written before the post, the chat hold before the first send - 15.5); **RC-5's single-target entry becomes the one-send case** (one path) | the RC-5 kill-at-each-stage suite re-run with 3 sends, plus: a kill between the take and its sends (impossible by the transaction, asserted), one send refused for good while two go, a cancel of one send keeps the take, the last cancel releases the session and deletes the blob, a send held past its hint fails for good; feed + chats: ONE upload on the fake server, a post refused after the upload still sends the chats, a publish step left before its upload makes the take upload its own | 5 | RC-5, RC-14 |
| **RC-14** | **BUILT 2026-11-01 ([section 16](#16-what-the-shared-file-server-package-rc-14-built-2026-11-01)).** **Server changes for a shared file** (15.3, 15.4, 15.7): media-service HOLDS per object (`post`, `chat` with its due time), the sweep and stats reading them, an owner-only idempotent chat-hold route (moving a `reel-pending` to `chat-reel`), the post claim accepting `chat-reel` -> `reel`, `reel-purge` carrying its reason (`moderation` purges, `author`/`retention` release), the sender's `DELETE` releasing its hold; the salon send declares the reel's `mediaId` on its `channel_messages` row (**an additive migration, APPROVED by the owner 2026-10-30**); `chat-reel-purge`'s allowlist = moderator of THAT salon + the row names the id + the blob's owner is the row's proven author + a `chat` hold; `chatReelMaxTargets` in `reel-limits`; the owner-delete justification rewritten in [media-service](../../services/media-retention.md#reel-files-and-holds) | media-service: a published-and-sent file survives its post's author delete and its 30-day chat hold alone, goes with the last hold, goes at once on a moderation purge; a held `reel-pending` is not swept at 24 h; social-service spec and the real-database path: a moderator of salon S cannot purge a blob only salon T names, nor one whose owner is not the row's author; a lying declaration of another member's id is refused; every later reader gets `410` | 4.5 | RC-2; lands WITH RC-8's purge, deployed on both estates before any client creates a hold |
**Total for the first usable version (RC-0 to RC-9): about 21-23 engineer-days; send-to-many
(RC-12 to RC-14 and the RC-6/RC-9 amendments) adds about 15.** The ordering puts the
two server/contract packages (RC-1, RC-2) first because everything else is blind without them, and the
pipeline (RC-5) before the UI polish because a reel that cannot survive a weak network is a feature
that works in the office.

**The list as it stands on 2026-11-08, item by item, with the readings the production flip waits on, is
[section 21](#21-what-stands-between-main-and-the-production-flip-2026-11-08); the paragraph below is
its history.** **What must exist before `CHAT_REEL_WRITER_ENABLED` turns on (re-ordered 2026-10-30, re-read against
the owner's decisions of 2026-11-01, D-salons-later and D-sheet-after in 9.1).** Built and
merged: RC-1 to RC-5, RC-7, and (1) RC-3's profile and 60 s cap wired into
`prepareQueuedChatReel` and the chat camera (section 14, 2026-11-01), and (2) the session-leak P2 (the
durable release mark of section 14, 2026-11-01). Built: (3) RC-14 (section 16, 2026-11-01), deployed
on both estates before any client creates a hold. Owed, in this order:
(3b) **RC-13 - built 2026-11-01 (section 17), before the switch as decided: once a reel is written in the field, a
single-target RC-5 row persisted in a member's outbox would need a legacy decoder when the shape
changes; while the switch is off no such row exists anywhere**; (4) RC-6 (with its 410 amendment,
since a shared blob can vanish under any tile) - **built 2026-11-02, section 18**; (5) **the salons stay out of the writer until RC-8
lands (D-salons-later)**: the switch turns on for DMs and groups, a salon keeps its photo-only camera
(`reelMessages = !isChannel`, section 13), so RC-8 is NOT a precondition of the switch; (6) the
readers at the `minClientVersion` floor - **MET on both estates (read 2026-11-02): the reader is
`v1.2.2` (#1659), production's floor `1.5.1`, dev's `1.2.7`**; the row, with what the floor does and
does not cover, is in [legacy-compatibility](../../legacy-compatibility.md). **RC-12 (the sheet) follows the switch, in the NEXT release
(D-sheet-after)**: the first visible version is "film from a conversation, send to that
conversation" - the in-conversation camera is a complete writer on its own, and the sheet only adds
targets to the same outbox shape. **The switch is turned on in a PRE-RELEASE, read on both bench
phones (the Mi 9T and the iPhone 12), before any stable carries it.** RC-9 closes both.

#### The writer switch for dev only (owner, 2026-11-02)

**Superseded by the production flip for `1.7.0` ([21.1](#211-the-switch-and-the-flip-pr)): the line is
`true` in every build. What follows is the dev-only period's history.**

The owner's decision of 2026-11-02: the switch turns on **for dev only**, once the bench readings pass;
production stays off until he says so. **Mechanism: the build's environment, the precedent of
`CALLS_ENABLED`'s lot 1.** `CHAT_REEL_WRITER_ENABLED = deployEnvironment() === 'development'`: a
build made for `dev.canari-emse.fr` (the dev web estate and every pre-release store build, which
`android.yml`, `ios.yml` and `build.yml` point at dev and nowhere else) carries
`VITE_DEPLOY_ENVIRONMENT=development`; production web and every STABLE store build never set it.
Deterministic and compile-time: no timer, no server read, no fallback, no migration. A dev writer
only ever writes on the dev estate, whose members all run dev builds or pre-releases, every one
above the reader floor ([legacy-compatibility](../../legacy-compatibility.md)).

**What it does not give, said plainly:** no production kill switch without a store release - the
production flip is a later one-line pull request for a stable. **The alternative, if the owner wants
one,** is a server mode as `calls_mode` / `lives_mode` are: a `platform_config.chat_reels_mode`
column (an additive migration), served by `/api/version`, read by the composer with the build
switch, set in `/admin/platform`. Larger (a migration, six copies of the mode values and their
agreement test), and it only hides the camera: a reel message is ciphertext the server cannot
recognise, so no server-side refusal backs it - which is why the build switch is preferred here.

**Release shape.** The reader (RC-1 contract + RC-6 tile, so every client can DRAW a reel message and
its tombstone) ships before the writer (RC-4 camera entry), the order used for Graine v2 and the
segmented media writer: a message a client cannot draw is worse than one it draws as a plain video.

**State (re-read against the tags 2026-10-24):** the reader (#1659, RC-1 with the tile) and the
server class (#1661, RC-2) shipped in `v1.2.2`, RC-7 (native push, #2112) in `v1.3.1`; RC-3/RC-4
(#2098) and RC-5 (resumable upload, #2117) are merged with `CHAT_REEL_WRITER_ENABLED` OFF, in no
release yet. Owed before the switch moves: the chat profile and the 60 s cap wired into the queued
reel, the durable release of an upload session an offline device leaked, the RC-0 re-run and the
readings on both phones (the pull requests' own "Owed" lists).
RC-2's `chat-reel` class is server-side and safe to ship first (nothing sets it yet). The stable follows
the usual two-release sequence ([CLAUDE.md](../../../../CLAUDE.md) "gesture two") with a pre-release on dev
and the testers.

## 8. Risks

| Risk | Why it matters | Mitigation |
| --- | --- | --- |
| **Storage growth** | 30-day, ~14-35 MB each, any member, any conversation; the shared host measured 60 % used on 2026-10-09 ([backlog](../../backlog.md)) | RC-0 forecast, chat profile, the per-member daily cap (D7), the `/admin/storage` line and an `overdue` figure |
| **A 90 s preparation on a phone** | unmeasured; may be minutes on the iPhone 12 | RC-0 first; the raw-take store (a kill loses nothing); the review-time prepare (RC-11) |
| **The outbox holding the file** | a 37 MB row is the wrong shape | the file outside the row (RC-5) |
| **Single-request upload** | 90 % lost on a cut | the resumable part upload; depends on the weak-network work |
| **The promise** | "ephemeral" read as "private from the recipient" | the copy of 3.3, nothing claims screenshots are blocked, `FLAG_SECURE` is NOT the default |
| **Old clients** | draw a reel as a video with a download, which is softer than the promise | accepted for the plain reel (the server's copy still goes at 30 days); view once is gated on `minClientVersion` |
| **E2E means no server moderation** | a DM or group reel cannot be reviewed | block, user report, the optional disclosed report (D8); said on the page, not hidden |
| **Salon access rule unverified** | who may fetch the blob | WP-RC-0 audit; consistent with every salon attachment until proven otherwise |
| **Hold-only shutter** | a motor-access regression, now repeated in a chat | the accessible toggle in RC-4, then given back to the tab |
| **A branch no test mounts** | #1229 lost every photo to a video branch | the mounting test is a stated deliverable of RC-6 |

## 8b. What the reader package (RC-1) built, and what it did not (2026-10-09)

**Draft pull request, waiting for review after the 1.2.0 stable: it changes the wire format.** READER
ONLY - nothing in the app can send a reel message yet (no RC-4 camera entry, no RC-5 upload), so a
`REEL_MESSAGE` only ever arrives from a client built later.

- **Wire** (`libs/proto/canari.proto`): `MediaMsg.intent = 14` (`MediaIntent`: `NONE = 0`,
  `REEL_MESSAGE = 1`, 2 reserved for view-once), `duration_ms = 15`, `expires_at_ms = 16`. Written ONLY
  when set. An OLD client skips the three fields and plays the blob as a plain video (pinned by
  `codec.reelMessage.test.ts` against the schema as it stood); a client that knows the field but not the
  VALUE reads an ordinary attachment, never an error. The native push readers (Rust `proto_fields.rs`,
  Kotlin, Swift/NSE) read `MediaMsg` by field number and ignore the three, so a push still says "video"
  until RC-7 (section 12 - it now reads `intent`): **compile-checked and unit-tested in Rust only, NOT run on a device.**
- **Model**: `MediaRef.intent / durationMs / expiresAtMs`, the stored JSON envelope, the outbox payload
  (`prepareMedia` writes the declaration; nothing sets it yet), `mediaReelProtoFields` /
  `mediaReelFromProto` in `proto/codec.ts`, the ONE place that spells the mapping.
- **Tile** (`ChatReelTile.svelte`, drawn by `MessageMediaRenderer` BEFORE the video branch): 9:16 box
  from `width`/`height`, ThumbHash fill, a play glyph, "Appuyer pour voir", the length. **Nothing is
  fetched before the tap**: `MessageBubble`'s download effect returns early for a reel message and the
  viewer downloads and streams. **Tombstone** once `expiresAtMs` has passed: same box, no ThumbHash, "CanaReel
  expire" and the age only. A `410` met INSIDE the viewer shows the player's own expired state; the tile
  behind it is only told by the hint (a tile that learned from the `410` would need the viewer to report
  back - left for RC-9 to measure).
- **Viewer**: the feed's `ReelViewer` on ONE post-shaped entity (`reelMessageAsPost`, which carries the sender as `authorId` so the slide draws the sender's avatar and profile link, not the "UI" fallback of an empty id; the post `id` stays the message's), `loadPage` empty
  (a conversation's reels are not the feed's; the chain through the conversation's other reels of 3.2 is
  not built). **The save button is in the bar next to the volume, for every reel** (D-save), so the feed
  viewer changed too. A reel message is NOT forwardable (the bubble drops the action).
- **Not built**: the sender, the retention class beyond the RC-2 draft, the resumable upload, push text (RC-7, section 12),
  salons' moderator purge. (The 60 s cap field and the chat encoding profile were built by RC-3, section 11.)

## 9. Decisions

### 9.1 Decided - the UI target is Snapchat (user, 2026-10-09)

| # | Decision | Ruling | Decided by, when | Replaces in this page |
| --- | --- | --- | --- | --- |
| D-view | Replaying a received reel | **Replayable for the 30 days of its life**; the tile reads "Appuyer pour voir"; **NO view-once now** (RC-10 stays later) | the user, 2026-10-09 | 3.4: view once stays a later, separate mode |
| D-size | Caps | **Chat cap 60 s**, profile **about 540p at 1.2 Mb/s** (about 9 MB at 60 s); published reels stay 90 s / 720p. The chat cap is a field of `reel-limits`, never a client constant | the user, 2026-10-09 | 1 (point 2) and 4 (point 1): "90 s" and "14 MB" now read 60 s and about 9 MB |
| D-opened | An "Ouvert" signal | **None**; the existing read receipts only | the user, 2026-10-09 | 3.4 (D3 closed: no) |
| D-save | Saving a received reel | **A SAVE button for ALL reels, public or not**, in the viewer bar NEXT TO THE VOLUME BUTTON (the existing `ReelSaveButton` and gallery plugin) | the user, 2026-10-09 | 3.2 ("no save"), 3.3 (the recipient row), D9 |
| D4 | `FLAG_SECURE` / screenshot blocking | **NOT USED, dropped from the design.** A save button beside a blocked screenshot would contradict itself. **The UI never claims protection**: no "protected" badge, no "screenshots are blocked"; the sender's note says only that the SERVER copy goes after 30 days | follows D-save (the user), 2026-10-09 | 3.3 (the Android row), 5, 8 |
| D5 | Poster on the tile | **Opaque tile from the ThumbHash**, no poster blob | the design's recommendation, taken on the user's instruction, 2026-10-09 | none |
| D6 | Ephemeral photos | **None**: a tap sends an ordinary image | same | none |
| D7 | Per-member daily cap | **500 MB per day for `chat-reel`**, from `ownerId`, answered `429` | same | none |
| D8 | "Disclosed report" of a DM/group reel | **Not in v1** | same | none |
| D11 | Expiry display | **Tombstone with the age only**, no "N days left" chip | same | none |
| D-camera | Which camera a conversation opens | **The in-app CanaReel camera only, no native camera**; ONE "Ouvrir la camera" in the chat and the new-post composer, the gallery picker kept; retention by DESTINATION (post: the post class, published reel: `reel` 30 days, chat: `chat-reel` 30 days); AMENDED 2026-10-19 by the user: a video filmed from the NEW-post composer is a CanaReel (`reel`), the editor and a gallery video stay posts | the user, 2026-10-11 | 1 (the camera entry) |
| D-sendto | What the camera TAB does after a take | **The review's main button is "Envoyer à..."**: a list whose FIRST row is "Publier sur CanaReels" (Snapchat's "My Story"), then conversations, groups and community salons, with a search; **several targets ticked and sent at once** | the owner, 2026-10-30 | section 15; the tab's "Suivant" ([reels](reels.md#publishing-r3-on-c2-and-c3)) |
| D-oneblob | Storage of a take sent to several conversations | **ONE shared file for every chat target**: one upload, one content key carried in each conversation's encrypted message - chosen knowing that a moderator's deletion then erases it everywhere | the owner, 2026-10-30 | 2.2 and 2.3: "one blob, one conversation" (section 15) |
| D-onefile | A take published on CanaReels AND sent to conversations | **ONE stored file**, verbatim: *"Un seul fichier. Il faut réduire au max la charge serveur quand on le peut je pense ;)"* - reference-counted holds, the feed profile and the post's key for the chat copies (no E2E secrecy for them) | the owner, 2026-10-30 | the design's recommendation of two files (15.5) |
| D-delete-one | "Supprimer pour tout le monde" on a take sent to several conversations | **That conversation's message only**, and the file only when it was the take's last send; **"Supprimer partout" is a separate action, offered on the sending device** | the owner, 2026-10-30 (the recommended option, Q2) | 15.7 |
| D-postdelete | The author deletes the feed post of a take also sent to chats | **The chat copies stay until their 30 days**: the delete releases the post's hold only; "Supprimer partout" remains the gesture that ends everything | the owner, 2026-10-30 (the recommended option, Q4) | 15.7 |
| D-photo | A PHOTO taken in the camera tab | **Also goes through "Envoyer à..."**: an ordinary post and/or ordinary images in the chats | the owner, 2026-10-30 (the recommended option, Q3) | 15.1; the tab's photo publish step |
| D-salons-later | Which conversations the writer switch opens first | **DMs and groups first; the salons stay photo-only until RC-8 lands** - the option section 7 already allowed ("or the salons left out of both entries until it lands") | the owner, 2026-11-01 | 7 ("What must exist before the switch": RC-8 is no longer a precondition) |
| D-sheet-after | What the first visible version is | **"Film from a conversation, send to that conversation"**; the "Envoyer à..." sheet (RC-12, on the main camera tab: "Publier" / send to conversations) follows in the NEXT release. **The switch is turned on in a pre-release read on the bench phones before a stable** | the owner, 2026-11-01 | 7 (RC-12 follows the switch, one release later) |

**What the save button changes elsewhere.** Forwarding stays not offered (it copies the `MediaRef`,
so the CEK). A save writes the DECRYPTED video to the gallery through the plugin that already saves a
feed reel: the member's own act on a video they were sent, and the reason nothing here may be sold as
unsaveable. The cache rule of 3.3 (drop the ciphertext at the expiry) is unchanged; a saved copy is
the member's, outside the app.

### 9.2 Still open

| # | Question | State |
| --- | --- | --- |
| D10 | View once for DMs (best-effort), and when | later, after the plain reel message has run for a release; D-view rules it out for now |
| - | The 60 s encode time and real sizes at the decided profile | unmeasured, owed to RC-0 on both phones |
| - | The salon media-download access rule (2.3) | owed to RC-0 |
| Q1-Q4 | The four questions of section 15 | **ALL ANSWERED by the owner on 2026-10-30**, now decisions D-onefile, D-delete-one, D-postdelete and D-photo in 9.1 |
| M1 | Migration: the salon message row declares the reel's `mediaId` (15.4, RC-14) | **APPROVED by the owner on 2026-10-30** ("Oui"), additive: a nullable column on `channel_messages` |

**Not decided here, deliberately:** live streaming (C9, behind the calls revival); stories (C8:
"not now"); and anything that would make the published reel a conversation attachment.

## 10. What the retention package (RC-2) built (2026-10-09)

**Draft pull request, waiting for review after the 1.2.0 stable.** The server class `chat-reel`, in
[media-service](../../services/media-retention.md#reel-files-and-holds):
age sweep from upload through the shared `isDue`, `reel_expired` / `reel_deleted` tombstones answered
`410`, the 500 MB per member per day budget (`429`), the sender's owner-only `DELETE`, stats lines.
Unit specs only; the real-service bench run is owed. The client type `MediaRetentionClass` accepts
`'chat-reel'`; nothing sends it until RC-4/RC-5.

## 11. What the chat profile (RC-3) built (2026-10-18)

**Draft pull request. Nothing sends with it yet**: the writer is RC-4, and it waits for RC-5 (resumable upload) and RC-7 (native push) before any stable (user, 2026-10-14).

- **A profile is a row, not a pipeline.** `videoEncodingPlan.ts` gains `VIDEO_PROFILES`: `feed` (720p short side, 2.5 Mb/s, AAC 128 kb/s: C3, what every call without a profile gets, byte-identical to before) and `chat` (540p, 1.2 Mb/s, AAC 96 kb/s: D-size). `prepareVideoForUpload({ profile: 'chat' })` threads it through the plan, the audio route (a copied AAC-LC track dearer than the profile's audio bitrate is re-encoded) and the AAC probe. Container and codecs are unchanged.
- **The chat cap is the server's.** `GET /api/posts/reel-limits` serves `chatMaxDurationMs` (60 000, `CHAT_REEL_MAX_DURATION_MS`); the client type `ReelLimits.chatMaxDurationMs` is OPTIONAL, so an older server's answer reads as "no chat cap" and no client carries the number. Old clients ignore the extra field.
- **Pinned** by `videoEncodingPlan.test.ts` (540x960 at 1.2 Mb/s; sizes at 20, 60 and 90 s under `maxBytes`; about 9 MB at 60 s; the feed plan unchanged), `prepareVideoForUpload.test.ts` (audio route against the profile's bitrate) and `reel-rules.spec.ts` (the served field).
- **Read on `1.6.3-alpha.2` ([section 20](#20-the-bench-reading-of-163-alpha2-2026-11-02)):** the Mi 9T
  prepares a 57.6 s take in 24.0 s to 7.3 MB; the iPhone 12 sends one in at most 23 s, its split
  and size not readable on TestFlight. The row below stays owed for the iPhone's own numbers.
- **OWED, HARDWARE: the RC-0 device table re-run** at the shipped numbers (encode time and real output size of a 60 s in-app take at the `chat` profile, on the Mi 9T and the iPhone 12). The plan's arithmetic is tested; how long the phones take and what the encoder really lands at is not measured.

## 12. What the push package (RC-7) built (2026-10-19)

**Draft pull request. Inert until the writer ships**: a push for a reel message exists only once a
reel message does, and nothing sends one until RC-4 (behind its OFF switch); the user's rule of
2026-10-14 (no chat-reel writer in a stable before RC-5 and RC-7) is what this package serves.

- **One branch, in Rust, for every platform and every conversation.** `extract_full_message_info`
  (`mobile/proto_fields.rs`) reads `MediaMsg.intent` (field 14) beside `voice_note`: a VIDEO declaring
  `REEL_MESSAGE` (1) - the rule of `isReelMessage` - returns `mediaKind: "reel"` and the line
  `PushText::Reel` (`mobile/push_text.rs`), in the app language each native caller passes down. The
  three decrypt paths all go through it - MLS for a DM and a group, the commit catch-up, and the Graine
  open for a salon - on Android (`CanariFirebaseMessagingService.kt`), in the iOS NSE and in
  `canari_push.mm`, so a reel reads on the lock screen of a killed app exactly where a voice note does.
- **The key is withheld for a reel whatever its encoding**: `mediaKey`/`mediaIv` come back empty, so
  no native caller can fetch or decrypt it for a picture. The native code changed only by comments:
  each caller already passes `mediaKind` through untouched and draws a picture for `image` alone.
- **No string table changed.** The study's plan of two strings in `strings.xml` and the two
  `Localizable.strings` copies predates WP-PUSH-I18N, which moved every sentence the scanner composes
  into Rust; a native copy would be a second table nothing reads. The server is untouched too: a chat
  message is ciphertext to it, and `contentKey` (`PushContentKey`) is social-service's, for posts and
  events, so `push-content.spec.ts` and `nativeStrings.test.ts` have nothing to pin.
- **The FCM cache** stores `mediaKind: "reel"` (the TS reader types it `string`, reads it nowhere) and
  the line as the preview row's content, upgraded by the envelope like every media push row
  ([mobile](../mobile.md)).
- **Pinned** by `proto_fields.rs` (`a_reel_message_is_announced_as_a_canareel_and_never_hands_over_its_key`,
  `a_reel_caption_follows_the_announcement`, `a_single_block_reel_still_withholds_its_key`,
  `only_a_video_declaring_reel_message_is_a_reel`) and `push_text.rs`
  (`every_sentence_is_written_in_both_languages`).
- **NOT verified: everything native.** Kotlin, Swift and Objective-C++ were neither compiled nor run
  for this package (the change there is comments only), and no phone has shown the line. **Owed: check
  [B-reel](../../device-checks-push.md#b-reel-a-canareel-announces-itself-on-the-lock-screen-of-a-killed-app)**
  on the Mi 9T and the iPhone 12 - a DM, a group and a salon, app killed, in French and English -
  which needs a sender with the RC-4 writer switched on.

## 13. What the writer wiring (RC-4) built, and what it did not (2026-10-18)

**Draft, and OFF: `CHAT_REEL_WRITER_ENABLED = false` in `reels/chatReelWriter.ts` is the whole of its safety** (since 2026-11-02 it reads `deployEnvironment() === 'development'`: ON in a dev build only, see [the switch for dev only](#the-writer-switch-for-dev-only-owner-2026-11-02)), the precedent of `SEGMENTED_MEDIA_WRITER_ENABLED`. Flipping that one line needs RC-3 (#2049) wired into the queued preparation (`profile: 'chat'` and the 60 s cap, section 14), RC-5 and RC-7 shipped and the readers at the `minClientVersion` floor; `chatReelWriter.test.ts` pins it per build environment (OFF with `VITE_DEPLOY_ENVIRONMENT` unset - stubbed, never inherited from a local `.env` - and for `production`/`prod`/`staging`; ON for `development`/`dev`).

- **The camera**: `destinationRules('chat', chatFilms)` lets a chat camera film (`photoOnly` off, the microphone asked `separate`, as the post camera does, so a refused microphone keeps the photos). `ChatArea` passes `reelMessages = !isChannel`, so **a salon never films** (its send path is RC-8's); `ChatComposer` asks `chatReelAllowed(...)`.
- **The mark**: a video handed back by the chat camera is marked on the FILE (`markChatReelTake`, a `WeakSet` like `capturePoster.ts`), because the composers' one attachment path is `File[]`. A gallery pick is never marked.
- **The declaration**: `prepareOneChatVideo` carries the mark onto the PREPARED file with its length; the MLS send builds `intent`, `durationMs` and `expiresAtMs` (send time + 30 days, `chatReelDeclaration`, the clock passed in) into BOTH the optimistic envelope and the outbox payload, so the tile draws at once. The ThumbHash comes from the camera's poster.
- **The class**: the outbox uploader names `chat-reel` for a declared reel (`uploadClassFor`), `ephemeral` for everything else.
- **Not built**: the cap and the chat encoding profile (RC-3, #2049 - wired in on 2026-11-01, section 14), the salon path (RC-8), push (RC-7). The raw-take store, the resumable outbox states and "Envoyer" sending at once are RC-5's (section 14) - since RC-5 a filmed take is no longer STAGED.

## 14. What the resumable outbox (RC-5) built, and what it owes on devices (2026-10-19)

**Draft, stacked on RC-4 (#2098), and OFF behind the same switch**: nothing creates a raw-take entry
while `CHAT_REEL_WRITER_ENABLED` is `false`, because the chat camera cannot film. No migration: every
new field lives in the encrypted outbox payload.

**The path of a take, and the states the bubble shows:**

```
 "Envoyer" in the review (the gesture IS the send, like a voice note)
   -> sendChatReelTake: the RAW take queued at once, `media.prepare = 'chat-reel'`,
      the declaration WITHOUT its length (chatReelPendingDeclaration), the poster's ThumbHash
   -> [blob slot A = raw take, row names A]                                    bubble: queued
   -> upload task (holds an upload slot, outside the lane - WP-OFF-9):
        prepareQueued: prepareVideoForUpload, cancellable          bubble: preparing NN %
        -> prepared bytes written to slot B, THEN the row names B,
           THEN slot A deleted (writeOutboxWithBlob)
        -> uploadResumable (media.ts uploadResumably):
             POST /upload/session -> `media.upload` recorded in the row
             BEFORE the first part                                 bubble: sending NN %
             PUT /parts/:i (1 MiB, sealed one part at a time)
             POST /complete
        -> uploadedRef recorded, `upload` dropped, both slots deleted
   -> the MLS send (durationMs now known)                                      bubble: sent
 failures: transport (or an EDGE 404/409 page) -> waiting, Retry resumes the session;
 preparation failed this time (`encode`) or its result not stored -> error, take KEPT, Retry
 prepares again; preparation REFUSED for good (unreadable, too long, unsupported) -> failed for
 good, the composer's sentence in the thread; app refusal (400/403/404/422) -> failed for good;
 cancel at any stage (running, in backoff, parked, after a relaunch) -> row and both slots gone,
 the server session DELETEd by the WITHDRAWAL (its budget given back)
```

**What each piece is, and where:**

- **The raw-take store is the outbox blob store** (`db/outboxBlob.ts`, offline-and-weak-network
  13.7): AES-256-GCM under a per-entry key that lives only in the encrypted row, in
  `CanariDBOutbox_<userId>`, so the take and the prepared file follow the media-at-rest rule that
  already exists - encrypted at rest, deleted with the entry, erased by the account wipe
  (`accountLocalWipe`) and the device reset (every `CanariDB*` database). Nothing new to erase.
- **Two blob SLOTS per entry** (`<id>` and `<id>#b`, `OutboxBlobRef.slot`). Replacing an entry's
  bytes writes the slot the committed row does NOT name, then the row, then deletes the old slot.
  Overwriting in place put new bytes under a new key while the committed row still held the old one:
  a kill between the two and the take could never be opened again. Entry delete and upload release
  delete both slots; the sweep reads a blob's owner as the id before `#`.
- **Preparation runs in the upload task** (`OutboxDeps.prepareMedia`, wired in `sessionAuth.ts` to
  `prepareVideoForUpload` with the server's plaintext ceiling, the options RC-4 used). Its progress is
  `UploadView.prepared` (`upload_preparing_progress`). A cancel or a Retry aborts the encoder. A
  fault that is a FACT of the take or the engine (`isUnpreparableFault`: unreadable, no video track,
  too long, too large, unsupported) is classified at the preparer's throw as
  `OutboxPrepareRefusedError` and FAILS FOR GOOD (`failPermanently` cause `unpreparable`, the
  composer's own sentence posted in the thread) - a Retry would be refused the same way. `encode`
  (the encoder failing while working) and any other failure is `OutboxPrepareError`, parked as
  `error` with the take kept. A prepared file whose row write fails is NEVER uploaded
  (`OutboxPrepareError` too): a kill after such an upload would prepare again and send a second
  file under the same message.
- **The resumable upload** (`utils/resumableUpload.ts`) is the first client of media-service's upload
  sessions (WP-S1, [media-streaming-upload](../../services/media-streaming-upload.md)) - no server
  change was needed. The SERVER's status says which parts it holds; only the others are sent. The
  state (`OutboxResumableUpload`: CEK, IV, session id, part size, and the SHA-256 and length of the
  plaintext) is persisted before the first part. Parts are sealed on demand (`sealBlobRange`, one
  segment-aligned slice in memory, never the whole blob); the same CEK, IV and plaintext give the
  same bytes, so a re-sent part is harmless. **The digest is the nonce-reuse guard**: a state opened
  for other bytes is discarded (new key, new session), never resumed. A session the server no longer
  has (a JSON 404 from media-service: the 24 h window, the 15 min empty window, a withdrawal) is
  reopened under the SAME key, every part again, said once in the log. **"Gone" is read from the
  ORIGIN as well as the status** (`responseOrigin`, mediaErrors.ts): a non-JSON 404/409 is the edge
  or a proxy during a deploy, says nothing about the session, and is thrown and retried like any edge
  answer - the session kept. The uploader releases a session on a REFUSAL FOR GOOD only; a transport
  failure, a 5xx, an edge page, a local failure and EVERY abort keep it - a teardown (`dispose`, a
  sign-out's controller swap) aborts with the same reason a cancel uses, and its row resumes next
  launch.
- **The WITHDRAWAL releases the session** (`outbox.ts` `withdraw` -> `releaseSessionOf` ->
  `OutboxDeps.releaseUpload` -> `MediaService.releaseResumableUpload`, a `DELETE`). It reads the id
  BEFORE the row goes - this page life's (`openSessions`, which a failed row write cannot lose), else
  the row's `media.upload.uploadId` decoded WITHOUT its file (`getOutboxEntry(..., { withFile: false
  })`, so a cancel never decrypts a 90 s video to learn an id). So a cancel releases whatever the
  entry was doing: a transfer running, waiting in backoff, parked as failed, or never restarted since
  a relaunch - the cases where no abort exists to reach an uploader. A session whose init was in
  flight at the withdrawal is released when that transfer ends - IF its answer arrived. **An init the
  server created whose answer never reached the client** (the abort, a kill or a cut landing between
  the server's write and the response) leaves a session whose id the client never learns, so nothing
  here can release it: it holds an open slot until the server's 15-minute empty-session sweep, the
  only mechanism that covers it (no part was ever staged, so no bytes and no budget beyond the
  slot). A permanent failure that deletes the
  row (group deleted, eviction, an unpreparable take) releases it the same way.
  **A cancel that lands while the preparation's row write is held** (`reelResume` test "A CANCEL DURING
  THE PREPARATION'S WRITE", rewritten 2026-11-15 so the TEST holds and releases the write through a
  promise, never an assertion inside the storage hook, which the outbox swallowed): the write lands
  first under the take's lock, the settles of the withdrawn sends follow, the transfer is aborted
  before the server stored anything, and the session it opened is released. Nothing is left on the
  server. A cancel that arrives AFTER the last send reached the wire answers "too late" and keeps the
  take as its sent record: that stored file is held for the sent message, not an orphan.
  **The release is owed in DURABLE STATE (2026-11-01, `utils/chat/uploadReleaseMarks.ts`).** The
  outbox's `releaseUpload` is `releaseUploadDurably`: the session id is written to ONE device-wide
  `localStorage` key (`canari_upload_release_marks`, `{ ownerId: uploadId[] }`, ids only, no key)
  BEFORE the `DELETE`, and removed only when the server ANSWERED it - a 2xx, or media-service's own
  JSON 403/404/409 (not this owner's, gone, completed), read through `responseOrigin` like every
  session answer. A transport failure, an edge page, a 5xx or a refused token keeps the mark
  (`releaseUploadSession` now returns `answered`/`unanswered`). The session's drain
  (`registerUploadReleaseDrain`, the `pendingGroupExits` shape) releases the owner's marks once at
  startup and on every reconnect, and is detached at sign-out. **Two accounts on one device never
  mix (review of 2026-11-01)**: the drain's owner is FIXED at registration; ONE pass runs at a time
  (a flush waits for the pass in flight); a pass asks before EVERY `DELETE` whether its registration
  is still the current one and stops otherwise, keeping the marks it did not reach; and every
  `DELETE` takes its token through `ownerBoundToken`, which refuses a token whose subject is not the
  mark's owner (`ReleaseOwnerChangedError`, nothing sent, `unanswered`, the mark kept) - so another
  account's 403 can never read as an answer and drop the mark. The 401 renewal already refuses a
  renewed token naming another account (`TokenAccountChangedError`). An EMPTY owner id is a fallback
  signal: no mark is written, the `DELETE` is still tried, the line accuses at ERROR, and an
  unanswered one is the server's 24 h sweep's. Idempotent by the server: a repeat is a 404, an
  answer. **What each former leak path is now:**
  - a cancel made offline: marked, released at the next start or reconnect;
  - a sign-out: never was a leak - the outbox survives a sign-out, and the row resumes its session at
    the next sign-in of that account;
  - an account deletion: media-service's erasure fan-out ends the owner's open sessions itself
    (`cancelAllOwnedBy`, [media-streaming-upload](../../services/media-streaming-upload.md#routes)),
    and the device drops that owner's marks with the rest of its data (`wipeDeletedAccountLocalData`);
  - **left to the 24 h sweep, and why**: a device REVOKED with a reel queued (the factory wipe clears
    `localStorage`, marks included, and a revoked device must not wait on the network before it
    wipes), and the "forgot PIN" reset (the rows are encrypted under the device key the forgotten PIN
    guarded, so no session id is readable). Both need a reel queued at that very moment and cost one
    of 4 slots for a day.
  Pinned by `uploadReleaseMarks.test.ts` (an offline cancel, a "relaunch" that only the store
  survives, the real `releaseUploadSession` against the fake session server: the session closed and
  the mark gone; a 404 is an answer; another owner's marks untouched; a damaged value said at ERROR)
  and media-service's `upload-session.service.spec.ts` / `media.controller.account-erasure.spec.ts`.
- **The tile** shows the sender's own unsent reel with the attachment bubble's figure, cancel and
  retry (`ChatReelTile` `upload`/`uploadFailed`/`orphan`); with no `mediaId` there is nothing to open,
  so no tap is offered. Queued with no transfer running yet it still offers the cancel. Drawn with
  the theme tokens (`cn-scrim`, `red-err`, `cn-yellow`), no raw palette class.
- **Memory**: the upload task takes the payload out of a holder (`launchUpload`), so no closure keeps
  the raw take alive beside its prepared file through the transfer, and a chat reel is sealed from the
  outbox's own `Uint8Array` (`uploadResumably(plaintext, ...)`), no `File` copy. What is left: the
  preparation reads the raw take into a `File` for mediabunny (one copy), and the prepared `File` is
  read into bytes once before it is stored - the peak is about raw + 2 x prepared during the
  preparation's last step, unmeasured on a phone (device table below).
- **RC-4's foreground reel path is DELETED**: a DM or group take never reaches the composer's
  `prepareChatVideo` any more, so `PendingMediaFile.reelDurationMs`, its declaration in
  `handleSendChat`, its poster block in `prepareMediaFiles` and `chatReelDeclaration` are gone. A take
  in a salon (none can be filmed there, RC-8) would be an ordinary video, as it always was.
- **Only chat reels take this path** (`uploadClassFor(media) === 'chat-reel'`); every other attachment
  keeps the one-shot `encryptAndUpload`.

**Tests**: `outbox.reelResume.test.ts` kills the app at each stage on the REAL `SqliteStorage` (a
Map-backed SQL fake, `src/test/outboxSqlFake.ts`) and the real `uploadResumable` against a faithful
fake of the sessions (`src/test/fakeUploadSessionServer.ts`): during preparation, after the prepared
blob before its row, after the row before the raw slot's delete, mid-upload, after `complete` before
its answer, after the ref before the MLS send - each time no take lost and no part sent again beyond
the one cut. Plus cancel during preparation, during upload, in backoff, parked as failed (the
backoff timer advanced by hand) and after a relaunch - each one a `DELETE` the server sees; a
teardown that releases nothing; a prepared file whose row write fails (no PUT, parked); a failed
preparation and its Retry; a refused one that fails for good; and a seeded flaky link.
`resumableUpload.test.ts` pins the protocol, the edge-404/409 cases included; `outboxBlob.test.ts` the slots;
media-service's `upload-session.service.spec.ts` walks the client's resume sequence across server
restarts.

**RC-3 WIRED IN (2026-11-01)**: `prepareQueuedChatReel` (`utils/chat/prepareQueuedChatReel.ts`)
reads the upload limits and `reel-limits` BEFORE the encoder runs, then prepares with
`chatReelPrepareOptions` (`profile: 'chat'`, `maxSeconds` = the server's `chatMaxDurationMs` / 1000,
the plaintext ceiling as `maxBytes`). **There is no fallback to the 90 s reel cap**: `chatMaxDurationMs`
is REQUIRED in `ReelLimits` (served since 89a81ad7d5), and an answer without a usable one
(`servedChatCapMs` is `null`) throws `ChatReelCapMissingError`. That error is ordinary, as is a cap that
cannot be read at all (offline), so the outbox PARKS the take (kept, Retry) and it is never prepared
without its cap. The chat camera arms its ring and checks a gallery pick against
`captureCapMs(limits, 'chat')` (60 s); the feed and post destinations keep `maxDurationMs`. A chat
answer without the cap is said at ERROR when the limits arrive, and the camera does not film (the
"refused" fault). A take over the cap by more than the encoder's 0.5 s grace is `too long`: failed
for good, as this section classifies it. Pinned by `chatReelWriter.test.ts`,
`prepareQueuedChatReel.test.ts`, `outbox.reelResume.test.ts` (the cap unreadable: the real preparer
parks the take) and `ReelCapture.svelte.test.ts` (60 s in a chat, 90 s in the feed).

**Not built**: a caption on a reel (the review has no text field; "Envoyer" sends the take alone),
preparing while the member reviews (RC-11), and a background upload a suspended app continues (the
upload runs in the WebView; a backgrounded iOS app pauses it, and the next foreground resumes it).

**Owed on devices - nothing below has run on a phone:**

| Check | Phone | What it proves |
|---|---|---|
| Kill the app during "Preparation NN %", relaunch | Mi 9T, iPhone | the raw take is read back from IndexedDB and prepared again |
| Kill mid-"Envoi", relaunch | Mi 9T, iPhone | `[UPLOAD-RESUME] session ... resumed: the server holds k/n` and only n-k PUTs |
| A weak link (airplane toggles during the send) | Mi 9T, iPhone | each Retry resumes, one object on the server |
| Progress of a PUT through WKWebView's XHR | iPhone | `xhrUpload` progress events on a raw `Blob` body |
| A 90 s take's real preparation time inside the upload task | Mi 9T, iPhone | the bubble's percent moves, the slot is held, a text sent meanwhile is not held back |
| IndexedDB eviction of a queued take under storage pressure | iPhone | the typed "no longer readable" park, not a ghost |
| The part size through the dev estate's relay | dev, any phone | 1 MiB bodies pass the relay that refused over 1 MiB |
| Peak memory while a 90 s take is prepared and stored | Mi 9T, iPhone | raw + about 2 x prepared at the last step stays under the WebView's ceiling |
| A take prepared while the app is BACKGROUNDED, on Android | Mi 9T | hypothesis to refute: a WebView that reports the AVC/AAC encoder unavailable for a moment (backgrounded, the codec taken by another app) gets `unsupported`, which `isUnpreparableFault` treats as FINAL - the reel would fail for good where a later attempt would have worked. Look for `REFUSED by the preparer` with `unsupported` after a background/foreground cycle |
| Cancel while offline, then online | any phone | `NOT released` logged; the session is the server sweep's, and a later reel still opens a session |

## 15. Send to many - decided 2026-10-30 (built behind the writer switch, section 21)

**Decided by the owner on 2026-10-30** (relayed in French; rows D-sendto and D-oneblob of 9.1):

- From the camera opened by the swipe left (the tab, `CAMERA_PLACE`, [reels](reels.md#the-tab-c5)),
  after a take the main button is "Envoyer à...". It opens a list whose FIRST row is "Publier sur
  CanaReels" (Snapchat's "My Story"), then the conversations, groups and community salons, with a
  search. **Several targets can be ticked and sent at once.**
- **ONE shared file for every chat target**: one upload, one content key carried in each
  conversation's encrypted message. The owner chose it knowing that a moderator's deletion then
  erases it everywhere.
- **And ONE file for the feed and the chats too** (Q1, answered the same day), verbatim: *"Un seul
  fichier. Il faut réduire au max la charge serveur quand on le peut je pense ;)"*. A take published
  on CanaReels AND sent to conversations is ONE stored file (15.5).
- **And, the same day, the recommended option each time**: "Supprimer pour tout le monde" deletes one
  conversation's message (the file only with the last send), "Supprimer partout" is separate, on the
  sending device; the author's post delete leaves the chat copies their 30 days; a photo from the tab
  goes through "Envoyer à..." too (15.7, 15.1). **The salon `mediaId` migration is APPROVED** (15.4).
  Every question of 15.9 is answered.

**The server half (RC-14) is built** (2026-11-01, [section 16](#16-what-the-shared-file-server-package-rc-14-built-2026-11-01));
the client halves are RC-13 (built, [section 17](#17-what-the-multi-target-outbox-rc-13-built-2026-11-01)), RC-12 (built behind the switch, [section 19](#19-what-the-send-to-sheet-rc-12-built-2026-11-02)) and the RC-6 amendment (built, [section 18](#18-what-the-tile-and-viewer-package-rc-6-built-2026-11-02)).

**What this breaks in the sections above, on purpose.** Until now a reel message was filmed inside
ONE conversation (section 1) and its blob served that conversation alone: 2.2 and media-service
justify the sender's `DELETE` by "a reel message cannot be forwarded, so no other conversation can
cite the blob". With D-oneblob the SENDER's own fan-out cites one blob from N conversations. Every
place that leaned on "one blob, one conversation" is designed below rather than found in the field.
Nothing here changes the wire contract of RC-1: each target receives an ordinary reel `MediaMsg`.

### 15.1 The flow

**Superseded on the screens by [section 22](#22-the-two-paths-owner-2026-11-16) (owner, 2026-11-16):**
the tab's review holds "Publier" AND "Envoyer à..." (not "Envoyer à..." in place of "Suivant"), the
sheet's search is at the top and its first row reads "Publier", and the in-conversation camera's
direct "Envoyer" is now a button carrying the conversation's name beside "Ajouter des destinataires".
What a press writes (one take, N sends, the publish step for the feed) is unchanged.

```
/camera tab (ReelCapture destination="feed")
  take -> review (unchanged: editor, sound removal, "Enregistrer")
  main action: "Envoyer à..."                      (was "Suivant")
    -> ReelSendSheet, its own history entry above the take's (Back returns to the take)
         [ ] Publier sur CanaReels                   <- always the first row
         [ search ...                ]
         [ ] the list of 15.8 (DMs, groups, salons, one list)
         footer: chips of the ticked targets, "Envoyer (N)", disabled at N = 0
    -> the press:
         k >= 1 chat targets : ONE take and k sends written to the outbox in ONE transaction (15.2);
                               the camera is free again at once, every target shows its bubble
         CanaReels ticked    : the EXISTING publish step (ReelPublishSheet) opens for the caption and
                               the identity, exactly as "Suivant" did; ITS upload is the take's file
                               (15.5), and its Back never withdraws the chat sends, already queued
         CanaReels alone     : today's path, byte for byte
```

- **The in-conversation camera keeps its direct "Envoyer"** (section 1, RC-4): its conversation IS
  the target. It writes the same outbox shape with ONE send, so there is one path, not two.
- **The new-post composer's camera is unchanged.** Its context already chose the feed; the
  2026-10-19 rule ([reels](reels.md#the-two-ways-into-the-camera-publish-the-same-thing-2026-10-19))
  is about what a FEED publish produces, and that does not move. The tab gains destinations; the
  composer's camera does not.
- **No caption on the chat sends in v1** (RC-5 has none; section 14). The feed caption is the
  publish step's.
- **A photo taken in the tab goes through the same sheet** (D-photo, the owner, 2026-10-30). The
  first row then publishes an ordinary post (the photo rule of [reels](reels.md#one-shutter-and-a-capture-that-is-the-preview-2026-10-05)),
  each chat target gets an ordinary image message (D6). Chats only: one upload under the `ephemeral`
  class - a photo already reaches several conversations through one blob whenever it is forwarded,
  so nothing new is asked of the server. Post AND chats: one file as for a video (D-onefile, 15.5,
  the post's key included), held by the post and by the chats under the holds of 15.3, which RC-14
  extends to a post photo's class.

### 15.2 The outbox: one take, N sends

RC-5's entry is ONE row that owns the take, prepares it, uploads it and sends it to ONE conversation.
It is split in two kinds of row (RC-13):

- **The take** (`reel-take`): the two blob slots, the preparation at the chat profile, the resumable
  session, then `uploadedRef`. It has no conversation and no lane - RC-5's upload task already runs
  outside the lane (WP-OFF-9). It also holds the declaration every send copies: `expiresAtMs`
  (15.3) and, once prepared, `durationMs`. **When CanaReels is ticked too, the take ADOPTS the
  publish step's upload instead of making its own** (15.5): it waits, marked `awaitsPublish`, and
  prepares and uploads at the chat profile only if the publish step ends without an upload.
- **Before the first send, the take puts a CHAT HOLD on the blob** (15.3), so neither a `reel-pending`
  sweep nor the post's end can delete it under the messages.
- **The sends**, one per chat target: an ordinary outbox entry in ITS conversation's lane, naming
  its `takeId`. A send is not sendable while its take has no `uploadedRef`; then it goes through MLS
  (DM, group: `canSendInGroup`, the epoch barrier) or Graine (salon, RC-8) like any media message.
- **Written together.** The take and its N sends are committed in ONE outbox transaction at the
  press: a kill can leave neither a take nobody sends nor a send with no take.
- **The take lives while a send names it - read from durable rows, never a counter or a timer.**
  When the last send row naming it goes (sent, cancelled or failed for good), the take is
  withdrawn: RC-5's session `DELETE` if the upload is unfinished, both slots deleted, and the
  blob deleted by the owner's `DELETE` if NO send ever went out (a blob nobody can cite). Once at
  least one send went, the take becomes the small sent-take record of 15.7 instead.

| Event | What happens |
| --- | --- |
| A kill during preparation or upload | the take resumes exactly as in RC-5 (raw slot, prepared slot, the parts the SERVER reports); every send waits; nothing is sent twice |
| A kill after the upload, some sends done | each send is its own row: the done ones are gone, the rest resume in their lanes; the blob is never uploaded again |
| Cancel from one conversation's bubble | withdraws THAT send; the take survives while another send names it |
| "Annuler partout" (offered on a bubble while the take is not uploaded) | withdraws every send, hence the take and its session |
| The take fails for good (unpreparable, refused) | every send fails for good with the take's cause, its sentence posted in each thread |
| One send refused for good (removed from the group, a `403`, a salon muted or its permission withdrawn since the press) | that send only: its bubble shows the failure with its own sentence; the others go |
| A send still waiting when its `expiresAtMs` has passed (an offline queue of weeks) | fails for good, "expired before it could be sent" - a dead reel is never sent |

**What the member sees.** Each target conversation shows its own bubble from the press (optimistic,
as RC-5's), drawing the SHARED preparation and upload figure. A Retry on any bubble retries the take
while the take is what failed, and only that send once the take is uploaded. The tab shows one
transient line after the press ("Envoi à N conversations") and nothing that stays; a send that
fails for good ALSO posts one notice naming its conversation (`reel_sendto_failed_in`), because the
member is no longer in that thread to see the bubble. No per-recipient "delivered" or "opened" list
(D-opened).

**One encoder at a time.** With one file (15.5) the normal case encodes ONCE. The exception is a
publish step that ends without an upload while the take then prepares its own: the two must never
run together (two WebCodecs encodes of a 60 s take at once is unmeasured on either phone, and each
peak is already large: `publishReel` ~100-150 MB read at the 90 s cap,
[reels](reels.md#is-a-reel-on-the-outbox-path-and-does-the-12-gb-peak-reach-it-no-and-that-is-its-own-finding);
the outbox raw + about 2 x prepared, section 14). So the preparation takes an encoder lease that
`publishReel` also takes; whoever started first holds it. Measured on both phones by RC-9.

**Bounds, in the server's voice.** The number of targets per press is `chatReelMaxTargets` in
`reel-limits` (proposed 15; one press is N MLS or Graine sends), never a client constant. The
500 MB daily `chat-reel` budget is charged ONCE per take, whatever N - at the upload, or at the chat
hold when the take adopts the publish step's file.

### 15.3 Retention - the file lives as long as its longest hold

**Chats only: one blob, one clock.** The `chat-reel` class counts 30 days from the upload, and a
shared blob has ONE upload. What must not drift is the HINT each message carries: every send
declares the TAKE's `expiresAtMs`, written once (today `chatReelPendingDeclaration`: the press time +
30 days), never its own send time. Since the press precedes the upload and the hold, that hint is
never later than the server's deletion: a take queued offline for days draws its tombstone that many
days early, never a live tile over a deleted blob. Accepted. The server's clock stays the authority
(2.4).

**Feed AND chats: no class "wins" - the object is reference-counted.** The two lives differ in kind,
not only in length: a published reel (`reel`) is kept until social-service's `reel-purge` ends it
(its post's retention, the author, a moderator - [reels (server)](../../services/reels.md#the-retention-class-reel-and-the-claim)),
while a chat reel goes by AGE. Letting either clock delete the object would pull it from under the
other. So media-service records, per object, a set of HOLDS, and deletes the object only when the
last one goes (RC-14):

| Hold | Created by | Released by |
| --- | --- | --- |
| `post` | social-service's claim at post creation (the move `reel-pending` -> `reel` today) | `reel-purge` with reason `author` or `retention` |
| `chat` | the take, owner-only, idempotent, before its first send; it carries its own due time (hold + 30 days) | the age sweep at that time; the sender's `DELETE` (which now releases this hold, 15.7) |

- **A purge ends every hold at once**: a moderator (feed or salon, 15.4) and the account deletion.
- **A chats-only take is the degenerate case**: one `chat` hold, exactly today's `chat-reel` object.
  The recorded class stays, DERIVED from the holds (`reel` while a `post` hold exists, `chat-reel`
  otherwise), for the stats and for an older build reading the same index.
- **The `isSweepable` allowlist reads holds**: an object is swept when it has no hold left and its
  class allowed it, never by omission. A `reel-pending` file the take holds is NOT swept at 24 h.
- **Rollback hazard (in the index, as RC-2's):** a build older than RC-14 ignores holds. A `reel`
  object is kept by omission there - the safe direction. A `reel-pending` object with a chat hold
  would be swept at 24 h - the UNSAFE one, so the chat-hold route also moves such an object's class to
  `chat-reel` (which every build since RC-2 sweeps at 30 days by age), and the post claim accepts
  `chat-reel` -> `reel` when it finds a chat hold. No client creates a hold before that server is
  deployed on both estates.
- **Rollback hazard, the post half:** an old social-service with an old media-service ends a
  published reel the only way they know - a `reel-purge` that DELETES. On the author's post delete
  or on the post's retention, a `reel` file that also carries a chat hold is then deleted outright,
  and the conversations it was sent to read `410` before their 30 days. An old social-service beside
  the NEW media-service is safe (it names no reason, and a file a live chat hold keeps has its post
  hold released and is kept - the [legacy shim](../../legacy-compatibility.md)). Both halves are why no client creates a hold
  before RC-14 is on both estates, and why a rollback past RC-14 once holds exist must take both
  services back together, knowingly.

### 15.4 A moderator's delete in one place erases the file everywhere

**Accepted by the owner, said plainly**: a moderator who removes the reel in ONE place - a salon
message, or the feed post when the take was also published - erases the file for EVERY conversation
it was sent to and for the feed. The tiles elsewhere become tombstones. The feed half needs only
`reel-purge` to carry its REASON (`moderation` purges every hold; `author` and `retention` release
the `post` hold alone, 15.3). Two things must be built so that a salon moderator's purge is ONLY
that:

**The purge allowlist still names one salon.** RC-8's `chat-reel-purge { mediaId, ownerId: <author> }`
(2.3) proves the OWNER; with a shared blob it must also prove that the moderator's salon cites it.
Social-service cannot read a Graine body, so the salon send DECLARES the reel's `mediaId` beside its
ciphertext, on its `channel_messages` row. **That is an additive migration (a nullable column),
APPROVED by the owner on 2026-10-30** ("Oui", to "the salon message row records the reel's `mediaId`
so a moderator only deletes what is in their salon"; M1 in 15.9). The purge is allowed when ALL hold:

1. the caller holds the moderation permission in the salon of that row;
2. the row declares that `mediaId`;
3. the blob's recorded owner is the row's PROVEN author (Graine v2) - checked by media-service;
4. the blob carries a `chat` hold (class `chat-reel`, or a published reel the take holds).

A moderator can therefore purge only a blob that a message of THEIR salon names, and only one its
author uploaded. What a lying author can do: declare another blob of THEIR OWN, which a moderator
could then erase - harm to the author alone; declare another member's id - owner mismatch, refused.
The declared id tells the server nothing it did not know: it stored the upload and serves every
fetch.

**The other tiles draw the tombstone cleanly.** A tile fetches nothing before a tap (3.1), so a DM
learns of a salon's purge on the TAP: the viewer gets the `410`, shows the player's expired state,
and reports back to the tile, which records `purged` on the message's LOCAL row - durable, one `410`
per message per device, never one per scroll. RC-1 left this report "for RC-9 to measure"; with a
shared blob it is required, so it moved into RC-6. The tile then reads "CanaReel supprimé" when the
`410` arrives before the hint's expiry, "CanaReel expiré" after, and never the REASON: a DM is not
told that a salon was moderated. An account deletion already erases the blob everywhere the same way.

### 15.5 Feed publish and chat sends of one take: ONE file (decided by the owner, 2026-10-30)

*"Un seul fichier. Il faut réduire au max la charge serveur quand on le peut je pense ;)"* - the
design had recommended two; the owner chose one, to store and upload the take once. What follows
from it, designed:

1. **One encode, at the FEED profile.** The publish step's file (720p, 2.5 Mb/s) is the one the
   chats receive: a chat recipient downloads about twice what a chat-only reel costs (~20 MB rather
   than ~9 at 60 s; nothing is fetched before a tap, 3.1). **The chat cap still holds**: with any
   chat row ticked, a take longer than `chatMaxDurationMs` (60 s) cannot be sent to the chats - the
   rows say so in the sheet, and CanaReels alone takes the 90 s.
   **Checked and closed as designed (2026-11-02, the `1.6.3-alpha.2` bench):** the camera tab recorded 62 s
   and the sheet then withheld the chats ("Cette video depasse 60 s ..."). That is this decision, not a
   defect: the tab's take is also a feed reel (90 s), and nothing knows at the shutter which row will be
   ticked. The `chat` destination (a composer's camera) arms its ring at `chatMaxDurationMs`.
2. **One upload, the publish step's** (`reel-pending`, then claimed by the post; since 2026-11-24 the
   publish QUEUE's, which records the take's id with the post and hands it the file -
   [posts](posts.md#the-background-publish-queue)). The take adopts it
   (15.2): the publish step writes its `uploadedRef` into the take's row DURABLY, right after the
   upload and BEFORE `POST /api/posts`, then the take puts its chat hold (15.3) and the sends go -
   so a post that fails or is cancelled after the upload still leaves the chats their file. A publish
   step left before its upload ends (Back, cancel, a refusal) leaves the take to prepare and upload
   its own at the chat profile. One accepted gap: a kill between the upload's answer and that row
   write leaves an unclaimed `reel-pending` (the 24 h sweep's, as today) and a second upload.
3. **One lifecycle, reference-counted** (15.3): the post's end releases the `post` hold, the 30 days
   release the `chat` hold, the file goes with the last.
4. **One content key - and the chat copies are then NOT end-to-end secret.** A post's CEK travels in
   the post row ([reels](reels.md#the-chantier-the-comparison-the-ten-decisions-the-build-order-user-2026-09-29)):
   feed media is sealed against the storage, not against the server. The chat messages carry THAT
   key, so the chat copies are readable by the server and by anyone who can read the post. **This is
   acceptable only because the post's audience is a superset of what the chat copy reveals**: the
   bytes are exactly the published video, so a chat recipient learns nothing a reader of the post
   cannot, and a reader of the post learns nothing about the chats (the key sits in the post; no
   conversation, recipient or message is reachable from it). Two consequences, stated rather than
   discovered: the UI never calls such a tile end-to-end encrypted, and the sheet says, when the
   CanaReels row and a chat row are both ticked, that the conversations receive the published video
   itself (`reel_sendto_same_as_post`). After the post is deleted, the key the server held goes with
   its row; the chat copies keep playing, but they were never secret from the server, and nothing
   may claim otherwise afterwards.

**The cost the owner took knowingly**: a heavier download per chat recipient, a 60 s ceiling for a
take sent to both, and no E2E secrecy for a published take's chat copies - against one upload and
one stored file instead of two.

### 15.6 One content key across several conversations - what it leaks

- **The CEK is random per take**, derived from no group's secret, and carried inside each
  conversation's own MLS message or Graine body. One encryption under one CEK and IV; RC-5's digest
  guard against nonce reuse is unchanged.
- **A member of A learns the CEK and `mediaId` of a video they were sent, and nothing about B**: not
  that B exists, not its members, not that the take went there. A member of BOTH sees the same
  `mediaId` twice and knows it is the same take - inherent, since they see the same video.
- **The video is as confidential as the weakest of its N conversations**: an epoch secret of ANY
  one of them reveals the CEK. N blobs under N keys would expose the same plaintext under the same
  compromise, so nothing is lost against the alternative; and no OTHER message of B is exposed - the
  MLS secrets are untouched.
- **A leaver keeps the key to a blob they already had** and may fetch it until the 30 days or a
  purge, under the download rule RC-0 still owes (2.3) - the rule of every attachment today. A
  member who joins later never received the message, so never the key (CLAUDE.md queue 2b: a new
  member does not receive the past).
- **The server** stores one object and sees which accounts fetch it, so it can link that fetchers in
  A and B received the same object. N blobs uploaded by one owner in the same second at near-equal
  sizes tell it nearly the same. Stated, not mitigated.
- **Everything above assumes a chats-only take.** A take ALSO published uses the post's key (15.5,
  point 4): the server holds it, and it can tie the published reel to the accounts that fetched it
  from conversations - which it learns of a published reel anyway, minus the fact that those fetches
  came from a chat.

### 15.7 The sender's delete: one message, or the file everywhere (decided 2026-10-30)

Two different acts. Deleting a MESSAGE is the existing "Supprimer pour tout le monde" control event
in one conversation; deleting the FILE is `DELETE /api/media/chat-reel/:id`. RC-2's justification
for the owner's delete now reads "no other PERSON's message cites the blob": every citation is the
sender's own fan-out. **Decided by the owner on 2026-10-30, the recommended option each time
(D-delete-one, D-postdelete):**

- **"Supprimer pour tout le monde" in one conversation deletes that message there.** The blob goes
  too only when it was the take's LAST live send this device knows of; a take sent to one
  conversation therefore behaves exactly as before.
- **A take sent to several conversations also offers "Supprimer partout"** in the sender's menu:
  the message in every conversation it went to, then the blob.
- **How the device knows the siblings: durable state, not a scan.** Once a send has gone, the take
  row becomes a small sent-take record (take id, `mediaId`, the conversation and message ids,
  `expiresAtMs`), encrypted with the outbox and dropped at the expiry. A sender's OTHER device holds
  no such record: there "Supprimer pour tout le monde" deletes the message and never the blob - the
  safe direction, it still goes at 30 days - and "Supprimer partout" is not offered. Carrying the
  sibling list to the sender's other devices would need a self-sync channel that does not exist.
- **The sender's `DELETE` releases the `chat` hold, not the file** (15.3): on a take also published,
  the post keeps it; on a chats-only take it was the only hold, so the file goes as today.
- **The AUTHOR deleting the feed post leaves the chat copies in place until their 30 days**
  (D-postdelete): it releases the `post` hold only. A post delete is a statement about the FEED;
  "Supprimer partout" on the sending device remains the gesture that ends everything. The alternative - a post delete that erases the chats too - would
  turn the author's feed gesture into a purge of conversations the post screen does not show.

### 15.8 The sheet's list

**The order and the labels below are superseded by [section 22](#22-the-two-paths-owner-2026-11-16)**
(owner, 2026-11-16): the search first, a "CanaReels" section whose one row reads "Publier", then
"Récents", then every other group and DM alphabetically; a group's row names a few members. The
filters, the cap, the mute and block reads are as written here.

- **Row one, always: "Publier sur CanaReels"** (labelled "Publier" since 2026-11-16). Disabled with the composer's mute sentence when
  the member is muted where it would publish (the check `publishReel` makes, asked when the sheet
  opens; the server answers again at the publish).
- **Then one list in the conversation list's own order** (last activity first): DMs, groups and
  salons mixed, each with its avatar; a salon reads "<community> - <salon>".
- **Search** filters, locally, on what the client already holds: the conversation name, the DM
  peer's display name, the salon and community names. No server search.
- **Listed**: the DMs and groups the member belongs to (a group not ready to send queues like any
  message); the salons where (a) RC-8 has shipped (it has, section 23: the in-conversation
  camera films in a salon too); (b) the member holds `SEND_MESSAGES` in that
  channel's roles; (c) the member is not muted in the community - **a condition that does not exist in
  the code, see section 23**; (d) the salon is not read-only for them. **Not listed**: a DM with a person the member blocked, a pending invitation or message
  request, a conversation the member left.
- **The list is a courtesy, the server the authority**: a permission withdrawn between the sheet
  and the send is a failure of THAT send only (15.2).
- **Selection**: a checkbox per row with an accessible name ("<name>, conversation de groupe,
  non sélectionné"), the ticked targets as chips in the footer (removable), a tick past
  `chatReelMaxTargets` refused with a sentence, never silently.
- **i18n keys** (Paraglide, fr then en): `reel_sendto_action` ("Envoyer à..."),
  `reel_sendto_feed_row` ("Publier sur CanaReels"), `reel_sendto_search`, `reel_sendto_send`
  (with the count), `reel_sendto_cap`, `reel_sendto_sending` (the tab's transient line),
  `reel_sendto_failed_in`, `reel_sendto_cancel_all`, `reel_sendto_delete_everywhere`,
  `reel_sendto_same_as_post`, `reel_sendto_too_long_for_chats`, `reel_chat_purged`.

### 15.9 Questions for the owner - all answered 2026-10-30

| # | Question | Answer (the owner, 2026-10-30) |
| --- | --- | --- |
| Q1 | A take ticked for CanaReels AND for chats: one blob or two? | **One file** (D-onefile, 15.5) - against the design's recommendation of two |
| Q2 | On a take sent to several conversations, does "Supprimer pour tout le monde" in one of them delete the video everywhere? | **No**: that conversation's message only (the file too when it was the last send), and "Supprimer partout" separately, on the sending device (D-delete-one, 15.7) |
| Q3 | A PHOTO taken in the tab: the same "Envoyer à..." sheet? | **Yes**: an ordinary post and/or ordinary images in the chats (D-photo, 15.1) |
| Q4 | Does the author's delete of the feed post also erase the copies sent in chats? | **No**: the chat copies stay until their 30 days; "Supprimer partout" remains the gesture that ends everything (D-postdelete, 15.7) |
| M1 | The migration of 15.4: "the salon message row records the reel's `mediaId` so a moderator only deletes what is in their salon" | **"Oui" - APPROVED** (additive, a nullable column on `channel_messages`) |

## 16. What the shared-file server package (RC-14) built (2026-11-01)

The server half of section 15, so RC-13 has something to call. **Nothing sends to it yet**: the
writer switch is off and no client creates a hold, and this build must be on both estates before one
does (15.3, the rollback hazard). The mechanism is on
[media-service](../../services/media-retention.md#reel-files-and-holds),
the only copy; what each piece is for:

- **media-service HOLDS** (`post`, `chat {heldAt, dueAt}`), read by one function; an entry with no
  written holds reads them from its class, so the index needs no migration. The class stays written,
  DERIVED from the holds, for the stats and for an older build.
- **`POST /api/media/chat-reel/:id/hold`** - the take's chat hold before its first send (15.2):
  owner-only, idempotent, on a `reel-pending`, `chat-reel` or `reel` of the caller's; moves a
  `reel-pending` to `chat-reel`; answers `{dueAt}`; charges the daily budget once, at the hold.
- **The claim** keeps a chat hold (`chat-reel` -> `reel`, both holds).
- **`reel-purge` carries its REASON**: social-service's post delete sends `author` for the
  publisher and `moderation` for a moderator or an admin acting on someone else's reel; the reel
  worker sends `retention`. `author`/`retention` answer `released` for a file a chat still holds, and
  social-service reads that as done (the row goes, nothing is put on the idle clock). A body with NO
  reason is an older social-service during a deploy (the
  [legacy shim](../../legacy-compatibility.md)): the old delete, or, for a file a live chat hold
  keeps, the post hold released and `refused` answered.
- **Every delete writes its tombstone before awaiting the store**, so a hold or a claim placed during
  the await meets the tombstone and refuses; a failed delete restores the entry for the retry. A
  lapsed chat hold keeps nothing: not counted as shared, re-placed by a new take, refused by the
  salon purge.
- **The sender's `DELETE /api/media/chat-reel/:id`** releases the chat hold, the file only with the
  last hold (15.7).
- **The salon declaration**: `POST .../channels/:id/messages` accepts `reelMediaId` (a UUID, else
  `CHANNEL_REEL_MEDIA_ID_INVALID`), stored on `channel_messages."reelMediaId"` (migration 122,
  APPROVED by the owner 2026-10-30, M1). An ordinary column of the entity, written by the send's own
  INSERT inside its transaction: the deploy applies migrations before it replaces the services, so no
  build naming the column runs without it.
- **The moderator's purge** (`deleteChannelMessage`): a delete by someone other than the author, who
  holds `channel.moderate` in the salon's community, takes the declaration from the row it loads (by
  id AND salon) and, after the delete commits and the salon is told, calls `internal/chat-reel-purge`
  for the ROW's author - in the background, never holding the answer, tracked with the fan-outs so
  a SIGTERM waits for it. The media service refuses a file that author did not upload or that no
  live chat hold keeps. Every failure is logged (`[CHANNEL_REEL_PURGE]`) and never keeps the
  message; the file then lasts until its chat hold lapses.
- **`chatReelMaxTargets`** (15) in `GET /api/posts/reel-limits`, for RC-12's sheet.

**Tests**: `media.service.chat-holds.spec.ts` (a published-and-sent file survives its post's author
delete and its post's retention and lives on its chat hold alone, survives its 30-day chat hold while
the post holds it, goes with the last hold and at once on either moderation purge, `410` after; a
held `reel-pending` not swept at 24 h; the hold route's owner, idempotence, budget and refusals; the
sender's release; the salon purge's owner and hold checks; both delete-during-await races, the
failed delete's restore, the no-reason shim, the lapsed hold), `media.controller.reel-purge.spec.ts`;
social-service `channel.service.spec.ts` (the declaration's write and refusal, the purge's caller,
its order after the answer and its failures), `posts.service.reels.spec.ts` and `reel-retention.scheduler.spec.ts` (the reasons,
`released`), `reel-rules.spec.ts`, and `channel-reel-purge.integration.spec.ts` on a real PostgreSQL
(migration 122 twice; salon S's moderator cannot purge a file only salon T names; a lying declaration
of another member's file is refused; the author's own delete purges nothing).

**Owed**: the bench run against a real media-service over HTTP (with RC-2's); the salon SEND of a reel
(RC-8, after the switch per D-salons-later). The client that calls the hold route is RC-13 (section 17).

## 17. What the multi-target outbox (RC-13) built (2026-11-01)

Section 15.2 as designed, behind `CHAT_REEL_WRITER_ENABLED = false`: **one path** - the chat camera's
single conversation (RC-5) is now a take with ONE send, and `handleSendChat` no longer knows a raw take
(`PendingMediaFile.prepareRaw` is gone).

- **The rows.** `buildChatReelTake` (`reels/chatReelTake.ts`, pure) makes the `reel-take` row - its
  `conversationId` is `REEL_TAKE_QUEUE`, never a group id; it holds the file and `take.sends` - and
  one `media` row per conversation naming `media.takeId`, with no bytes. `OutboxController.enqueueTake`
  writes them through `IStorage.saveReelTake`: on SQLite the N + 1 outbox rows are ONE multi-row
  `INSERT` (`outboxInsertSql`, at most `OUTBOX_ROWS_PER_STATEMENT`), then the echoes, as for a single
  send; on IndexedDB one transaction over `outbox` and `messages`. The echo is drawn with
  `skipDbSave` - it is already on disk.
- **The cap on targets is ONE number on both engines.** `REEL_TAKE_MAX_SENDS` (`sqliteBatch.ts`) is
  the sends that fit beside their take in one SQLite statement, 75 (82 before the outbox row gained `unavailable_answers`, 2026-11-09); IndexedDB has no such bound and is
  held to it anyway, so a take never queues on the web and fails on a phone. `enqueueTake` refuses past
  it with `ReelTakeTooManySendsError` (an `OutboxEnqueueError`), before anything is written. **RC-12's
  sheet caps at `chatReelTargetCap(limits)`**: the SMALLER of the server's `chatReelMaxTargets` (15,
  `GET /api/posts/reel-limits`) and this one, and `null` (no multi-send offered) when the server served
  no usable count - never a guessed number.
- **The take is driven beside the lanes, never in one** (`driveTakes` in `runFlushOnce`): prepared and
  uploaded ONCE through RC-5's own upload task (`launchUpload`, now given the conversations whose
  lanes wait on it). **The preparation runs BEFORE the upload slot is taken** (`prepareOutsideSlot`):
  it waits for the encoder lease, which a publish step may hold for a minute, and a slot held through
  that wait stalled every other attachment behind an encode not yet started. A send resolves its file from its take (`resolveTakeSend`) and answers
  `uploading` until there is one, holding back only what depends on it. Progress and status are
  drawn on every live send's bubble (`viewIdsOf`); a Retry on a send retries the take while the file
  is not there.
- **Liveness from the rows, no counter.** A send is marked `sent` on its take BEFORE its row is
  deleted (`markSendSent`). When any send row goes - sent, failed for good, withdrawn - `settleTake`
  reads the take and the queue under a per-take lock: a send still queued keeps it; one that went
  and stands makes it the SENT-TAKE RECORD (`state: 'sent'`, no file); none withdraws it
  (`withdrawTake`: the transfer aborted, the session released, and a file it holds given back through
  a durable `releasing` state, the row deleted only once `DELETE /api/media/chat-reel/:id` answered).
  An unreadable queue decides nothing (`queueOrNull`).
- **A record is not queued work.** Its `conversationId` becomes `REEL_TAKE_RECORDS`, which
  `getOutboxQueue` leaves out on both engines (before anything is decrypted): no flush reads, drives or
  counts it. `getReelTakeRecords` is its one reader (`reelTakeReachOf`, `reelSendDeleted`); an expired one
  reads as no record. **The records are the leader's** (`maintainTakeRecords`, once per page life at
  the leader's first flush, never in a follower): the expired ones are deleted, and a send a record
  still counts as standing whose message is TOMBSTONED on this device (`isDeleted`) is marked deleted
  - the last one releasing the file. A release moves it back to `REEL_TAKE_QUEUE` - that is queued
  work, retried.
- **A file that lands after the withdrawal is released durably.** A withdrawal while the take's
  transfer or its chat hold is still under way keeps the row `releasing` instead of deleting it; the
  transfer writes its ref onto that row (or the hold its file), and the take drive releases it - or,
  when nothing came of it, deletes the row (giving back the session the row names, after a relaunch).
  The `releasing` drive re-reads the row under the take's lock, so an older snapshot never asks a
  second release. **A `releasing` write that fails is owed, never dropped** (`releasingOwed`): said
  at warn, and the take drive writes it again under the lock (`writeReleasingOwed`) - otherwise the
  withdrawn take would sit undriven until a relaunch.
- **Known cost, kept (verifier's L4):** the upload task's session write waits on the take's lock, so
  a part can wait while a release (`releaseTakeFile`, a network call) holds it. Only during a
  withdrawal or a settle, a delay and never a deadlock - nothing under the lock awaits the upload.
- **No late write resurrects a take, and every take write is the take's lock's.** The upload task's
  session and ref writes, the preparation's write and the adoption's go through `writeTakeRow`: under
  the lock, from the row re-read there (nothing on a deleted row or a record; the ref and the session
  still land on a `releasing` row, whose release owes them). Below it, the store's merge is
  conditional on the row for EVERY entry: SQLite rewrites with `OUTBOX_UPDATE_ROW_SQL` (an `UPDATE ...
  WHERE id`, never `INSERT OR REPLACE`), IndexedDB with a get-then-put in one transaction. The drive
  checks a withdrawal synchronously right before it claims a transfer, and never re-notes a take this
  page life withdrew.
- **Only the leader tab writes take rows** (web). The lock is per tab and the rows are shared, so a
  follower forwards `reelSendDeleted` and `adoptPublishedUpload` to the leader (`forwardReelTakeWrite`,
  `outbox_reel_send_deleted` / `outbox_reel_take_adopt`) and never settles a take: its withdrawal of a
  send deletes the row and asks the leader to flush, whose take drive settles it. A take composed in a
  follower does not wait for its publish step - a wait on another tab's publish would hang on a tab
  that may close, with nothing to tell the leader - so the leader uploads its own file (the forwarded
  adoption is taken if it lands first).
- **A forwarded write no leader takes is never silent.** A DELETION is durable without the event: the
  tombstone is on the shared message row, and the next leader re-derives it (`maintainTakeRecords`
  above; a promotion reloads the page, so a new leader always starts with it) - lost, it only waits.
  The row is read WHERE IT STANDS NOW (`ownStoredMessage`), not under the conversation the press
  queued it for: a 1:1 re-key or a merged thread moved it since.
  An ADOPTION is acknowledged (`outbox_reel_take_adopt_ack`, sent even when the leader's write of it
  failed). The END of the publish wait is the leader's too, since the wait lives where the take was
  composed: a follower that runs the publish queue forwards it (`outbox_reel_take_end_wait`, review
  of #4055), and one following a forwarded adoption is HELD until that adoption's acknowledgement -
  an event, never a clock - so the leader never ends the wait before writing the file it was handed.
- **Failures.** The take's upload failure takes an attachment's dispositions; a refusal for good
  (`too-large`, `refused`, `unpreparable`, `over-budget`) fails EACH queued send for good, its sentence
  in each thread (`failTakeSends`). **`over-budget` is media-service's own 429 for the daily
  `chat-reel` budget**, read from the `code: 'chat-reel-over-budget'` its body carries
  (`CHAT_REEL_OVER_BUDGET`, one copy each side) - never the message; every other 429 (an open-session
  limit, the edge) has no code and stays transient. The take's upload init and the chat hold
  (`holdChatReel` answers `over-budget`) both reach it, and the thread says `outbox_reel_over_budget`. A send past its `expiresAtMs` fails for good (`expired`, `outbox_reel_send_expired`); a send
  whose take row is gone fails as `take-lost` (`outbox_reel_take_lost`).
- **Adoption (15.5).** `enqueueTake(..., { awaitsPublish })` makes the take wait, in this page life
  only, for `adoptPublishedUpload` (fed by `publishReel`'s new `onUploaded`, called after the upload
  and BEFORE `POST /api/posts`) or `endPublishWait`. An adopted file is written as `media.adoptedRef`
  beside the raw take; the take places the chat hold (`MediaService.holdChatReel`) before any send:
  held, it becomes `uploadedRef` and the raw take goes; refused, the take uploads its own; no answer,
  it waits on the ladder.
- **The encoder lease** (`video/encoderLease.ts`): FIFO, abort-aware, taken by `publishReel` and by
  `prepareQueuedChatReel`.
- **The owner is bound once.** `makeOutboxDeps` reads the account when it builds the deps: the chat
  hold, its release and a session release go out under THAT account's owner-bound token, so an
  account switch mid-drive never acts on the first account's files as the second.
- **D-delete-one and "Supprimer partout".** `applyDeleteLocally` tells the outbox when a reel message
  is deleted for everyone (`reelSendDeleted`): the record marks it, and the file is released when no
  message citing it stands. `handleDeleteReelEverywhere` reads the take's reach once
  (`reelTakeReachOf`: its sends still queued and its sends that went and stand) and ends each through
  the one delete path - a queued one withdrawn, a sent one deleted for everyone - which is both
  "Annuler partout" and "Supprimer partout" (section 21).

**Tests**: `outbox.reelResume.test.ts` - RC-5's kill-at-each-stage suite run with ONE and THREE sends
(19 cases each), plus the RC-13 cases: the take and its sends are one statement and a failed write
leaves neither; one send refused for good while two go; a cancel of one send keeps the take;
"Annuler partout"; a send past its hint; feed + chats with ONE upload on the fake server and the hold
before the first send; a post refused after the upload still sends the chats; a publish step ended
before its upload; a refused hold; D-delete-one. And, from the review of #2900: over today's budget at
the upload init and at the hold (each send fails for good, never retried) while a 429 without the code
is retried; a file landing after the withdrawal released from the `releasing` row; a kill while
releasing; a cancel during the preparation's write; a withdrawal while the drive reads the take; two
sends ending at once; a kill between the sent mark and the row delete; a follower tab's forwarded
writes and the leader doing them; the cap refused typed; a take waiting for the encoder holding no
upload slot; the record out of the queue. `outboxPayloadPatch.test.ts` (both engines: a row deleted
during the merge stays deleted), `outboxDepsOwner.test.ts`, `encoderLease.test.ts`,
`chatReelTake.test.ts`.

**Not built here, and why.** The bubble's "Supprimer partout" and "Annuler partout": they are offered
only for a take sent to two or more conversations, which nothing can create before the sheet - built
2026-11-08 (section 21). RC-12 also wires
`onUploaded` / `endPublishWait` from the sheet's publish hand-over - **`endPublishWait` in a
`finally`**, on every way the publish step ends (posted, refused, cancelled, thrown): a take whose
publish wait is never ended waits for that page life - and posts the tab's `reel_sendto_failed_in`
notice. It caps the targets at `chatReelTargetCap` (above). Owed on devices: the RC-0 re-run and the readings, with the switch.

## 18. What the tile and viewer package (RC-6) built (2026-11-02)

Most of RC-6 shipped with the reader (RC-1, section 8b: the tile branch and its mounting test, the
hint tombstone, the conversation viewer on one slide, no forward, no share). This package adds the
**410 amendment of 15.4** and the cache rule of 3.3. Nothing here changes the wire.

- **The 410 travels up, typed.** `PostMedia` gains `onFailure(cause)` (the `mediaFailureCause`
  vocabulary, never a message); `ReelSlide` turns `expired` alone into `onMediaGone`; `ReelViewer`
  hands it to its opener with the post id. The feed passes nothing.
- **It is recorded on the message's LOCAL row.** `StoredMessage.mediaPurgedAt` (Unix ms, this
  device's clock, written by both engines through `messagePayload`, never relayed: a history bundle
  is parsed field by field and does not carry it) and `ChatMessage.mediaPurgedAt`.
  `useMessaging.recordReelPurged(conversation, message, ...)` - the conversation named by the caller,
  the one the bubble is drawn in, since a stored row is keyed by it - writes it in memory (when the
  message is loaded there) and through `updateMessage` (whether it is or not), keeps the FIRST
  instant, and reads the row back before saying it is on disk (`updateMessage` writes nothing on an
  absent row, silently). The tile draws the tombstone at once from its own state either way.
- **Which tombstone** is one pure function, `reelTombstoneOf(ref, purgedAt, now)`: a `410` recorded
  BEFORE the sender's hint is `deleted` ("CanaReel supprime"), at or after it `expired`; no record
  falls back to the hint against the clock. A `410` on a reel with NO hint reads `expired` - every
  writer sets the hint, so such a reel comes from no shipped writer. The reason is never drawn.
- **The local copy goes with the tombstone (3.3).** `dropGoneReelCopy` deletes the Cache API
  ciphertext (`evictCachedReelCiphertext`) once per media id per page life; the next page life asks
  again, a delete of an absent entry being a no-op. Without it a purged reel would replay from the
  cache with no `410` ever asked.
- **A known imprecision, and it touches the LABEL only.** `mediaPurgedAt` is when THIS device's
  viewer first met the `410` - the member's first TAP after the loss, on the phone's clock - not when
  the server lost the file, which no client is told. It is compared with the SENDER's hint, set on
  the sender's clock. So a reel purged early but first tapped after its hint reads "expire", and two
  clocks that disagree can move the boundary by their skew. Nothing else reads the instant: the tile
  is a tombstone either way, nothing is fetched, nothing is deleted on it.
- **Kept across every rewrite of the row**: the history replay (`replayedStoredRow`, read from the
  stored row even when a proven copy replaces a marked one), the FCM-preview upgrade in
  `addMessageToChat` and in `batchAddMessages` (both rewrite the row whole), and a second record,
  which reads the STORED row first and never overwrites its instant (memory is aligned to it).
- **Reduced motion** needs nothing of its own: the global `prefers-reduced-motion` rule of
  `app.css` takes every transition and animation of the tile to nothing.
- **"Copy" stays** in the action sheet: it copies the CAPTION text, never the `MediaRef` - 3.3's
  "forward / copy" is about the media reference, which forward and share already refuse.
- **Known limit, kept:** a salon page refresh rewrites its rows whole (`storeSalonPage`), so a
  salon reel's record does not survive it and the next tap asks once more. Salons are out of the
  writer until RC-8 (D-salons-later).
- **Pinned** by `chatReel.test.ts` (`reelTombstoneOf`), `messagePayload.test.ts` (the field round
  trips, a malformed one is refused), `PostMedia.failure.svelte.test.ts` (`onFailure('expired')`
  once), `ReelSlide.svelte.test.ts` (only a `410` is handed up), `MessageMediaRenderer.reel.svelte.test.ts`
  (the viewer's `410` draws "supprime" and is reported ONCE; a recorded one draws it after a reload
  with no tap; after the hint it reads "expire"; the cache drop once and never for a live reel) and
  `useMessaging.reelPurged.svelte.test.ts` (memory and row, another conversation, the first instant
  kept in memory AND on the stored row, a message no conversation holds, a lost write said),
  `history.replayedStoredRow.test.ts` and `useMessaging.bulkIngest.svelte.test.ts` (the record
  survives a replay and both upgrade rewrites), and `MessageBubble.reel.svelte.test.ts` (the bubble
  hands the viewer's `410` up with its message id, and draws a recorded one with no tap).
- **Read on `1.6.3-alpha.2` ([section 20](#20-the-bench-reading-of-163-alpha2-2026-11-02)): BLOCKED** - the
  sender's delete replaces the bubble before any tap meets the `410`, so the row below cannot be
  produced by that gesture; it needs RC-8's purge.
- **Owed on devices:** with the writer on, a reel purged by its sender (`Supprimer pour tout le
  monde`) read on the other phone as "CanaReel supprime" after one tap, and still so after a
  relaunch with the network cut.

## 19. What the send-to sheet (RC-12) built (2026-11-02)

Sections 15.1 and 15.8 as designed, on the camera TAB only, behind `CHAT_REEL_WRITER_ENABLED` (on in dev builds
only since #2913; owner, 2026-11-02: build it now, ship it behind the existing switch). **Inert while the switch is
off**: `sendToOffered` in `ReelCapture` is false, the review says "Suivant" and opens the publish step
exactly as before, no sheet is mounted, nothing is queued. Filming from inside a conversation is
unchanged (its conversation is the target, no sheet).

- **When it is offered.** The tab's review of a VIDEO, with the writer on AND the server's reel-limits
  carrying both `chatMaxDurationMs` and a usable `chatReelMaxTargets` (`chatReelTargetCap`, the smaller
  of the server's count and `REEL_TAKE_MAX_SENDS`; never a guessed number). A photo keeps "Suivant"
  (below). The review's action reads `reel_sendto_action`; the editor's Next goes to the sheet too.
  **Superseded 2026-11-16 ([section 22](#22-the-two-paths-owner-2026-11-16)):** the review holds
  "Publier" beside "Envoyer à...", and the editor's Next returns to that review.
- **The sheet** (`ReelSendSheet.svelte`): its own history entry above the take's (Back returns to the
  review), the feed row first (disabled with its own sentence when the mute check says muted - asked
  once at open, the server answers again at the publish), a local search, one list in the conversation
  list's order, a checkbox per row (`role=checkbox`, name "<name>, <kind>"), the ticked targets as
  removable chips, "Envoyer (N)" disabled at 0, and a tick past the cap REFUSED with
  `reel_sendto_cap`. The feed row never counts against the cap (it is not a send).
- **The list** (`reelSendTargets.ts`, pure): DMs and groups; NOT a salon (RC-8, D-salons-later), a
  `removed` conversation, a never-admitted invitation, a DM with a blocked person (`listBlockedUsers`,
  read at open). A group not ready yet is listed - it queues like any message.
- **The press** (`ReelCapture.sendTakeTo`, by `reelSendPlan`): *feed alone* = the publish step, byte for
  byte, nothing queued; *chats alone* = `sendChatReelTakeTo` (one take, N sends, ONE outbox
  transaction, one bubble per target; the chat camera's `sendChatReelTake` is now its one-target
  case), a `reel_sendto_sending` toast, and the camera is free at once; *both* = the take is written
  FIRST with `awaitsPublish` and a take id, then the publish step opens with `chatTake`: it hands its
  upload to `adoptOutboxPublishedUpload` before `POST /api/posts` (the `onUploaded` hook RC-13 left)
  and ends the wait (`endOutboxPublishWait`) when it ends, however. **Back from the publish step
  after the sends were queued ends the take** (the sends are never withdrawn, and a return to the
  review would offer a second send of the same take).
- **Withheld from the chats**, said in a sentence under the search: a take whose sound was removed
  (the chat take has no audio-drop path, so it would have been sent WITH sound -
  `reel_sendto_sound_removed_chats`), and a take known to be over `chatMaxDurationMs`
  (`reel_sendto_too_long_for_chats`; `ReelClip.durationMs` is the recorder's clock or the gallery
  container's, absent when unknown, and the outbox still refuses a long one for good). Both can still
  be posted.
- **The tab reaches the messaging layer through a registry** (`reelSendBridge.ts`): the layout's
  `ChatBackgroundService` registers a HOST (the live conversations, the account, `send`, `adopt`,
  `endWait`). What it buys is the no-session case (no host = a toast, the review kept); it does NOT
  isolate the import graph - the capture screen already reaches the chat singleton and the outbox
  through the publish step's pickers.
- **A take never waits for a step that will not come.** After the write of a *both* press, if the
  screen was left, the clip changed or the sheet's Back was pressed during the await, the take's wait
  ends at once (`host.endWait`); `ReelCapture`'s teardown ends a live wait too. A second press of the
  same clip never queues again, and "Envoyer" is disabled while the write runs.
- **A block is not refused by the server on a DM message** ([moderation-and-blocking](../../moderation-and-blocking.md)),
  so the chat rows stay disabled until `listBlockedUsers` answered and for good when it failed (said,
  the feed row still works); the send set is `ticked AND currently listed`; the feed row waits for
  the mute answer (a failed read leaves it open: the publish step asks again before any upload).
- **i18n**: `reel_sendto_*` in `fr.json` and `en.json` (action, title, back, feed row, muted, search, empty,
  no match, kinds, row label, chip remove, cap, silenced, too long, sending (plural), send (plural),
  unavailable, failed).

**Tests**: `reelSendTargets.test.ts` (the filter, the cap, the plan), `ReelSendSheet.svelte.test.ts` (first
row, no salon, a11y names, ticks and cap, search, blocked, muted, silenced, too long),
`ReelCapture.sendTo.svelte.test.ts` (switch off byte-identical, the four plans against a fake host, the
adoption BEFORE `createPost`, Back after the sends, no host), `useMessaging.reelTakeTo.svelte.test.ts`
(one enqueue for N targets, the wait, dedupe, a refused write, a sign-out).

**Not built, and why** - for the owner and the next session:

- **A photo from the tab through the sheet** (D-photo, 15.1): the outbox take is video-only
  (`MediaKind` video, `prepare: 'chat-reel'`); a photo send needs the take to carry an image and an
  `ephemeral` upload, a change to RC-13's rows. Until then a photo keeps "Suivant" and publishes.
  **Built 2026-11-16 another way ([section 22](#22-the-two-paths-owner-2026-11-16)):** a photo is
  sent as ordinary image messages, one per conversation, with no take row.
- **Salons** wait for RC-8.
- **"Suivant" is not renamed in the iOS/Android native strings** - nothing native changed.
- **Owed**: the RC-9 hardware pass (the sheet on both phones, one take to a DM and a group, the feed
  AND chats case with ONE upload on the server), and the sheet's own look read on a phone. **Read
  on `1.6.3-alpha.2` ([section 20](#20-the-bench-reading-of-163-alpha2-2026-11-02)):** the sheet on
  phone A, one take to a group and two DMs, ONE upload, PASS; still owed: the sheet on phone B and
  the feed AND chats case.

## 20. The bench reading of `1.6.3-alpha.2` (2026-11-02)

**Bench.** Phone A = the Mi 9T (sideloaded release APK `1.6.3` / `100600302`, the rig's `owner`
account), phone B = the iPhone 12 (TestFlight `1.6.3 (100600302)`, the rig's `third` account), both
reading `Version de Canari 1.6.3-alpha.2` in Parametres > A propos, both on dev, where the writer is
on (`CHAT_REEL_WRITER_ENABLED`, a dev build). Phone A's console was read over CDP, phone B's through
the device syslog. A third member of the group and of a third DM is a rig account with no phone on
the bench; its half is read on the server. Evidence: `<harness-dir>/a1-bench/r1102-163a2/`.

| Row | Phones | Verdict | Evidence |
| --- | --- | --- | --- |
| A reel filmed in a DM and sent, A -> B | A, B | **PASS** | A: `[video-prep] plan: 540x960, 1200 kb/s, 3.48 s`, `done in 1953 ms: 1632883 -> 661111 bytes`, `1 of 1 went`; B: tile `CanaReel de <A>, 0:03`, the viewer plays it |
| The same, B -> A | B, A | **PASS** | B's take in A's DM (`0:03`), A's viewer plays it (`[reel-viewer] opened`, `settled`) |
| A reel in a group, A -> B and B -> A | A, B | **PASS** | A -> B: `1 of 1 went`, B's lock screen reads it under the group's title and B's group draws the tile; B -> A: A's push service decrypts it as a reel (`decryptProto: success type=media`) and posts it under the group's title - A's tile itself not opened |
| No forward on a reel message | A | **PASS** | the bubble's menu offers Repondre, Epingler, Supprimer - no forward, no copy of the media |
| B-reel, the lock-screen line (French) | A, B | **PASS** | see [device-verification B-reel](../../device-checks-push.md#b-reel-a-canareel-announces-itself-on-the-lock-screen-of-a-killed-app) |
| "Envoyer a..." from the camera tab to three conversations (RC-12/RC-13) | A, B, server | **PASS** | the sheet: feed row first, then the group and two DMs; "Envoyer (3)", toast "Envoi a 3 conversations"; ONE preparation, ONE upload, three sends: `take ... upload started for its 3 send(s)`, `done in 2086 ms: 1430629 -> 583311 bytes`, `every send settled, 3 of 3 went`; B shows the reel in the DM AND the group; the third DM's peer has no phone here, so its conversation is read on the server: 2 queued rows for 1 recipient at the send's second |
| A take over the chat cap withheld from the chats | A | **PASS** | a 62 s take: every conversation row disabled, under "Cette video depasse 60 s : elle ne peut etre que publiee, pas envoyee en conversation." |
| The sender's "Supprimer pour tout le monde" | A, B | **PASS** | A: `take ... withdrawn (its last standing message was deleted for everyone) - its file ... is released`, `chat reel ... released: HTTP 200`; both phones draw "Ce message a ete supprime." |
| "CanaReel supprime" after the sender's delete (section 18) | A, B | **BLOCKED** | not reachable by that gesture: the delete is a control message, so the bubble is REPLACED by "Ce message a ete supprime." before any tap can meet the `410` (D-delete-one, 15.7). The `410` tombstone needs a file gone under a message that still stands - a moderator's purge (RC-8, not built) or a delete message that has not arrived yet; neither was produced on this bench |
| RC-0 re-run, 60 s at the chat profile, phone A | A | **measured** | a 57.61 s in-app take, 29 392 397 bytes raw (`video/x-matroska;codecs=avc1,opus`, 4 Mb/s) -> **7 338 350 bytes** (`540x960, 1200 kb/s`, `avc1.64001f, mp4a.40.2`) in **23 995 ms**; upload about 8 s on Wi-Fi; battery 27.6 -> 28.5 C over the take and its preparation |
| RC-0 re-run, phone B | B, A | **measured, bounded** | a 57 s take: the tap on "Envoyer" at 17:08:08, phone A decrypted the message at 17:08:31, so preparation + upload + send took **at most 23 s**; the TestFlight build writes no console line to read the split or the output size |

**Findings.**
- **P3 - the viewer draws a placeholder "UI" avatar for every chat reel.** `reelMessageAsPost` sets
  no `authorId` (deliberately: nothing may ask the server about the message id), and
  `PostAuthorAvatar` then draws `Avatar userId=''`, whose initials are not the sender's. Seen on both
  phones beside the right name. The fix belongs in the shape the viewer is given (the sender's id
  is known to the bubble), not in a fallback.
- **The 60 s chat cap is not a recording limit.** The camera tab recorded 62 s without stopping;
  the sheet then refuses the chats, as designed. Whether the chat camera should stop at 60 s is a
  product question, not a defect.
- **Phone A, after Back from the camera tab:** `/camera` stayed the route, drawing the feed
  underneath with no header nor tab bar, until a horizontal swipe returned to `/posts`. Seen once.

**Still owed:** English for B-reel; the captioned reel (the chat camera offers no caption field, so
the `🎬 CanaReel : <caption>` line has no writer yet); the salon rows (RC-8); a relaunch with the
network cut on a `410` tombstone, which needs the tombstone first.

## 21. What stands between `main` and the production flip (2026-11-08)

**The owner's goal (2026-11-08):** "Envoyer à plusieurs" from the camera tab - one take, several
conversations, one shared file - ships in `1.6.8`, i.e. the switch can be flipped once the phone
readings below pass. **This replaces D-sheet-after** (9.1: the sheet one release after the writer):
both reach production in the same flip, because they are ONE switch.

### 21.1 The switch, and the flip PR

- **There is ONE switch.** `CHAT_REEL_WRITER_ENABLED` (`frontend/src/lib/reels/chatReelWriter.ts`)
  gates the chat camera's video (`chatReelAllowed`, `ChatComposer`) AND the RC-12 sheet
  (`sendToOffered` in `ReelCapture` = the switch AND the server's `chatMaxDurationMs` AND a usable
  `chatReelMaxTargets`, both served by `GET /api/posts/reel-limits` in the `1.6.7` stable). Since
  #2913 it reads `deployEnvironment() === 'development'`: ON in every dev and pre-release build, OFF in
  production web and every stable store build. **The production flip is that line becoming `true`**,
  with `chatReelWriter.test.ts` pinning it, in its own pull request, cut into a stable after a
  pre-release read on both phones. No server switch exists (the server mode of section 7 was not
  chosen).
- **THE FLIP IS MERGED FOR `1.7.0` (2026-11-16): `CHAT_REEL_WRITER_ENABLED = true`, a constant.** Every
  build films a CanaReel in a DM or a group and offers "Envoyer a..." on the camera tab - production
  web and every stable store build included; a salon keeps its photo-only camera. The stable carries
  it only if the flip is merged BEFORE the last `1.7.0` pre-release is cut (a compiled switch). Pinned
  by `chatReelWriter.test.ts` (every `VITE_DEPLOY_ENVIRONMENT` label, production's unset value first,
  turns it on; a salon never), `ReelCapture.sendTo.svelte.test.ts` (the real switch offers the sheet)
  and `ChatComposer.attachMenu.svelte.test.ts` (a DM's camera reads the chat cap, a salon's does
  not). **Preconditions re-read for the flip:** the readers at the floor - MET, both estates serve
  `minClientVersion` `1.6.6` (read 2026-11-16), above the reader (`v1.2.2`), the push line
  (`v1.3.1`) and the "CanaReel supprime" tombstone (`v1.6.3`), so no admitted client meets a reel
  message it cannot draw and no legacy fallback text is owed ([legacy-compatibility](../../legacy-compatibility.md));
  the floor need not move; the server half (RC-14 holds, `chatMaxDurationMs`, `chatReelMaxTargets`)
  is in the `v1.6.12` production stable. **What the flip does not settle:** the 13 readings of 21.4
  were not recorded when it was merged - they are owed on a `1.7.0` pre-release carrying it, and
  nothing in this pull request claims them. No production kill switch exists short of a release
  setting the line back to `false`.
- **#2861 is NOT the flip PR any more, and must be closed and rebuilt.** It was opened on 2026-11-01
  before #2913: it stacks #2858 (the chat profile) and #2860 (the durable session release), both
  merged since, and flips the switch to a bare `true` over a line that has been rewritten - its diff
  no longer applies, and its reading list predates RC-12/13/14 and the `410` amendment. The new flip
  PR is one line, its test and a changelog fragment.

### 21.2 Between today's `main` and the flip, item by item

| # | Item | State (2026-11-08) |
| --- | --- | --- |
| 1 | RC-1 reader, RC-2 `chat-reel` class, RC-7 push | in production since `v1.2.2` / `v1.3.1` |
| 2 | RC-3 chat profile and 60 s cap wired into the queued take (#2858) | merged 2026-11-01 |
| 3 | Durable release of a leaked upload session (#2860) | merged 2026-11-01 |
| 4 | RC-14 server (holds, hold route, `reel-purge` reasons, salon declaration, `chatReelMaxTargets`) | in the `1.6.7` stable on both estates |
| 5 | RC-13 multi-target outbox | merged, live in dev builds |
| 6 | RC-6 `410` amendment ("CanaReel supprimé" recorded) | merged (#2911); its device reading is row 8 of 21.4 |
| 7 | RC-12 sheet | merged (#2916), read on phone A (section 20) |
| 8 | The readers at the `minClientVersion` floor | MET: both estates serve `minClientVersion` `1.6.2` (read 2026-11-08), above the reader's `v1.2.2` |
| 9 | **"Annuler partout" / "Supprimer partout"** on the sender's bubble (15.2, 15.7) | **BUILT 2026-11-08** (21.3) |
| 10 | **`reel_sendto_failed_in`** - a send failing for good names its conversation to a member no longer in it (15.2) | **BUILT 2026-11-08** (21.3) |
| 11 | **`reel_sendto_same_as_post`** - the sheet says the chats get the published video itself when both are ticked (15.5 point 4) | **BUILT 2026-11-08** (21.3) |
| 12 | RC-0 re-run at the chat profile | phone A measured (section 20: 7.3 MB in 24 s); phone B owed its split and output size (21.4, row 1) - a device measurement, nothing CI can run |
| 13 | The bench readings | 21.4 |
| - | **Not before the flip, said plainly** | **salons** (RC-8: the client salon send of a reel, D-salons-later) - the sheet lists no salon and the chat camera films in none, so no salon row can be read before RC-8; **a photo through the sheet** (D-photo: BUILT 2026-11-16 as ordinary image messages, section 22); the caption on chat sends (none in v1, 15.1). None is a regression the flip creates |

### 21.3 What was built on 2026-11-08 (the code items of 21.2)

- **"Annuler partout" / "Supprimer partout".** The outbox answers `reelTakeReachOf(messageId)`: the
  take's sends still QUEUED and its sends that went and still STAND, from the take row or its
  sent-take record and the queue (`null` for any other message, an expired record, an unreadable
  queue). The delete confirmation of MY OWN reel message asks it when it opens (an event, never
  polled) and, when the take names two messages or more (`reelEverywhereActOf`), offers beside the
  plain delete "Annuler partout" while none has gone, "Supprimer partout" once one has, with a line
  saying how many conversations (no promise about the file: a take also published keeps it on its
  post). Both run `handleDeleteReelEverywhere`: a sent message deleted for everyone through the one
  delete path, a queued one withdrawn; **the reach is a snapshot**, so a queued send the queue no
  longer holds is deleted only if the take now counts it as gone out, and skipped if it failed - a
  delete would name a message no peer has. **One run per take at a time** (an in-flight set of take
  ids; the confirm button is disabled once pressed), and a conversation no longer on this device is
  skipped and said in a toast. The take settles from its rows - the last withdrawal releases its
  session, the last deletion its file's hold. A sender's other device has no reach and offers neither
  (15.7). This replaced the outbox's `cancelTakeEverywhere` and `sentTakeOf`, which nothing called.
- **`reel_sendto_failed_in`, ONE notice per cause.** `OutboxDeps.onReelSendFailed` is told either
  `{ kind: 'send' }` - one send refused on its own (its group gone, the member removed), which names
  its conversation - or `{ kind: 'take' }` - a verdict on the take's file (refused, over today's
  budget, unpreparable, lost, expired) that ends every send, said ONCE per take per page life with the
  conversations it reached, never once per send. The session's toast is `reelSendFailedNotice`: the
  name, "N conversations", or "the conversations you chose" - never a raw id.
- **`reel_sendto_same_as_post`** under the chips when the feed row AND a chat are ticked.
- **Tests**: `outbox.reelResume.test.ts` (the reach of a queued and of a sent take, the failed-in
  conversations of a refused send and of a take over its budget),
  `useMessaging.reelEverywhere.svelte.test.ts`, `MessageBubble.reel.svelte.test.ts` (both labels,
  nothing for one message or another device, never asked for an ordinary video),
  `ReelSendSheet.svelte.test.ts`, `chatReelTake.test.ts`, `reelSendTargets.test.ts`.

### 21.4 The bench readings before the flip

On a PRE-RELEASE carrying 21.3 (the switch is on there): phone A = the Mi 9T (console over CDP),
phone B = the iPhone 12 (the in-app log, or `python -m pymobiledevice3 syslog live`), the rig's
accounts, a group G with both phones and a third rig account, a DM A-B, a DM A-C. **Each row with
each phone as the sender** unless it says otherwise; evidence in section 20's shape.

| # | Row | Pass when |
| --- | --- | --- |
| 1 | **RC-0 on phone B**: a 55-60 s take from the tab to one DM | the log carries `[video-prep] start ...` and `done in N ms: raw -> prepared bytes`; prepared under 10 MB, preparation under 30 s, no WebView reload. Phone A's 24 s / 7.3 MB is the bar |
| 2 | **One take to a DM, G and a second DM** from the tab | ONE `[video-prep]`, ONE upload (`take ... upload started for its 3 send(s)`), `every send settled, 3 of 3 went`; the tile plays on the other phone in the DM AND in G; the third DM read on the server |
| 3 | **Feed AND chats** (CanaReels + G ticked) | the sheet shows `reel_sendto_same_as_post`; ONE upload (the publish step's), the chat hold logged before the first send; the post and G's tile play the same video |
| 4 | **A refused target while the others go**: A offline, presses for G and the DM A-B; B removes A from G meanwhile; A back online | the DM send goes, G's bubble fails with its own sentence, ONE toast names G (`reel_sendto_failed_in`) |
| 5 | **"Annuler partout"**: A offline, presses for 3 targets, then opens the delete of one bubble | the confirmation offers "Annuler partout" (3 conversations); pressed, the three bubbles go, and back online the session is released (`[UPLOAD-RELEASE]`) |
| 6 | **"Supprimer partout"** after row 2 | offered from any of the three bubbles; pressed, the three read "Ce message a été supprimé" on the other phone and `chat reel ... released: HTTP 200`; a plain delete of ONE of them earlier left the other two and the file |
| 7 | **The sender's other device** (A's web tab) | its delete offers neither "everywhere" act (no record), and deleting one message keeps the file |
| 8 | **A moderator's purge, everywhere**: row 3's take, its feed post deleted by an ADMIN | the tile in G and the DM, tapped, reads "CanaReel supprimé", still so after a relaunch with the network cut - the RC-6 row section 20 could not produce (a feed moderation purges every hold, 15.4) |
| 9 | **Weak network**: airplane toggles during "Envoi" of a 3-target take, then a kill mid-upload and a relaunch | each Retry resumes (`[UPLOAD-RESUME] ... the server holds k/n`), ONE object on the server, each send goes once |
| 10 | **A kill during "Préparation NN %"**, relaunch | the take is prepared again, its sends wait, nothing is sent twice |
| 11 | **The chat camera's single send** (in a DM, then in G) - **RETAKE on section 22's screens** | the camera's header reads "Envoyer à" and the conversation; the ring stops at 60 s; the review's button carrying the conversation's name sends one bubble that plays on the other phone; "Ajouter des destinataires" opens the sheet with that conversation ticked, and a second target ticked there sends ONE take to both and returns to the conversation |
| 12 | **The lock screen** (B-reel) for a take sent to G, B's app killed | "CanaReel" in FR and EN, under G's title |
| 13 | **No salon is offered** | no salon in the sheet; a salon's camera still takes photos only |

**The salon rows (a salon target, a salon moderator's purge read as a tombstone in a DM) waited for
RC-8**, which is built since 2026-12-24: their readings are in [section 23](#23-what-the-salon-package-rc-8-built-2026-12-24),
no longer a precondition of anything.

**Retaken on the screens of section 22 (2026-11-16).** The redesign moved the buttons and the list,
not the outbox, the server or the push, so a row whose pass condition reads only those stands where
it was read. **Rows 2, 3, 11 and 13 must be (re)taken on a pre-release carrying section 22**: 2 and 3
press through the new review ("Envoyer à...", and "Publier" beside it) and the new list (sections,
the "Publier" row, the "same as post" sentence); 11 is the conversation camera, whose review is new
(its pass line above is rewritten); 13 reads the sheet's list and the salon camera. **Rows 1, 4 to 10
and 12 are not retaken for the redesign**: a reading already taken on `1.7.0-alpha.5` (rows 1 and 12,
iPhone 12) stands; one not yet taken is simply taken on the new screens. **Row 2 is retaken with a
PHOTO too** (D-photo): a photo from the tab to a DM and G arrives in each as an ordinary image. An "Envoyer à..." reading
the bench cannot stage falls under decision (20) of the owner's 2026-11-16 list and is deleted with
a dated line; a real defect still blocks the flip.

## 22. The two paths (owner, 2026-11-16)

**Decided by the owner on 2026-11-16 from Snapchat's screens** (relayed in French): ONE review screen
and ONE list; only the review's buttons depend on where the camera was opened. All of it is behind
`CHAT_REEL_WRITER_ENABLED` - with the switch off (production) the tab's review is the one "Suivant"
and the conversation camera takes photos, as before, and both are pinned by tests. This section
supersedes the screens of 15.1, 15.8 and 19; what a press writes (one take, N sends, the publish step
and its one file) is unchanged.

| | Path 1 - film first, choose after | Path 2 - choose first, film after |
| --- | --- | --- |
| Opened from | the CanaReels tab (`/camera`, `destination="feed"`) | a conversation's composer camera (`CameraOverlay`, `destination="chat"`, a DM or a group) |
| The camera | no recipient shown | a header "Envoyer à" with the conversation's name under it (`CameraScreen` `title`) |
| The review of a video | secondary "Publier" (the publish step, what "Suivant" did); primary "Envoyer à..." (accent) opening the list. No save button | secondary "Ajouter des destinataires" opening the SAME list with this conversation ticked; primary = the conversation's name and a send arrow (accessible name "Envoyer à <name>"), sending there in one tap exactly as the direct "Envoyer" did (the take handed back, RC-5 queues it). No publish button |
| A photo | the SAME review, "Publier" and "Envoyer à..." (D-photo, owner 2026-11-16); each chosen conversation gets an ORDINARY image message | keeps "Ajouter" (staged in the composer) |
| After a send from the list | the camera is free again | the camera closes back onto the conversation |
| "Publier" ticked | the publish step, then the feed | the publish step, then the camera closes back onto the conversation (`ReelPublishSheet` `onpublishedHere`), no navigation to the feed |

- **A photo from the tab (D-photo, confirmed by the owner 2026-11-16)** takes the same review and the
  same list. Its chat sends are NOT a take: the host's `sendImage` (`useMessaging.sendImageTo`)
  prepares it once (the chat compression, its size and placeholder) and hands it to each chosen
  conversation through the composer's own path (`handleSendChat` with `files`: an ordinary image
  message, durably queued at the tap, the conversation's staging untouched). One upload per
  conversation - a photo is small, and the one-file sharing (15.5) is the outbox's VIDEO take, which an
  image does not enter; with "Publier" ticked too, the post is its own upload and the sheet does not
  say "the published video itself". A conversation not held here is skipped, a sign-out during the
  preparation sends nothing. **Each send is made `elsewhere`** (`handleSendChat` `opts.elsewhere`,
  adversarial review 2026-11-17): the photo was not written in that conversation's composer, so the
  reply armed there stays armed (it used to be consumed and the photo went out as an answer to it), a
  refused file is never re-staged into it, no banner is raised on the conversation on screen, and the
  answer is exact - `true` only when the file was queued (a file-only send used to answer `undefined`
  either way, so a refused conversation was counted as sent). A refusal in some conversations is said
  in a toast naming how many it missed (`reel_sendto_photo_partial`), and the take ends all the same:
  the photo is already in the others. One send tone for the whole press.
- **A ticked target's chip is named from the FULL list** (`listed`, the rows with no search), never
  from the rows the search keeps: a target the search hid used to fall back to the conversation's
  stored name, a raw id for a DM (iPhone 12 reading, 2026-11-16).
- **The list** (`ReelSendSheet.svelte`, built on the share picker's rows - owner: *"reprendre le travail
  déjà utilisé pour share"*): the search at the top; a "CanaReels" section with the one row "Publier"
  (not "Publier sur CanaReels" - owner: *"on peut juste faire Publier"*); "Récents", the first
  `REEL_SEND_RECENT_COUNT` (6) conversations by last activity; then "Groupes et discussions", every other
  one alphabetically (`reelSendSections`). A typed search is one untitled list of the matches,
  alphabetical, "Publier" still first. Round ticks on the right, multi-select, footer chips and
  "Envoyer (N)". **A group's row names a few members** (three, never this account), read from this
  device's LOCAL MLS trees through the host's `groupMembers` (`getGroupMemberIdentities`, no server
  call) and only for an `active` group. **One batch for every listed group, read once MLS is ready**
  (`readGroupMembersOnceReady` awaits `whenMlsReady`): a sheet opened while the login still runs asks
  no tree until it can be answered, a session ending first costs one debug line, and the groups whose
  tree this device lacks are said in ONE warn line for the batch, never one per group (review,
  2026-11-17). **One name lookup per distinct member**, whatever groups they share, not three per group.
- **One list component, two users.** `components/shared/ConversationPickList.svelte` draws the search,
  the titled sections and the rows (avatar, name, community or subtitle, a trailing mark the caller
  draws); it decides nothing (rows, order, role, disabled state and the tap are the caller's).
  `ForwardMessageModal` uses it with ONE untitled section and its own arrow; its behaviour is
  unchanged, and `ForwardMessageModal.svelte.test.ts` was run against the component before AND after
  the refactor (7 of 7 both times). The list can draw a salon row (the forward picker does); the reel
  sheet lists the salons where the member may post since RC-8, [section 23](#23-what-the-salon-package-rc-8-built-2026-12-24) ([reels-in-salons](../../backlog.d/social-spaces-audience-and-communities.md#canareels-sent-to-community-salons-rc-8-the-salon-send-path-and-the-salon-rows-of-envoyer-), `1.7.1`).
- **Every rule of the sheet holds**: the cap (`chatReelTargetCap`; a pre-ticked conversation counts),
  the mute check on "Publier", the 60 s limit and the silenced take withholding the chats, the block
  read, one upload shared by every target, "Supprimer partout".
- **The editor's Next returns to the review** whenever it holds two ways on, so the member chooses
  there; switch off it opens the publish step as before.
- **Not wanted** (owner): a camera icon on each row of the conversation list; a save button on the
  review.
- **Tests**: `ReelCapture.sendTo.svelte.test.ts` (both paths, the switch off on each, the one-tap
  send, the pre-tick, "Publier" from a conversation staying there, no target count served),
  `useMessaging.imageTo.svelte.test.ts` (a photo as one ordinary image message per held
  conversation, the staging untouched, a sign-out), `ReelSendSheet.svelte.test.ts` (search on top, sections and order, the "Publier" label, the pre-tick,
  the group subtitles), `ReelReview.svelte.test.ts` (one action vs two, the send glyph),
  `reelSendTargets.test.ts` (`reelSendSections`, `reelSendKeyOf`, `userIdsOfIdentities`,
  `readGroupMembersOnceReady`),
  `ForwardMessageModal.svelte.test.ts` (the factored list, behaviour unchanged).
- **Readings**: rows 2, 3, 11 and 13 of [21.4](#214-the-bench-readings-before-the-flip) are taken on
  these screens; the others stand.

## 23. What the salon package (RC-8) built (2026-12-24)

A reel can be sent to a community salon, from the camera of the salon, the CanaReels tab and the
"Envoyer à..." sheet. Charter: principle 1 (the message stays the member's, sealed like any salon
message), 2 (the take is durable from the tap), 7 (the salon path reuses what a salon attachment is).
It is behind the same switch as the rest (`CHAT_REEL_WRITER_ENABLED`).

- **A salon has no MLS group, so no shared outbox take.** `sendChatReelTakeTo` splits its targets: DMs and
  groups keep the one take and N sends of [section 17](#17-what-the-multi-target-outbox-rc-13-built-2026-11-01); each salon gets its own salon ATTACHMENT
  (`sendReelToSalons` -> `startSalonAttachment`), drawn at the tap with a reel-tile placeholder,
  and kept in the salon ledger with its raw file like any salon file, so a kill resumes it. A press to
  3 salons is 3 uploads of the same prepared file, never one shared blob: a salon moderator's purge
  therefore ends THAT salon's file only (15.4 still holds for a feed post, which keeps its own hold).
  With "Publier" ticked too, the salons do not wait for the post's upload (they never adopt it).
- **The raw take is encoded once for all the salons** (`salonReelPrepare.ts`): the chat profile under the
  server's chat cap, through the DM outbox's own `prepareQueuedChatReel` and the shared encoder lease.
  The encode is shared by identity of the raw `File`; one salon cancelling never stops the others', it
  stops only when every waiter left. The salon attachment encodes BEFORE its first byte leaves
  (`prepareReelStep`), then replaces the kept raw file and its ledger entry by the prepared ones, so a
  kill after that resumes the upload session of the exact bytes; a kill DURING the encode resumes from the
  raw take and encodes it again - and each of N resumed salons encodes it on its own (the shared encode is
  keyed by the identity of the in-memory `File`, which a restart loses: every resumed row reads its own
  copy of the kept raw bytes), so after a restart N salons cost N encodes, one at a time behind the lease
  (the common press, no kill, still encodes once). The prepared file is written under a FRESH blob id
  (`<messageId>:p`), the ledger entry is rewritten to point at it (`attachment.blobId`), and only then is the
  raw blob dropped, so a kill or a refused write between the steps leaves the old entry resolving; a salon
  whose shared encode was stopped by another salon's cancel parks for a Retry (and a salon asking after the last
  waiter left starts a fresh encode), never stays 'preparing'. A refusal of the preparer is the preparer's own sentence; an encoder the
  app leaving the view stopped keeps the row 'queued' and prepares it again, once, when the app is back in
  view (`holdForView` in `salonAttachmentSend.ts`, the DM outbox's rule; built 2026-12-31, pinned by
  `salonAttachmentSend.reel.test.ts`); a take with no preparer is parked, never uploaded raw.
- **The durable point of a salon take (fixed 2027-01-01, RC-8 step 4 failed on the Mi 9T):** the tap is durable
  once `keepSalonTakeAtTap` resolves - the file in the blob store, THEN its ledger entry - and it is the FIRST
  async step of `sendReelToSalons`. Before, the keep was a fire-and-forget promise started by
  `startSalonAttachment` AFTER the poster's ThumbHash and the echo draw, so a `force-stop` 0.3 s or 0.9 s
  after the tap landed before the write and nothing resumed (the control without a kill worked). Now the
  poster, the echo, the send tone and the upload all come after it; the poster's ThumbHash is added by
  rewriting the entry. A device that refuses the keep returns `null`, warns, and the attachment is started
  NOT `alreadyKept` so it tries once more and tells the member. Pinned by `salonAttachmentSend.durable.test.ts`
  (no entry while the blob write is pending, entry on resolve) and `useMessaging.reelTakeTo.svelte.test.ts`
  (keep before any bubble, attachment or tone). Not native: the take is a web `File`; the camera's own
  native step is not involved in this path. **The id is LIVE from the keep** (`keptAtTap`, fed into `livingSalonAttachmentIds`), or a salon opening in the window would take the entry as an
  orphan and upload it beside the original send; a take whose echo fails or whose account signs out is ABANDONED (`abandonSalonTake`: entry and
  file dropped), never left for the next opening. Each bubble is drawn right after ITS OWN keep (the first tap waits one write, not N), and the
  poster's ThumbHash is computed during that write. **The DM and group path (`sendChatReelTakeToGroups`) keeps a smaller window**: its poster
  ThumbHash and the file read come before its one outbox transaction, so a kill in those first hundreds of milliseconds loses the take (decision:
  not moved, the row carries the placeholder; a re-read on a pre-release says whether it is worth a rewrite). A kill still loses the take if it lands during the blob write
  itself (the bytes must reach disk); RC-8 step 4 is to be re-read on the next pre-release.
- **The ledger is NOT durable against a kill for seconds (found 2027-01-01, 1.12.6-alpha.3, Mi 9T: force-stop at 0.3 s, 0.9 s and 3 s after the tap
  lost the take, 12 s kept it; the control delivered once, no duplicate ever).** The salon unsent ledger is `localStorage`, whose writes reach disk
  asynchronously (seconds; the repo's own rule for `killBrowser`), so the entry written at the tap died with the process while the blob, in
  IndexedDB, survived - and nothing named it. **Fix:** `OutboxBlobStore.put` takes a `metaFor` callback: the ledger entry is
  written as a `meta` field of the blob's own record, by a transaction of `durability: 'strict'` (no schema version moves, so a rollback still
  opens the database). `restoreSalonTakesFromBlobStore` (`salonTakeRestore.ts`, once per account and page life) puts back every entry the blob
  store names and the ledger does not. It runs BEFORE the resume reads the ledger and BEFORE the orphan blob sweep, which runs on any route and
  would otherwise delete a take older than its grace that only `/chat` would have restored; a restore that could not be established sweeps
  nothing. A prepared `:p` file wins over its raw take, also over a ledger entry still naming a raw file that is gone. Not restored: a take whose
  file is still being kept, or one this page life already forgot (sent, cancelled). Forgetting an entry drops both files. A take GIVEN UP (cancel,
  discard, sign-out during its write) has no row on the server, so nothing there would stop a resend: its record is first marked `cancelled` in
  one strict transaction, and a restore deletes a marked record (and any ledger entry a kill kept) instead of resuming it. A failed or
  interrupted delete is then harmless. A take that was SENT and restored anyway is answered by the server with the row it holds for that
  client id; that holds for sent takes only. **Two tabs:** one tab may restore a take a sibling is still recording, and both send it under the same client id; the
  server deduplicates it, so no code arbitrates. **Known limits:** `listMeta` reads every stored
  record, bytes included, one at a time (once per account and page life), since an index would need a schema version. Under a full quota the
  restore cannot write the ledger entry, so it answers "not established" and the orphan sweep is skipped until space returns; the
  `cancelled` mark rewrites the record and may be refused the same way (logged as an error). A kill before the mark commits leaves the
  take as it was before the cancel. Boot line to read on a device: `[SALON-UNSENT] take <id> was missing from the ledger (lost to a
  kill) - restored from the blob store`. The key sits in the IndexedDB record as it already sat in the ledger in the clear (see the blob store
  header). Tests: `salonAttachmentSend.coldStart.test.ts` (real blob store and ledger, the kill simulated by wiping `localStorage`). The
  DM/group path is not affected (its row is in the SQL/IndexedDB outbox).
- **The file is a `chat-reel`** (swept by age, counted in the member's chat-reel budget, always
  through a resumable session) and **the message declares it**: `reelMediaId` in clear beside the
  ciphertext, on every post of the send (the first and each retry), which is what lets a moderator's
  delete purge it (`chat-reel-purge`, 15.4, built in RC-14). The id travels `deliverSalonAttachment` ->
  `SalonSend.reelMediaId` -> `sendEncryptedChannelMessage` -> `SalonPost.reelMediaId`.
- **Who may fetch the file - verified, accepted** (the WP-RC-0 question of 2.3): `GET /api/media/:id` asks a
  valid access token and nothing else (media-service knows no membership; it is never told who asks).
  A non-member who learned the id gets opaque bytes: the key is inside the sealed salon message. Same
  guarantee as every salon attachment. A membership check would put a social-service call in front of
  every range request of a video. Pinned by `media.controller.download-access.spec.ts`; reversible
  there.
- **Which salons the sheet lists** (`sendableSalonIds`): those whose community the member sees, where the
  server says the viewer may write (`canWrite`, the write policy applied to their roles: it covers a
  read-only salon) and read (`hasAccess`); an absent verdict reads as allowed, as the composer reads it.
  **"Not muted in the community" is NOT a condition**: the account mute sanctions posts and comments and
  `ChannelService.sendMessage` does not read it, and there is no community-level mute in the code (only a
  per-salon notification level). The wiki line of 15.8 named a rule that does not exist.
- **The salon's own camera** (`ChatArea` passes `reelMessages` to the composer, whose composer only
  exists where the member may write) films and sends in one tap to that salon, as in a DM.
- **Tests**: `salonAttachmentSend.reel.test.ts` (prepare, keep the prepared file, declare, refusals),
  `salonReelPrepare.test.ts` (one encode, cancels), `useMessaging.reelTakeTo.svelte.test.ts` (the split,
  the salon camera), `channelCrypto.test.ts` (the declaration on the wire), `reelSendTargets.test.ts`
  and `ReelSendSheet.svelte.test.ts` (the listing), `media.controller.download-access.spec.ts`.
- **Left**: the salon readings, below; ONE file
  shared between the salons, the DMs and the feed of one press (15.1, 15.5): a salon uploads and encodes its
  own, so a press to a DM and a salon is two encodes and two files. The saving would be real (one upload of
  a minute of video) but needs a salon send to adopt the outbox take's upload, which a salon, with no outbox
  row, cannot yet do.

**Decision of 2026-12-31, taken by the lead during the owner's absence (reversible):** the file stays the salon's own. ONE
file shared between a salon, a DM and the feed is not built: a salon's file is purged alone by its moderator (15.4), and charter
principle 1 (the messages are the member's own) and 7 (simplicity) both weigh against a shared blob whose delete reaches other
conversations. The cost is one more upload of a minute of video per target.

**The readings (Mi 9T on a pre-release, and dev web), a salon target and a salon moderator's purge read
as a tombstone in a DM:** on a build carrying this, with a rig community of two members and a salon each
may write in, (1) film from the salon's own camera: the bubble draws at once as a reel tile with its ring,
the other account's tile plays; (2) from the CanaReels tab tick the salon AND a DM AND a group: three
bubbles, each plays, ONE encode in the log (`[reel-salon] encoding a take ... (once for every salon)`); (3) a
read-only salon and a salon of another community are absent from the sheet; (4) kill the app during
the preparation, relaunch: the salon bubble comes back and goes; (5) a salon moderator deletes the
salon bubble: the other member's tile of THAT salon reads "CanaReel supprimé" on tap (`410`), and the
copy of the same take sent in the same press to a DM still plays - the salon's file is its own, so the
"purged everywhere" of 15.4 does not reach a DM here; read both and write the result in this section.
