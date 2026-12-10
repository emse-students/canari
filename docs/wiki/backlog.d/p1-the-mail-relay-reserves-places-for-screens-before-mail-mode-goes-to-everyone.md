## Reading owed - the mail relay keeps places for screens: the watcher's tag read on dev before `mail_mode` goes to everyone (review of #4212, lead, 2026-11-29)

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

**Built** (the pull request that rewrote this entry): the new-mail watcher's connections declare
themselves on the upgrade (`/api/mail/relay?use=watch`), the relay counts them in its ledger beside
the places held, and refuses a watcher with its own code 4008 once watchers hold `MAX_MAIL_WATCHERS` (300) of the
400 - so 100 places are only ever a screen's. The gate this entry named is in
`apps/chat-gateway/src/mail_relay/tests.rs`: `once_the_watchers_fill_their_share_a_screen_is_admitted_and_a_watcher_closed_4008`
([the reserve](../mail-client-transport.md#the-screens-reserve-2026-12-01)). The replica question is
answered there too: one container per estate, two only while a deploy overlaps.

**The reading that lifts the gate on the general rollout of `mail_mode`** (production stays OFF until
it is taken): on dev, with `mail_mode` on, open the Mail tab in a browser with new-mail notices on;
chat-gateway's INFO end lines show one `<short>'s Screen ended` and one `<short>'s Watch ended` for
that account - the tag reached the server from a real browser through the edge and nginx. Then the
rate, over a week of dev use, of `the new-mail watchers hold their 300 places of 400` and `the relay
holds its 400 connections in all`, and of the client's `MAIL-RELAY ended` lines carrying
`cap: 'watch_share'` (expected: none on dev; a line says the numbers need headroom
before a larger population).

**2026-12-02, `1.8.5-alpha.5` on dev (web, [sitting](../device-verification.md#the-web-and-dev-readings-of-2026-12-02-185-alpha5-migrations-192-and-193-the-dashboard-dot-the-mail-relay-tag-the-minesweeper-lesson-at-a-130-percent-zoom)): the tag reaches the server through the real path, the Mail tab's own line is still owed.** From a real browser tab of dev (a WebSocket opened in the page with the account's access token, through the edge and nginx), the gateway logged `<short>'s Watch ended: ClientClosed ...` for `?use=watch` and `<short>'s Screen ended: ClientClosed ...` for no tag, both at INFO with 0 bytes up and down; an account with no mail class was closed 4005 on both; `?use=bogus` got the 400 and its warn line once (`refused: use="bogus" names no purpose - 400, refusal #1 of this episode`). The test account was given the `student` class for the probe and had it removed after (dev write, restored). **Still owed to lift the gate:** the Mail tab of a client with a real school mailbox producing the same Watch line (no rig account holds a school mailbox, so the browser's own client code could not be driven; the bench account on the Mi 9T dials the mailbox over its native socket and never meets the relay), and the week-long rate of the two episode lines (none yet: the relay holds 0 to 2 connections on dev). The 4008 close itself is the served-route test's, not observable without 300 watchers.
