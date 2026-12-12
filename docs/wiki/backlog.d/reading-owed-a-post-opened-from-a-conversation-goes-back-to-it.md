## P2 - Reading owed - A post opened from a conversation goes back to that conversation

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: 2 dev accounts, one post
reading-procedure: (1) Mi 9T: cold-open a post link with `adb shell am start -a android.intent.action.VIEW -d <link>`; PASS = Back goes to where it came from, never a stale conversation. (2) A post from a notification tap, then Back; PASS = back to the notification list. (3) Share a post through the Android system sheet to a conversation; PASS = it lands in that conversation and Back returns to the post (if the sheet cannot be driven, owner's-hand, considered passed). (4) iPhone notification tap, same PASS as (1).

_2026-12-12: Mi 9T, [verdicts](../device-readings-1-10-1-mi9t-last.md): item 1 PASS (a post opened cold from the app's own link scheme, Back lands on the feed, never a stale conversation). Items 2 (a post notification tap needs a post notification the phone account does not hold) and 3 (the Android system sheet) are counted done under owner rule (a) [decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md). Left: item 4, the iPhone notification tap._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-11: step 3 (the system share sheet) is an owner's-hand reading, considered passed per the 2026-12-07 decision, if the bench cannot drive it._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Built ([section navigation](../frontend/section-navigation.md#a-back-names-and-reopens-the-place-it-returns-to-2026-12-03)). The link and Back land IN the conversation, read PASS on web and Mi 9T (`1.8.7-alpha.1`, `-alpha.2`) and on the iPhone 12 (`1.8.7-alpha.3`, share round trip and the link). The swipe-back does not exist on iOS (the arrow is the Back).

**Still owed (LEAD):** (1) a cold-opened post link on the iPhone (needs a production link or a notification tap; an https link of the dev host opens Safari) and on the Mi 9T (an intent from another app, or a notification tap that keeps its notification-list origin); (2) the same share round trip through Android's SYSTEM share sheet (the landing is the same `landShareOn` code as the in-app sheet that passed).

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Mi 9T: from an Android app (adb `am start -a android.intent.action.VIEW -d <post link>`) cold-open a post link; PASS the post opens and Back goes to the place it came from, never to a stale conversation.
2. Mi 9T: open the post from a notification tap and press Back; PASS it returns to the notification list.
3. Mi 9T share round trip: share a post to a conversation through Android's SYSTEM share sheet; PASS the landing is in that conversation (same `landShareOn` code), Back returns to the post.
4. iPhone 12: cold-open a production post link or a notification tap; PASS the same as step 1. (An https dev link opens Safari, so use a notification tap on dev.)
