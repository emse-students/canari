## Reading owed - chat photos leave at 1600 px, the HD switch keeps the large format, and a picture is always re-encoded

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: a large JPEG, a real HEIC, a way to put a big file in the iPhone camera roll
reading-procedure: Mi 9T HD ON with a big JPEG pushed by adb and picked; PASS = about 2560 px ("photo sync ... hd=true"), switch off about 1600 px, and a REAL HEIC is refused with its notice. iPhone: a library photo larger than 1600 px; PASS = about 1600 off, about 2560 on, WebP leaves as PNG or JPEG. If the bench cannot put a big file in the camera roll, record it.

_2026-12-12: Mi 9T half counted done under owner rule (a) [decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md), [verdicts](../device-readings-1-10-1-mi9t-last.md): the "photo sync ... hd=true" line is a console line the release build does not write to logcat and the real HEIC is not on the bench. Left: the iPhone half._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built in #4226 ([chat](../frontend/modules/chat.md#chat-photos-are-sent-at-1600-px-with-an-hd-switch-2026-11-29);
owner decision of 2026-11-29). On the first `1.8.4` alpha: (1) iPhone: a camera photo sent with the
switch off arrives at about 1600 px, with it on at about 2560 px; a WebP picked on the iPhone (WebKit
cannot encode WebP) leaves as PNG or JPEG by the documented rule; (2) Android: a HEIC the WebView cannot
decode is refused with its notice, never sent as it is; (3) a real animated GIF arrives animated; (4)
the HD switch is offered for photos only, never for a GIF. Passes on both phones.

**2026-11-30, `1.8.4-alpha.6` (Mi 9T, in-app camera only, no gallery): item 4 PASS for a photo, items 1-3 NOT read.** Two camera photos sent in a dev DM. The HD switch is offered on a camera photo (`HD` switch, "Envoyer en grand format"). Off: `compressImage jpeg 86843 B at 718x1278: image/webp=19602 -> image/webp=19602`; on: `photo sync ... hd=true: 1 re-encoded` and `image/webp=43610` (the same capture, 20046 B off). Every picture was re-encoded to WebP (the rule "always re-encoded" holds), and both left in one block. The in-app camera captures 718x1278, below the 1600 px ceiling, so neither the 1600 downscale nor the 2560 HD ceiling could be exercised on the Mi 9T this way; it needs a larger source (the camera app or a picker, both off limits for this lane). The HEIC refusal (item 2), the real animated GIF (item 3) and the GIF-has-no-HD-switch half of item 4 need a picked file. Entry stays.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Mi 9T, dev DM: `adb push` a JPEG larger than 2560 px, a HEIC, a real animated GIF and a WebP to the phone and pick each in the app's picker. PASS: the JPEG leaves at about 1600 px with the HD switch off and about 2560 px with it on (read the `compressImage` / `photo sync ... hd=true` log lines); the HEIC the WebView cannot decode is refused with its notice, never sent as it is; the GIF arrives animated; the HD switch is not offered for the GIF.
2. iPhone 12: a photo sent with the switch off arrives at about 1600 px, with it on about 2560 px; a WebP leaves as PNG or JPEG by the documented rule. Part to confirm: a full-resolution photo needs a camera-roll file larger than 1600 px put on the phone; if the bench tools cannot place one, the lead decides what stands for it.
