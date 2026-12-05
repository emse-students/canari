## Reading owed - the iPhone is woken every ten minutes to check the school mailbox (iOS path A, lot 4c)

target: 1.9.0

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
