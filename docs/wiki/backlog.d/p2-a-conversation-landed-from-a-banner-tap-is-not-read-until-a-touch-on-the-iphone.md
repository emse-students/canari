## P2 - Reading owed - On the iPhone a conversation landed from a banner tap was not read until a touch (2026-11-26; fix built, reading owed)

target: 1.10.1
reading-bucket: E
reading-when: now
reading-fixtures: iPhone 12, one peer web seat, pymobiledevice3 syslog
reading-procedure: App killed, web seat sends 2 DMs, tap the 2nd banner from Notification Center, touch nothing; PASS within seconds = syslog "cancelConversationNotification ... removed=1", the other banner gone, the sender's seat shows the message read. Repeat from the home screen with a 3rd DM.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

Found on the iPhone 12, `1.8.2`, 2026-11-26 ([sitting](../device-verification.md#the-iphone-12-readings-of-2026-11-26-evening-182-build-100800209-five-iphone-entries-and-a-read-withheld-until-the-first-touch)):
in an app process with no touch yet, a DM opened by a banner tap (from a killed state, then from the
background, then a plain resume) was shown but never read: no `cancelConversationNotification` line,
its other banners stayed, and the sender's seat kept the "sent" receipt. The first touch anywhere in
the page released both. Cause: the receipt effect asked `document.hasFocus()`, which the iPhone's
WKWebView answers false until a touch. Fixed by `fix/ios-read-before-first-touch`: on native mobile
the shell's foreground alone says the app is in front (`windowReadVerdict`, `nativeMobile`), as the
arrival path already did (`arrivalContextNow`). Verified by unit tests only.

**The reading, on the iPhone 12, on the first alpha carrying it.** Kill the app, send two DMs from a
web seat (two banners), tap the second banner and touch nothing: within seconds the syslog reads
`cancelConversationNotification ... removed=1` (the untapped banner), Notification Center holds no
row of that DM, and the sender's seat reads the message as read. Then home, a third DM, tap its
banner, touch nothing: the same. Charter: principle 2 (the essential is never lost) - a read that
waits for a touch leaves banners and an unread count for what was seen.

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. iPhone 12 on the current TestFlight build, app killed, `pymobiledevice3 syslog live` running.
2. From a web seat send two DMs (two banners), tap the second banner from Notification Center and touch nothing else.
3. PASS within seconds: syslog `cancelConversationNotification ... removed=1`, the other banner row gone, the sender's seat shows the message read.
4. Home, a third DM, tap its banner, touch nothing: same.
