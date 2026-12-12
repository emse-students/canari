## Reading owed - The universal search - one bar for the whole app (owner, 2026-11-26)

target: 1.10.1
reading-bucket: I
reading-when: now
reading-fixtures: Mi 9T, iPhone 12, web seats W1 and W2, post/comment/room/event/form fixtures
reading-procedure: Emulator half PARTIAL 2026-12-12 ([first pass](../device-readings-1-10-1-emulator.md), [second pass](../device-readings-1-10-1-emulator-b2.md)). Left: the accented word (elephant/éléphant; a web seat sends more easily), a row opening its conversation AT that message including one far above, a comment W2 cannot see, the sign-out/in check, recents, and the Mi 9T log "[SEARCH] local index" line with T.

_2026-12-12: the accented word (an unaccented query finds the accented message), the query reaching only People, Posts and Comments in the network log, and a message row opening its conversation with the message in view PASS on a dev web seat, see [verdicts](../device-readings-1-10-1-web-final.md). Left: a row opening far above, a comment W2 cannot see, the sign-out/in check, recents and the Mi 9T log line._

_2026-12-12: owner rule (b) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): the iPhone half is dropped (the search screen is the same Svelte UI)._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

*Built 2026-11-26 on `feat/universal-search` ([design](../frontend/universal-search.md), [decisions](../decisions/owner-decisions-of-2026-11-26.md), item 6).* ONE search on the home page, in place of the post search field, opened on a phone by the header's magnifier from every tab: eight sections (Personnes, Discussions, Communautés, Associations, Posts, Événements, Formulaires, Paramètres), the top 3 of each with "Tout afficher", a chip per section, and the `1.8.2` person and association filters inside Posts. Messages are searched on the device only, through an index held in memory and dropped on close and at sign-out (charter principle 1). It supersedes the 2026-11-25 entry for one global search bar, whose constraint it honours.

**Built 2026-12-06 (the last two items, [design](../frontend/universal-search.md#comments-rooms-and-the-jump-to-a-message)):** two sections, Commentaires (a server search over post comments under the post's own audience predicate, sharing `readableByReaderSql` with the post search, naming no writer) and Salles (the bookings spaces, matched on the device), and a message hit now opens its conversation AT that message, paging older history in when it is not loaded. **Only the phone reading is owed.**

**The reading, on both bench phones** on the first pre-release carrying it: open the search from the magnifier on each tab; search a person, a conversation by name, a word of a message (with and without its accent), a community, an association, a post with each filter, a comment (and a comment of a post the second account cannot see), a room, an event, a form and a setting; tap one row of each, and a message row opens its conversation AT that message (one far above the last screen too); close and reopen; sign out and back in as another test account and search the first account's word. **Passes when** every section answers, each row opens its object (a comment opens its post at the comment), no message word appears in the network log (only People, Posts and Comments send the query), the second account finds none of the first account's messages, and the first pass over the Mi 9T's store is timed in the in-app log (`[SEARCH] local index: N/N conversation(s) read in T ms`) - that duration is the phone number the [design](../frontend/universal-search.md#the-local-message-index) owes. While it runs, the conversation names must show at once and the Discussions section must say "Lecture des messages de l'appareil..." until the message matches arrive; if the pass is too slow to bear, [the sealed snapshot](universal-search-sealed-index-snapshot.md) is the next step.

_2026-12-05: taken over from its draft by the lead (owner decision) and retargeted to `1.9.0` (the `1.8.4` tier shipped without it). Brought up to date with `main`: the held-conversation rows now follow the ONE list order (`compareConversationRecency`) and the stored presentation of `resolveStoredConversationPresentation`; a Discussions hit and a mini panel row open a conversation through the same `openHeldConversation` (the reader's gesture, then `selectionAcrossReload.requestConversationOpening`); the post search field extracted by #4171 is removed with the field it served (the universal search's own field uses the shared `Input` the same way)._

_2026-12-06: post comments, booking rooms and the message jump built (merged, #4511 and #4179); the entry stays open for the phone reading._

_2026-12-08: the chat list's own filter field is back ([design](../frontend/universal-search.md#the-chat-lists-own-filter-field-is-back-owner-2026-12-08)); add to the reading: type a name and a message word in the sidebar field on both phones, then clear it._

_2026-12-08 (later): the search is now a page, `/search` ([design](../frontend/universal-search.md#where-it-sits)). The reading starts from the header's magnifier (on the home page only; the Fil has no search row since 2026-12-09), not from "each tab"; add: the page opens with the keyboard up and nothing above the field moves, Back returns to the feed at the same scroll position, a `/posts?q=gala` link lands on the page with the words, and Discussions (filter + "+") and Mail show the same row on both phones._

_2026-12-09: the chat list's search lists members with no conversation ([design](../frontend/universal-search.md#people-with-no-conversation-yet-and-the-gap-under-the-field-owner-2026-12-09)) and the band under the field is gone; add to the reading: phone Discussions, the first row sits close under the field; type a member with no DM, tap it, the DM opens, send a first message; a blocked account is not offered._

**Reading owed (2026-12-09, [the page before typing](../frontend/universal-search.md#the-page-before-anything-is-typed-owner-2026-12-09)):** on the web, the Mi 9T and the iPhone, with the keyboard open and a long result list - the header stays pinned under the status bar, the results scroll down to the keyboard; recent searches appear after a search, a cross deletes one, "Tout effacer" all, a tapped recent runs, a chip scopes the next search.

_2026-12-10: read on `1.10.0-alpha.2` to `alpha.4` (Mi 9T, iPhone 12, web): the header magnifier, no search row in the feed, the Discussions search with members who have no DM and no gap under the field, the page's single background. Still owed: the sections not listed there (comments, rooms, the message jump, recent searches and chips on the iPhone, the filters)._

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. Mi 9T (`adb install -r` the current build) and web seats W1 and W2 on dev; open the search from the header magnifier.
2. Search a person, a conversation by name, a message word with and without its accent, a community, an association, a post with the person filter then the association filter, a comment (one on a post W2 cannot see must NOT show for W2), a room, an event, a form and a setting; tap one row per section.
3. A message row opens its conversation AT that message, including one far above the last screen. Recents appear after a search, the cross deletes one, "Tout effacer" all, a chip scopes the next search; the header stays pinned with the keyboard up.
4. Sign out, sign in as W2's account, search W1's message word: no hit. PASS: all of the above and no ERROR line in the in-app log.

_2026-12-11 (Mi 9T, 1.10.1-alpha.3, dev), partial, the entry stays open: from the header magnifier on the feed the search answers every section it was typed for (Personnes, Discussions, Associations, Posts, Commentaires, Evenements, Salles, Parametres), each with its caption (server-searched sections say so, device-local ones say "rien n'est envoyé"), the clear button works, and a Discussions message row opens its conversation. NOT yet read: the message jump landing AT the message, recents, header pinned with the keyboard, the timed index pass (the in-app log line now reads `[SEARCH] local index batch: N page(s) read, ... T ms`, not the procedure's "N/N conversation(s) read in T ms"; fix the procedure text), and every W1/W2 and network-log check. Post search is accent-sensitive on the server ("café" finds a post, "cafe" does not): decide whether that breaks the contract in [search-contract](../search-contract.md)._
