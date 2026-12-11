## Reading owed - the mail relay keeps places for screens: the watcher's tag read on dev before `mail_mode` goes to everyone (review of #4212, lead, 2026-11-29)

target: 1.10.1
reading-bucket: F
reading-also: C,G
reading-when: now
reading-fixtures: the owner's school mailbox; dev chat-gateway log read-only
reading-procedure: Only the Mail tab of a client with a real mailbox producing the Screen + Watch end lines is unread (school-mail exception, stays owed). Takeable part: read the week's chat-gateway dev log; PASS = no "the new-mail watchers hold their 300 places of 400", no "the relay holds its 400 connections in all", no client "MAIL-RELAY ended ... cap: 'watch_share'".

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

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

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Dev with `mail_mode` on, a browser (web seat) signed in on a test account holding the mail class, new-mail notices on: open the Mail tab. PASS: chat-gateway's INFO end lines show one `<short>'s Screen ended` and one `<short>'s Watch ended` for that account.
2. Over the week of dev use, count in chat-gateway's log the lines `the new-mail watchers hold their 300 places of 400` and `the relay holds its 400 connections in all`, and in the client logs `MAIL-RELAY ended` lines with `cap: 'watch_share'`. PASS: none on dev (a line says the numbers need headroom before a larger population).
3. Part that cannot be driven: no rig account holds a real school mailbox, so the Mail tab's own line comes from the browser client code with a mailbox only the owner can supply; the lead decides whether the 2026-12-02 probe (a real browser WebSocket with `?use=watch`) stands for it.
