## P3 - Reading owed - A post's audio, the grid viewer's Download and the post page's full text, on both phones

target: 1.10.1
reading-bucket: I
reading-also: E
reading-when: now
reading-fixtures: a dev post with an audio file and a post with 5 pictures
reading-procedure: Emulator grid half PASSED 2026-12-12 ([emulator page](../device-readings-1-10-1-emulator.md)). Left: audio on the emulator or Mi 9T and on the iPhone (voice-note strip with speed control and no native controls; plays, pauses, speed changes, another media pauses it; needs a dev post with an audio file). The Mi 9T save dialog can kill the app: reopen and continue.

_2026-12-12: owner rule (b) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): the iPhone grid half is dropped (a web screen); the audio on the iPhone stays (media playback is a WKWebView engine behaviour)._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

Built in `1.8.3` ([decisions](../decisions/owner-decisions-of-2026-11-26.md), item 4): a post's audio file plays in the voice-note player (`VoiceMessagePlayer`) instead of the engine's native controls, the viewer opened from a grid of media offers Download, and a post's own page shows its whole text. Read on the Mi 9T and the iPhone 12, on a pre-release:

1. **Audio:** open a post with an attached audio file (in the feed and on its page). It draws the conversations' strip with the speed control, no native controls; it plays, pauses and changes speed; its level matches a voice note's (a quiet file is brought up, a loud one is not louder than a note); starting another media pauses it.
2. **Download in a grid's viewer:** on a post of four or more pictures or videos, open the viewer from a cell and from the "+N" cell: the Download button appears once the media has loaded, saves THAT media, and after a swipe to the next one it saves the new one (never the previous file).
3. **Full text:** open a long post (more than eight lines) from the feed: its page shows the whole text with no "Voir plus", while the feed card keeps the fold.

**Read on the iPhone 12, `1.8.4-alpha.6` (2026-11-30): item 3 PASSES; items 1 and 2 not read.** A personal post of twelve sentences (945 characters) published on dev: the feed card and the search result fold it at eight lines with "See more", and the post's own page (reached from its comment notification) shows all twelve sentences with no "See more". **Not read:** the audio strip (item 1) and the grid viewer's Download from a cell and from the "+N" cell (item 2): no post with an audio file or four or more media was at hand and none was made.

**2026-11-30, `1.8.4-alpha.6` (Mi 9T, [sitting](../device-verification.md#the-mi-9t-readings-of-2026-11-30-afternoon-184-alpha6-build-100800406-photos-replies-jumps-links-the-sync-notice)): item 3 PASS, item 2 PARTIAL, item 1 NOT read.** Item 3: a long text post (12 sentences, folded in the feed card with "Voir plus") opened by its link shows the whole text on its page, no "Voir plus". Item 2: on a five-picture post, the viewer opened from the first cell shows the Download button; a tap logged `[download] saving "rdg1.jpg" (tauri=true)` and raised the system save dialog proposing `rdg1.jpg` (the right media). The swipe-to-next case (the new file's name, never the previous one) and the "+1" cell were NOT read: the dialog stayed on screen, and the system then killed the app (see the sitting). No post with an audio attachment was looked for beyond the feed cards seen (item 1). Entry stays.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On dev, build the missing posts with a test account: one with an audio file and one with five pictures.
2. Audio on the Mi 9T then iPhone 12: PASS it draws the voice-note strip with speed control and no native controls, plays, pauses, changes speed; starting another media pauses it.
3. Grid viewer Download on both phones: PASS from a cell and from the "+N" cell the Download button saves THAT media, and after a swipe it saves the new one, never the previous file (the save dialog proposes the new name).
4. Full text on the Mi 9T already PASS; delete the entry once 2 and 3 read PASS.
