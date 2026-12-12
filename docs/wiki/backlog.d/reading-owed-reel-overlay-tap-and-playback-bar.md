## P3 - Reading owed - The CanaReel overlay tap and the fixed playback bar, on both phones

target: 1.10.1
reading-bucket: I
reading-also: E
reading-when: now
reading-fixtures: dev reel + video post, a DM holding a reel, throttle profile
reading-procedure: Emulator half PARTIAL 2026-12-12 on a one-video post in the viewer ([emulator page](../device-readings-1-10-1-emulator.md)): long press pauses while held and resumes on release, double tap likes, a horizontal swipe and a rail tap leave the overlay shown. Left: the same on a CanaReel and a DM reel, the next reel showing the overlay again, the throttled cold open of a reel (the line never moves backwards, the grey part grows ahead of the played part), and the iPhone. VoiceOver is not drivable: owner's-hand, considered passed.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-11: the VoiceOver part needs the owner's hand: owner's-hand reading, considered passed per the 2026-12-07 decision._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-19, sitting [S9](../device-verification.md#the-phone-readings-of-2026-11-19-s9-171-alpha3) on `1.7.1-alpha.3`: **row 1 PASSED in part on both phones; rows 2-4 are owed.** A tap hides close button, tabs, rail and author with the line kept, and a tap brings them back (Mi 9T and iPhone 12, four alternating taps on the iPhone read through the accessibility tree); on the Mi a rail tap (mute) left the overlay up, the next reel showed it again, and a long press held the frame for 1.5 s and resumed on release. Not read: the double tap and the swipe (a double tap writes a like), the iPhone long press, TalkBack/VoiceOver, the slow link, a reel opened from a conversation._

Built: a single tap hides or shows the viewer's overlay (no pause on a tap), and the playback line is fixed
to the video's real total with the loaded ranges in grey ([reels](../frontend/modules/reels.md#a-tap-hides-the-overlay-and-the-playback-bar-is-fixed-to-the-real-total-owner-2026-11-18)).
Read on the Mi 9T and the iPhone 12, a CanaReel and a post of one video, in the viewer:

1. Tap the picture: caption, author, rail, tabs and close button hide, the line stays; tap again: they
   return. A long press pauses while held and resumes on release; a swipe and a double tap (like) toggle
   nothing; a tap on a rail button or the close button never hides the overlay. The next reel shows it again.
2. VoiceOver / TalkBack with the overlay hidden: the hidden controls are not read, "Afficher les commandes"
   is, and activating it brings them back.
3. **Slow link** (the bench's throttled profile): open a reel cold. The line must never move backwards while
   segments arrive; its grey part grows ahead of the played part. Repeat on a post of one video that is
   NOT a CanaReel and on a carousel video: the line may show no progress for the first seconds (length
   unknown until read from the tail) and must then appear at the right place with no jump back.
4. A reel received in a conversation (opened from its tile): the line is fixed from the first frame.

_2026-11-19, sitting [S10](../device-verification.md#the-phone-readings-of-2026-11-19-s10-171-alpha3) on `1.7.1-alpha.3`: **row 1 is now read in full on both phones; row 2 in part; rows 3-4 are owed.** Row 1: a double tap on the Mi liked the reel with no change to the overlay, and a swipe and a rail tap changed nothing either. On the iPhone a 3 s long press left the overlay up and froze the bar (MJPEG frames), and the bar moved again on release. Row 2: with the overlay hidden, the WebView's accessibility tree (Mi, over CDP) and WDA's tree (iPhone) list "Afficher les commandes" and none of the hidden controls. Activating it on the Mi brings them back. TalkBack and VoiceOver were not switched on, so the spoken half is owed. Row 3 was not taken (no throttled link in the sitting). Row 4 is blocked: the card opens `/posts/<id>` instead of the viewer ([fixed](../frontend/sharing.md)), `1.8.0`), so this row closes with that fix. Seen once on the iPhone and not reproduced: the reels tab opened with its overlay already hidden._

**Read on the iPhone 12, `1.8.4-alpha.6` (2026-11-30), on dev: item 1 PASSES for the tap, items 2 to 4 not read.** In the CanaReels viewer, on a photo reel and on a 3 s video reel: one tap hid the caption, author, rail, tabs and close button and a second tap brought them back; on the video the playback line stayed drawn while hidden and showed its yellow played part ahead of the grey rest; a tap on the rail's like button left the overlay shown. The long press, the double tap and the swipe were not read for "toggles nothing". **Item 2 (VoiceOver):** with the overlay hidden WebDriverAgent's tree lists no "Show the controls" element (only the video player and its position slider, "0:01 of 0:03"), so it could not confirm that the label is announced; owed with VoiceOver itself. **Items 3 and 4** (the slow link, a reel from a conversation tile) not read, and the Mi 9T.

**2026-11-30, `1.8.4-alpha.6` (Mi 9T): NOT taken beyond the viewer opening.** The CanaReels viewer opened on dev (a five-picture test post, "Pour toi" and "Recents" tabs, close button, like, comment and send on the rail) in the dark theme; rows 2 to 4 need TalkBack, a throttled link and a reel received in a conversation, none of which were arranged.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Mi 9T and iPhone 12, CanaReel and one-video post: PASS long press pauses and resumes, double tap likes and swipe toggle nothing, a rail or close tap never hides the overlay, next reel shows it again.
2. Slow link: apply the bench throttled profile, open a reel cold. PASS the line never moves backwards, the grey part grows ahead of the played part; repeat on a non-reel one-video post and a carousel video: no jump back.
3. Open a reel received in a conversation: PASS the line is fixed from the first frame.
4. Screen readers: the Mi 9T's TalkBack can be switched on with adb and read; VoiceOver cannot be driven from the bench, so say so in one line and let the lead decide.
