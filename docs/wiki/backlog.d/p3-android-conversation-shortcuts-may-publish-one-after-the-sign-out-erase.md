## P3 - Android: a conversation shortcut published by a message in flight at sign-out outlives the erase

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Found 2026-11-29 while re-checking #4185 (the share sheet after a sign-out,
[its entry](p2-the-share-sheet-still-offers-the-previous-account-s-sender-after-a-sign-out.md)).
`ConversationShortcuts.push` does not re-check, after publishing, that the account it published for is
still the signed-in one. A message being handled while the user signs out can therefore publish ONE
shortcut after the sign-out erased them all (`conversation shortcuts erased`), and the next account
sees it in the share sheet until its own sign-out.

**What closes it:** the push re-reads the account AFTER publishing and removes what it just published
when the account changed (or the push and the erase run under one lock), with a Kotlin unit test that
interleaves a push and the erase and asserts no shortcut of the old account survives.
