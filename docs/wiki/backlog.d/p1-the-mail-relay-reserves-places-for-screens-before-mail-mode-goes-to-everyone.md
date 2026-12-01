## Reading owed - the mail relay keeps places for screens: the watcher's tag read on dev before `mail_mode` goes to everyone (review of #4212, lead, 2026-11-29)

target: 1.8.5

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
