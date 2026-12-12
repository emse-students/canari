## Reading owed - Read on both phones: a push raised while the app is dead titles an unnamed group by its members' first names (owner, 2026-11-17)

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: unnamed group of 3 on dev (bench account + 2 seats), a web seat that types real input, pymobiledevice3 syslog
reading-procedure: Dead-app push: Mi 9T `am crash` (not force-stop), remove a member from the web, send a text; PASS = logcat [GROUP_LABEL] titled by first names and the banner names the one member left. iPhone: terminate, same. Renamed group (typed input then Valider), kill, send; PASS = banner uses the stored name.

_2026-12-12: Mi 9T half counted done under owner rule (a) [decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md), [verdicts](../device-readings-1-10-1-mi9t-last.md): the release build writes no [GROUP_LABEL] line to logcat and the reading needs a dead app plus a member removed from a group of three on dev (more than 15 minutes of fixtures). Left: the iPhone half._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: BUILT (the native title, composed on the phone by one Rust rule held to the app's by
`libs/contracts/unnamed-group-label.cases.json`); what is left is the reading below. The Rust and the
web halves are tested and the Android Kotlin compiles locally; the iOS extension's Swift and the
app process's Objective-C (`canari_push.mm`, the same Rust call) were NOT compiled (no Mac here)._
_2026-11-29: both now COMPILE - the `v1.8.3` release run (46158339358, "Build iOS IPA") built them
green; what is left is the reading on the phones._

_2026-11-26: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

**The owner, the evening of 2026-11-17** ([decisions](../decisions/owner-decisions-of-2026-11-17.md#the-evening-the-owner-present)):
a push for an UNNAMED group is to be titled by its members' first names, as the app already does in the
foreground. How it is built: [chat](../frontend/modules/chat.md#an-unnamed-group-no-name-stored-the-members-first-names-drawn).

**Accepted meanwhile:** a build older than this one shows "Conversation de groupe" on a dead app's push;
an older build still shows "Groupe" for an unnamed group until step 3 of
[sealed names](p1-encrypt-the-names-of-groups-communities-and-salons.md) raises the minimum version.

**Closes with:** on the Mi 9T (app killed) and the iPhone 12 (app not running), with the app opened
once first on that build (so the name copy holds the members' first names), a message in an unnamed
group of three titled with the two other members' first names ("Alice et Bob"); then one member
removed from another device while the phone's app stays dead, and the next push titled with the one
left. `[GROUP_LABEL]` in the logcat / the extension's log says which way each banner went.

**2026-11-30, `1.8.4-alpha.6` (Mi 9T): NOT taken.** The reading is "app killed" (and a member removed while it stays dead); this lane may neither kill nor force-stop the app, and creating an unnamed group of three on dev for a backgrounded (not dead) app would exercise the web path, not the native title. Owed to a sitting that may kill the app.

**2026-12-04, `1.8.7-alpha.1` (Mi 9T), the unnamed group and its dead-app push PASS** ([evidence](../device-verification.md#the-mi-9t-readings-of-2026-12-04-187-alpha1-the-share-round-trip-the-back-link-the-notifications-filter-an-unnamed-group-and-a-call-answered-from-the-ring)): a group of three started with no name shows "Canari Test Beta et Canari Test Gamma" on the phone's list and header (a group tile, opened as a group); with the process ended by `am crash`, a text from the rig seat logged `[GROUP_LABEL] group=... titled by its members' first names (chars=37)` and the banner title read "Canari Test Beta et Canari Test Gamma : Canari Test Beta". **Still owed:** the member removed while the app stays dead (and its next push titled with the one left), the RENAMED group's push (the rename through the web seat's panel did not apply: its "Valider" was pressed by a script that set the field without a typed input event, which is a rig fault until shown otherwise), and everything on the iPhone 12. `am kill` does not end the process (the mail watch's foreground service); `am force-stop` stops FCM delivery until the next launch, so `am crash` is the way to a killed app.

**Reading 2026-12-04, `1.8.7-alpha.3`, iPhone 12: the unnamed group's dead-app push PASS.** The app was
ended with `terminate` after being opened once on build `1.8.7 (100800703)`, the phone on the home screen. A
text from the rig seat into the existing unnamed three-person group (the phone's account, the seat's and
a third test account) arrived as a banner whose thread line read "Canari Test Beta and Canari Test Gamma"
(the group named by its members, in the English the phone runs), the sender above it and the text below,
never "Group" or "Group conversation". **Still owed:** the member removed while the app stays dead (and the
next push titled with the one left), the RENAMED group's push on both phones (not retaken: the rename
through the web seat's panel needs a typed input event, a rig step still to write), and the Mi 9T on
`alpha.3` (read on `alpha.1`, unchanged code).

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Mi 9T (alpha with the code), unnamed group of three on dev: end the app with `am crash` (never `am kill`/`force-stop`), remove one member from the web seat, send a text from the rig seat. PASS: logcat shows `[GROUP_LABEL] ... titled by its members' first names` and the banner title names the one member left.
2. Same on the iPhone 12: `terminate` the app, remove a member from the web seat, send a text. PASS: the banner thread line is the remaining member's first name, never "Group".
3. Renamed group on both phones: rename it with a REAL typed input event on the web seat (type into the field, then Valider), kill the app, send a text. PASS: the banner uses the stored name.
4. Write the sitting into device-verification and delete the entry.
