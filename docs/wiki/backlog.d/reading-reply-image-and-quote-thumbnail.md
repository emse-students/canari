## P3 - Reading owed - a photo sent as a reply has no frame, and its quote shows a thumbnail

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: DM with a test account, a peer web seat, a video and a reel
reading-procedure: (1) Mi 9T: camera photo sent as a reply to a photo, `adb shell am crash`, relaunch; PASS = header and thumbnail remain, light and dark, and the peer's seat carries the quote. (3) A video quote draws its blurred placeholder or label, never a first frame; reel, file, voice-note quotes stay text.

_2026-12-12: owner rule (b) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): item 2 (iPhone dark, no yellow edge) is dropped (a style rule shared by both phones)._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

Built 2026-11-27 on the owner's two minifixes ([chat](../frontend/modules/chat.md#a-quoted-photo-is-drawn-not-named-2026-11-27)). Owed on a phone, both themes, a DM:

- reply with a photo to a photo: no yellow edge around the reply, the quote attached above it;
- the quote draws the photo small and semi-transparent when the original is on screen, its blurred placeholder when only that is held, and "Photo" when the original is not in the loaded thread;
- a video quote draws its blurred placeholder when it has one, else the label (never a first frame: that would pin the video blob);
- the media-only reply keeps `rounded-bubble` on all four corners under the stacked quote: check the seam reads as attached;
- a reply to a CanaReel, a file or a voice note keeps its text quote.

**2026-11-27, `1.8.3-alpha.1`, iPhone 12:** the light pass passed, and the dark pass found the quote GONE after a cold start (header and thumbnail): a file sent as a reply was sent and stored without its quote once its upload ended in the page's life ([chat](../frontend/modules/chat.md#a-reply-keeps-its-quote-after-a-restart-2026-11-27)). Owed again on the next alpha, with a NEW reply photo: send it, kill and relaunch the app, and the header and thumbnail must still be there (both themes), and the peer's copy must carry the quote too.

Delete this entry once read.

**2026-11-28, `1.8.3-alpha.2` web and `1.8.3-alpha.3` Mi 9T, light ([readings](../device-verification.md#the-readings-of-2026-11-28-183-alpha2-on-the-web-183-alpha3-on-both-phones-replies-the-grant-the-replay-the-voice-note-the-preferences)):** a photo reply has no frame and its quote shows the thumbnail, and an emoji, a link and a GIF sent as a reply carry no outline. Still owed: the dark pass, and the cold start (kill and relaunch with a NEW reply photo, the quote must remain) on a phone.

**2026-11-30, `1.8.4-alpha.6`, iPhone 12, light, a DM (the bench account replying to the peer's captioned photo, with a photo from the in-app camera): the light pass and the cold start PASS.** The reply photo has no yellow edge, the quote (header "You replied to ..." and the thumbnail with the caption) is attached above it with a seam that reads as one shape, and after the app was TERMINATED and relaunched the header and the thumbnail were still there on that same reply. **Still owed:** the dark pass, the peer's copy carrying the quote, the video quote, the CanaReel/file/voice-note text quotes, and the Mi 9T.

**2026-11-30, `1.8.4-alpha.6` (Mi 9T, [sitting](../device-verification.md#the-mi-9t-readings-of-2026-11-30-afternoon-184-alpha6-build-100800406-photos-replies-jumps-links-the-sync-notice)): light AND dark PASS, the cold start is still not read.** A camera photo sent as a reply to a photo (and a text reply to a captioned photo, and one to a text): no yellow edge around the media-only reply, the quote attached above it with "Vous avez repondu a votre message", its thumbnail drawn small and semi-transparent on the quote bubble, light and dark; a quote of a captioned photo shows the thumbnail beside the caption, light and dark. **The cold start (kill and relaunch with the NEW reply photo, then look at the header and thumbnail) is not taken: the lane may not kill the app, and the system killed it by itself at 16:05 (see the sitting), leaving it on a system picker.** Owed: the cold start on a phone (the reply photo of this sitting is in the Mi 9T's DM with the Zeta test account), and the iPhone's dark pass.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Mi 9T, a DM with a test account: send a camera photo as a reply to a photo, then kill the app (`adb shell am crash fr.emse.canari` if `force-stop` is refused by the lane's rules, else swipe from Recents) and relaunch. PASS: the quote header and thumbnail are still there, light and dark, and the peer's copy (web seat) carries the quote too.
2. iPhone 12 (WDA), dark theme: a photo reply has no yellow edge and its quote is attached above it. PASS: the seam reads as one shape.
3. Reply to a video: the quote draws its blurred placeholder or the label, never a first frame. Reply to a CanaReel, a file and a voice note: the quote stays a text quote. PASS when all hold.
