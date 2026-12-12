## Reading owed - a call answered on the native ring joins without the app lock, the messages stay behind the keypad

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: Mi 9T and iPhone 12 with dev accounts, a web call seat with fake media, dev call_answer_unlock_mode set on
reading-procedure: App killed past its 12 h window, a web seat calls; run the items on both phones: Answer joins with the keypad held; Back, the call bar tap, a notification tap and hang-up leave the keypad; the PIN takes it down and a wrong PIN keeps it; with the switch off the answer waits for the lock; no picker, queued-post row or enrolment offer while held. The lead flips the switch after PASS.

_2026-12-12: Mi 9T half counted done under owner rule (a) [decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md), [verdicts](../device-readings-1-10-1-mi9t-last.md): it needs the app killed past its 12 h window, a fingerprint (none is enrolled on this phone) and the dev switch flipped for the sitting. Left: the iPhone half._

_2026-12-12: owner rule (a) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): the locked CallKit screen answer, the phone-locked case and a fingerprint enrolment that needs a hand are dropped (no driver reaches a locked system screen)._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

**Built** (owner decision of 2026-12-05, option B; [calls](../frontend/modules/calls.md#how-b-is-built-2026-12-05)):
an answer on Canari's native ring opens a call-only session with the keypad held over everything,
behind `platform_config.call_answer_unlock_mode` (`off` by default); and the answer reaches the server
at the tap (`POST /api/mls/push/call-answered`), so a slow unlock no longer loses an answer given in
time (the iPhone 12 case of 2026-11-15: answered at 13 s, the app opened 42 s later, the caller had
filed the call missed).

**The reading that closes it**, on the Mi 9T AND the iPhone 12, on dev with the switch `on`, a
fingerprint configured and the app killed past its 12 h window:

1. A call rings; Answer (phone unlocked): the call joins and is heard both ways, the keypad stays up,
   the call is the bar above it; the feed and the conversations never paint.
2. Back, a tap on the call bar, a notification tap of another conversation, and the call's hang-up
   each leave the keypad in place.
3. The PIN (or the fingerprint) takes the keypad down; a wrong PIN keeps it.
4. iPhone: Answer on the LOCKED CallKit screen, open the app about 40 s later: the call still joins
   (the caller's log reads `the ring holds N ms more`), and a tap never followed by a join is missed
   90 s after the tap.
5. With the switch `off`, the same Answer waits for the lock, as before.
6. The phone LOCKED: an Answer that launches the app in the background (iPhone PushKit, CallKit on
   the lock screen before "Ouvrir") opens nothing - the log reads `phone-locked` - and the keypad is
   asked once the app is opened.
7. While held: a share from another app waits (no picker), no queued-post row and no fingerprint
   enrolment offer is shown, and the keypad has no way out but the PIN, the fingerprint or the
   sign-out.
