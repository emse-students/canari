## Reading owed - a call answered on the native ring joins without the app lock, the messages stay behind the keypad

target: 1.10.1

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
