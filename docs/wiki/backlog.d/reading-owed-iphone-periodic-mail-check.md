## Reading owed - the iPhone is woken every ten minutes to check the school mailbox (iOS path A, lot 4c)

target: 1.10.1
reading-bucket: F
reading-when: now
reading-fixtures: owner's school mailbox, iPhone 12 on dev
reading-procedure: MAIL-N 3.4b: "Notifications de nouveaux mails" on, app suspended, send a school mail; PASS = one notice, ~2 h of syslog shows mail_check wakes about every 10 min, the subscription survives a cold launch by a push, subscribed=0 after the switch is off, no throttling pattern in "[MAIL-WATCH] check failed". Bench accounts have no mailbox (blocked).

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built by #4265 (owner, 2026-11-29, [decisions](../decisions/owner-decisions-of-2026-11-29.md) items 8 and 9):
chat-delivery sends each iPhone whose member turned "Notifications de nouveaux mails" on a silent push
carrying only `type: mail_check` every ten minutes, and the woken app runs the one mail check the
background refresh runs ([lot 4c](../mail-client-transport.md#as-built---lot-4c-the-iphones-periodic-mail-check-ios-path-a)).
Unit- and integration-tested, compiled by `compile-ios-app`; never run on an iPhone.

The reading that closes it is [MAIL-N 3.4b](../device-verification.md) on the bench iPhone 12 against
dev: one notice for a mail sent while the app is suspended, the share of rounds that wake the phone over
about two hours, the subscription surviving a cold launch by a push, and `subscribed=0` once the switch
is off. Also read: whether the page answers within the background task's budget on a COLD launch by a
push (the unverified part). A force-quit app gets no silent push - that is path B's
([entry](ios-new-mail-notifications-through-the-notification-filter.md)), not a failure of this one.

**Also read, in the first days after the release** (the lead, 2026-12-05): whether the school's mail
server refuses the checks. A woken iPhone dials it ITSELF (no Canari relay), from the campus NAT in
most cases, with a password sign-in on every cold wake, and its limits per address and per account are
unknown ([open question](../open-questions.md#what-does-the-schools-mail-server-accept-from-one-address-and-one-account-parked-2026-12-05)).
Read the bench iPhone's syslog and the device logs for `[MAIL-WATCH] check failed` and refused
sign-ins (`background refresh: the mailbox did not open`) against the number of wakes; a rate that
grows with the subscribers is the server throttling, and the answer is fewer wakes, never a retry.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. iPhone 12 on dev with "Notifications de nouveaux mails" on and the app suspended (home screen): send a school mail to the test mailbox. PASS: one notice for it.
2. Read `pymobiledevice3 syslog live` for about two hours. PASS: wakes by `mail_check` push at roughly ten-minute rounds, report the share of rounds that woke the phone.
3. Cold launch by a push: PASS the subscription survives and the page answers within the background task's budget (no timeout line). Switch the setting off: PASS `subscribed=0` server-side.
4. Count `[MAIL-WATCH] check failed` and `the mailbox did not open` lines against the wakes. PASS: no throttling pattern; a rate growing with wakes means the school server throttles (answer: fewer wakes).
