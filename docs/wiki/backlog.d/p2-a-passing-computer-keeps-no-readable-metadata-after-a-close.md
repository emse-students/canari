## P2 - a passing computer keeps no readable metadata after a close

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The passing-computer sign-in ([visitor-sign-in](../visitor-sign-in.md#what-a-closed-browser-leaves-until-the-next-visit),
[decisions, item 6](../decisions/owner-decisions-of-2026-12-03.md#6-a-web-sign-in-can-be-temporaire-the-passing-computer-ordinateur-de-passage))
erases the account at the sign-out or at the next opening of the site. **Between a closed browser and
that next opening**, message bodies, the outbox and the MLS state stay sealed under a device key that is
not on the disk. The conversation list does not: `ConversationMeta` rows hold names, avatar media ids
and read state in clear in IndexedDB, and the passing mark names the account id. Leftovers on a borrowed
computer are the threat this feature exists for (charter principle 1), so this entry exists rather than
accepting the gap. For now the login hint and the wiki promise no more than is true (review of #4427).

**The cost measured on 2026-12-04, for the option the review preferred** (keep everything in memory for a
passing account): a second implementation of `IStorage` (`frontend/src/lib/db/types.ts`, **67
members**). Its two current implementations are `indexeddb.ts` (3,102 lines) and `sqlite.ts` (2,659
lines). Conversation rows alone are written from **26 call sites** outside `lib/db` (`saveConversation` /
`mergeConversation`). The memory variant would also lose the history a reload keeps today, so a passing
tab would re-fetch on every reload. That cost is out of proportion to the leak.

**The cheaper alternatives to weigh first:**

1. **Seal `ConversationMeta` under the tab-held key for a passing account.** The same `encryptData`
   under the device key that message rows already use, applied to the sensitive fields only (`name`,
   `imageMediaId`, read marks), with the clear columns the indexes need left as they are. This is ONE
   storage path in each implementation rather than a new one. The read side already holds the key: a
   passing tab cannot read anything before its unlock.
2. **A best-effort wipe on `pagehide`, as a SIGNAL ONLY, never as the path** (the standing rule: a
   fallback is a signal, not a path). The browser may not finish it, and a crash or kill never fires
   it, so the next-visit erasure stays the mechanism. What the event can carry is measured: how often a
   passing account's stores were already gone at the next visit, logged against the population before
   its rate is believed.

Done when a closed passing browser's disk holds nothing readable of the account (the reading: close the
browser, inspect IndexedDB with the profile offline). The `auth_visitor_hint` card promises ONLY the
messages ("Vos messages sont effacés de cet ordinateur à la déconnexion"), because the conversation list
metadata, the passing mark, the log and the HTTP cache stay until the next visit; "nothing stays" may be
written on the card once this entry ships, and [visitor-sign-in](../visitor-sign-in.md) then says so again.
