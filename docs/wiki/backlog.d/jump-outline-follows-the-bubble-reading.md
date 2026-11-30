## P3 - read the jump outline on the web and both phones: it follows the bubble

target: 1.8.4

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

The accent outline of a message reached by a jump (replied-to chip, pinned banner, poll shortcut, search hit) is drawn on the bubble element, with its own radius
([chat](../frontend/modules/chat.md#the-jump-outline-follows-the-bubble-2026-11-26)). The reading that
closes this entry, on web desktop, the Mi 9T and the iPhone 12, light and dark: jump to a text bubble
(single, first, middle and last of a group, own and peer), a captioned photo, a photo alone, a poll and
a reply (the quoted chip is NOT outlined, only the bubble). PASS when the outline hugs the rounded
corners everywhere and never draws a rectangle around the "vous a repondu" header. Delete this file on PASS.

First reading, 2026-11-27, web, dev 1.8.3-alpha.1, both themes: every case PASSED except a captioned photo that had arrived live, which showed NO outline - its arrival animation (`bubbleInAfterGlide`) replaced the outline's on the same element. Fixed by composing the two in one `animation` list (`app.css`, `.motion-bubble-in.chat-message-jump-highlight`). The reading stays owed on the next alpha, that case first.

**Second reading, web desktop, dev `1.8.4-alpha.6` (2026-11-30): the web row PASSES, including the case that failed.** A captioned photo that ARRIVED LIVE (sent from a second account while the thread was open), then a reply to it and a tap on the quoted chip: the bubble's computed `animation-name` was `bubbleIn, messageJumpHighlight` (composed), the ring grew to 5.8 px at 0.5 s on the bubble's own 18 px corners, and the row and the "vous avez repondu" header carried no outline (screenshot read, light theme; the dark theme was not set, the earlier reading having read both). **Left:** the Mi 9T and the iPhone 12.

**Web, dark theme (switched in the app's own preferences), dev `1.8.4-alpha.6` (2026-11-30): PASS.** The captioned photo and an own text bubble (grouped corners, `18px 4px 18px 18px`) reached from a reply chip: the ring is drawn on the bubble's own corners (computed `animation-name` `messageJumpHighlight`, 5.8 px at 0.5 s) and the row carries none; the screenshots show no rectangle around the "vous avez repondu" header. Web desktop is now read in both themes; **left:** the Mi 9T and the iPhone 12.
