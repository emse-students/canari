## P3 - Reading owed - Read the jump outline on the web and both phones: it follows the bubble

target: 1.10.1
reading-bucket: I
reading-when: now
reading-fixtures: DM on dev with a sender seat, a poll in it, both phones
reading-procedure: Emulator half PARTIAL 2026-12-12 (own-bubble run, light theme: only the bubble carries the highlight, never the row or the replied-to header, [emulator page](../device-readings-1-10-1-emulator.md)). Left, emulator or Mi 9T: a peer's text bubble (single/first/middle/last), a poll, a captioned photo that arrived live (an enrolled second seat is needed), the dark theme. PASS = the outline hugs the bubble's rounded corners and never boxes the replied-to header or the quote chip.

_2026-12-12: owner rule (b) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): the iPhone half is dropped (a CSS outline, the same on both phones); the emulator or Mi 9T keeps the rest._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

The accent outline of a message reached by a jump (replied-to chip, pinned banner, poll shortcut, search hit) is drawn on the bubble element, with its own radius
([chat](../frontend/modules/chat.md#the-jump-outline-follows-the-bubble-2026-11-26)). The reading that
closes this entry, on web desktop, the Mi 9T and the iPhone 12, light and dark: jump to a text bubble
(single, first, middle and last of a group, own and peer), a captioned photo, a photo alone, a poll and
a reply (the quoted chip is NOT outlined, only the bubble). PASS when the outline hugs the rounded
corners everywhere and never draws a rectangle around the "vous a repondu" header. Delete this file on PASS.

First reading, 2026-11-27, web, dev 1.8.3-alpha.1, both themes: every case PASSED except a captioned photo that had arrived live, which showed NO outline - its arrival animation (`bubbleInAfterGlide`) replaced the outline's on the same element. Fixed by composing the two in one `animation` list (`app.css`, `.motion-bubble-in.chat-message-jump-highlight`). The reading stays owed on the next alpha, that case first.

**Read on the iPhone 12, `1.8.4-alpha.6` (2026-11-30), light theme, a DM on dev: PASS for what was reached.** Tapping the quoted chip of a reply drew the outline on the target and hugging its corners: a captioned photo that was loaded from history (the whole rounded bubble, which the live-arrival case of 2026-11-27 had lost), and an own text bubble inside a run of own bubbles (a rounded shape on all four corners, nothing around the "vous a repondu" header, the quoted chip of the replying bubble not outlined). **Still owed:** the dark theme, a peer bubble (single, first, middle, last), a photo alone, a poll, a captioned photo that has just ARRIVED live (the fix of 2026-11-27), and the Mi 9T.

**Second reading, web desktop, dev `1.8.4-alpha.6` (2026-11-30): the web row PASSES, including the case that failed.** A captioned photo that ARRIVED LIVE (sent from a second account while the thread was open), then a reply to it and a tap on the quoted chip: the bubble's computed `animation-name` was `bubbleIn, messageJumpHighlight` (composed), the ring grew to 5.8 px at 0.5 s on the bubble's own 18 px corners, and the row and the "vous avez repondu" header carried no outline (screenshot read, light theme; the dark theme was not set, the earlier reading having read both). **Left:** the Mi 9T and the iPhone 12.

**2026-11-30, `1.8.4-alpha.6` (Mi 9T, [sitting](../device-verification.md#the-mi-9t-readings-of-2026-11-30-afternoon-184-alpha6-build-100800406-photos-replies-jumps-links-the-sync-notice)): PASS on the Mi 9T for three cases, light and dark; the rest is owed.** Reached by tapping the quote chip of a reply, in a dev DM: a photo alone (own), a captioned photo (received, NOT one that arrived live), and a text bubble (own, last of its group). Sampled mid-fade: the outline hugs the rounded corners of the bubble (the caption area included for the captioned photo, the tail corner for the text), and the quote chip and the "Vous avez repondu" header are NOT outlined. Light: all three; dark: the text bubble (and the reply layout around it). Not read here: a poll, a first or middle bubble of a group, a peer's text, a captioned photo that ARRIVED LIVE (the case the fix targets: it needs a sender seat while the phone is on the thread), the iPhone 12 and the web. Entry stays.

**Web, dark theme (switched in the app's own preferences), dev `1.8.4-alpha.6` (2026-11-30): PASS.** The captioned photo and an own text bubble (grouped corners, `18px 4px 18px 18px`) reached from a reply chip: the ring is drawn on the bubble's own corners (computed `animation-name` `messageJumpHighlight`, 5.8 px at 0.5 s) and the row carries none; the screenshots show no rectangle around the "vous avez repondu" header. Web desktop is now read in both themes; **left:** the Mi 9T and the iPhone 12.
