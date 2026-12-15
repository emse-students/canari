# The universal search (owner, 2026-11-26; `1.9.0`)

> *"ce truc est vraiment nul et à reformer. Je veux UNE seule barre de recherche pour toute
> l'application"* - the owner, 2026-11-26. The model is LinkedIn's search page: one field, the
> results grouped by kind, the top of each kind first, and a chip per kind to narrow to it.

ONE search replaces the post search field (and, until 2026-12-08, the chat sidebar's conversation filter, which came back: see [the chat list's own filter field](#the-chat-lists-own-filter-field-is-back-owner-2026-12-08)). It answers
ten sections from one query. Where each section answers is chosen by one rule: **what the device
already holds is searched on the device** (owner: *"je veux que tout se fasse localement"*), and
only what it does not hold goes to the server.

Code: `frontend/src/lib/search/` (the types, the ranking, the providers, the local message index, the
state) and `frontend/src/lib/components/search/` (the page). The decisions of the day are item 6 of
[the owner's decisions of 2026-11-26](../decisions/owner-decisions-of-2026-11-26.md).

## Where it sits

**A PAGE OF ITS OWN: `/search` (owner, 2026-12-08).** It was an inline bar of the feed that expanded
with a yellow border, hid the header and made the layout jump when the keyboard opened; it is now a
full-screen page with a back arrow, as Instagram's.

- **`routes/search/+page.svelte`** hosts `UniversalSearch` as the page body. It is a FULL-SCREEN PLACE
  (`SEARCH_PLACE` in `navigation/places.ts`, read by `isFullScreenPlace`): the root layout draws no
  header, bar or sidebar there, so the keyboard resizing the webview changes nothing above the field
  (the old jump came from the layout's `!isKeyboardOpen` chrome hiding). The page pads the safe area
  itself and its header (a fixed row of the page's column, NOT sticky) holds the shared `SearchRow` (back arrow + field) and the chips.
  The field takes the focus as the page opens (`SearchRow focusOnOpen`).
- **Back** is the app's standard arrow (`data-back-link`, href `/posts`), decided by
  `backLinkTaken`: it walks history when the reader came from the feed, which puts the feed back at its
  scroll position (`scrollMemory`); a cold open goes up to `/posts`. Escape on an empty field makes the
  same decision (`leave()`). No new mechanism: `search/page.svelte.test.ts`.
- **Ways in, all to the same page:** the feed has NO search row (owner, 2026-12-09: the #4618 row made
  the tab pill overlap the field on a phone; the magnifier alone is the feed's entry, the bar belongs
  to the tabs whose field filters in place), the magnifier on BOTH phone and desktop (`SearchLinkButton`: the phone app header on `/posts` only, owner 2026-12-08, and the desktop feed heading beside the publish button), and
  `/` or Ctrl/Cmd+K on the feed (`isSearchShortcut`, `search/shortcut.ts`, one predicate read by the
  feed and by the page).
- **`/search?q=words` opens it prefilled** - the URL the SEO `SearchAction` advertises (`seo/jsonLd.ts`).
  The OLD places are forwarded before anything of the feed is asked for: `routes/posts/+page.ts` throws a
  307 to `/search[?q=]` for `/posts?q=words` and `/posts?search=1` (`searchPagePath`), so an indexed
  link or a 1.9.0-1.9.1 magnifier link lands on the page directly (`page.load.test.ts`). The effect that
  hands the words over tracks `initialQuery` ALONE (`untrack` around the run): it used to track the
  search's own state, so every answer that landed re-ran it and asked every section again
  (`UniversalSearch.initialQuery.svelte.test.ts`).
- **ONE ROW, three tabs (owner, 2026-12-08):** `components/search/SearchRow.svelte` is the rounded grey
  field of Discussions (the filter, with the "+" beside it, no "Discussions"
  title row, no separate magnifier) and Mail (search mail); the Fil has none. One height, one spacing, one field style;
  Communautes keeps no row. The row is an input only (its old `href` link form had no user once the Fil lost its row, and was removed). A per-tab copy is a defect.
- **On a desktop, the chat sidebar's header has the Discussions row** ([below](#the-chat-lists-own-filter-field-is-back-owner-2026-12-08)).


**ONE FIXED LAYOUT (owner, 2026-12-09, Android, keyboard open).** The shell's scroll wrapper is
`overflow-hidden` on a full-screen place, so the page used to be a `PageContainer` taller than the
screen and CLIPPED (the results cut mid-row, unreachable), and focusing the field scrolled the wrapper
itself, sliding the header under the status bar. The page is now a column exactly as tall as the screen
(`[data-search-page]` > `[data-search-layout]`, `h-full`): the header is its first row (outside the
scroller, safe-area top padded) and the results are the ONE scroller (`[data-search-scroll]`,
`flex-1 min-h-0 overflow-y-auto`), padded at the foot by the bottom safe area only. THE KEYBOARD INSET HAS ONE OWNER: the shell wrapper's
`bottom` (`.page-scroll-wrap:not(:has(.app-layout)) { bottom: var(--keyboard-layout-inset-bottom) }`,
which /search, a full-screen place, is not excluded from) ends the page where the Android keyboard begins
(the WebView is covered, not resized; on iOS and the web the shell shrinks and the term is 0), so the
scroller must not add it again. `search/page.svelte.test.ts` pins it: header outside the scroller, one vertical
scroller, no fixed height above it. The keyboard itself is a reading (Mi 9T, iPhone). The same day, the shared wrapper's bottom while the keyboard is up became ONE rule (`app.css`): the wrapper's padding is 0 (no tab-bar reserve, the bar is unmounted), the `bottom` rule above carrying the inset; `keyboardBottomInset.test.ts` computes the effective dead band per case (Mail, /search, chat) so a double count fails. The reserve had left a grey band on Mail and every tab page.

**The page paints no ground of its own (owner, 2026-12-10).** The header and the column each carried a flat `bg-cn-bg`, a leftover from when the header was sticky and results scrolled under it. Over the app's tinted ground (`--app-bg-gradient`, a yellow radial at the top of the screen), that drew a grey band as wide as the column: two backgrounds on one screen, plainest on a desktop. Nothing moves under the header since the fixed layout, so neither needs a fill; the test asserts no `bg-` class on either.

## The page before anything is typed (owner, 2026-12-09)

Empty until one types, and it shows only what comes from the member
([decisions](../decisions/2026-12-09/the-search-page-is-empty-until-one-types.md), charter principles 1 and 3):

- **Recent searches**, up to 8, newest first, deduplicated case-insensitively, each with a cross and a
  "Tout effacer". Stored ON THE DEVICE, per account (`search/recentSearches.ts`, key
  `ACCOUNT_KEY.recentSearches`, so the sign-out (`clearUserLocally`, every account by PREFIX through `eraseRecentSearches`, like the notification copies, so a sign-out that never saw the bound account still erases) and the account wipe erase it); never sent to the server. A
  search is recorded when it is submitted (Enter, a tapped recent, `?q=`) or a result is opened, not on a
  keystroke. A tap runs it. No recent search = the section is absent, with no prose.
- **Type shortcuts**: the chip row of the results (FIVE chips, owner 2026-12-09: `Tout`, Personnes, Discussions, Associations,
  Evenements - `SEARCH_CHIP_SECTIONS`; every other kind is still searched and found under `Tout`) is drawn
  from the start. A tap scopes the search (the existing `setFocus`) and hands over the field; typing then
  asks only that section.
- **Nothing pushed**: no trend, no popular or suggested content.

Tests: `search/recentSearches.test.ts`, `components/search/UniversalSearch.recents.svelte.test.ts`.

## The sections, their sources, and their ranking

| Section | Source | Answered by | Ranking inside the section |
| --- | --- | --- | --- |
| Personnes | **server** | `GET /api/users/directory?q=` (the directory's trigram search, [search-contract](../search-contract.md)) | the server's own: trigram similarity |
| Discussions | **device** | the stored conversation rows + the live map (`heldConversations.ts`), and the local message index | names first (tiers below, then the most recent), then the messages holding every word, newest first |
| Communautés | **device** | the communities and salons the sidebar already holds (`hasAccess === false` skipped) | tiers, then the sidebar's order |
| Associations | **list** | the directory list the Associations page reads | tiers, then the directory's order |
| Posts | **server** | `GET /api/posts/search`, with its two filters | the server's own: newest first |
| Commentaires | **server** | `GET /api/posts/search/comments`, under the audience of the post each comment sits under | the server's own: newest post first, then the comment's place in it |
| Événements | **list** | the agenda the calendar reads, over 90 days back and 365 ahead (breaks skipped) | tiers, then upcoming soonest first, then past latest first |
| Salles | **list** | the bookings spaces the reader may book (the list `/bookings` reads, `listSpaces`) | tiers on the name and the association, then the list's order |
| Formulaires | **list** | the forms the reader manages (`/forms`) | tiers, then the most recently updated |
| Paramètres | **device** | a static index built from the settings page's own control labels (`settingsSearchIndex()`) | tiers, then the page's order |

**The three sources are said on the page**, beside each section heading, because principle 1 is a
promise a reader should be able to check. A phone line is short, so the heading carries ONLY a small
muted icon (owner, 2026-12-09: the text labels were not useful; a phone, a filter, a cloud, in
`text-2xs` `text-text-muted`, `role="img"`), and the whole
sentence ("Cherché sur cet appareil : rien n'est envoyé.", "Liste lue une fois, filtrée sur cet
appareil : vos mots ne sont pas envoyés.", "Cherché par le serveur de Canari.") is the label's tooltip
and what a screen reader says (review of 2026-11-27: the sentence wrapped into three lines on a
phone):

- **device**: matched over what the device holds; the query never leaves it.
- **list**: the server sends the same list its own page reads, ONCE per opening of the search, and
  the matching runs on the device. The server learns that the list was read, never what was typed.
- **server**: the words are sent, and the server answers the matches. Only People, Posts and Comments are
  here, because the device does not hold the directory nor the posts it has not loaded.

**The tiers** are one implementation (`search/rank.ts`), so two sections never disagree about what
"matches" means: 0 the whole label is the query, 1 the label starts with it, 2 every typed word
starts a word of the label, 3 every typed word is inside it, 4 every typed word is within the
contract's typo tolerance of a word (OSA, from the shorter token, `utils/tolerantSearch.ts`: 0 up to 3 characters, 1 from 4 to
7, 2 from 8 - [search-contract](../search-contract.md#the-ladder)). Folding is `foldForSearch` on both
sides. **Inside a tier the caller's order is kept** (a stable sort), so every ranking reads in one
sentence: "best match first, then the most recent" (principle 3, no opaque ranking).

**Messages have no typo tier**: a message is prose, and a tolerance over every word of every message
would offer a wrong hit for most short queries. Every typed word must be a substring of the message.

## The overview, the chips, "Tout afficher"

- **Every row has one shape**, whatever its section (`SearchHitRow`): a face or a logo or the
  section's icon, the title, the words around the match with the typed words marked, a grey line, and
  for a post its first picture at the end. **A post in the overview is such a row**
  (`postSearchHit`): who published it (`postAuthorName`, its face, its association's logo, or no face
  for "Anonyme"), the words around the match, when it was published, and its first picture as the
  ThumbHash the post already carries - painted from the post itself, so the row fetches nothing. It
  opens the post's page. The Posts chip draws the feed's own cards (review of 2026-11-27: the overview
  drew bare text).
- **The overview** shows the top 3 of every section (`OVERVIEW_LIMIT`), each with its count and a
  "Tout afficher (N)" button when there are more. A section with no match is not drawn; a section
  that failed says so in its own place (a provider throws, it never answers an empty list for a
  failure) and the others are not affected.
- **A chip for four sections** (`SEARCH_CHIP_SECTIONS`: people, discussions, associations, events), plus "Tout". A chip shows that section alone, 30 rows at a time
  (`SECTION_PAGE`), with "Afficher plus". "Tout afficher" is the same as tapping that chip.
- **Inside the Posts chip, "Personne" and "Association" are filters** - the `1.8.2` post filters
  (`PostSearchFilters.svelte`), unchanged: a person or an association alone, each with words, both
  together, each a removable chip. A filter set with no words still searches (the endpoint takes an
  empty `q` when a filter is given).
- **Inside the People chip**, a link opens the directory with the same words (`/directory?q=`),
  which keeps the promo, programme and campus filters the search does not repeat.
- Opening a row: a person, an association or a form is a link; a conversation opens the chat on it
  (`requestConversationOpening`), a salon opens through `openChannelConversation`, an event opens
  the calendar's own detail sheet, a post is the feed's own card (`guardedCard`), so it reacts,
  comments and opens CanaReels exactly as in the feed.

## Pacing, and which answer wins

Since 2026-12-15 the pause and the ticket live in ONE helper, `lib/search/pacing.ts` (`createPacer`, `createLatest`, `SERVER_PACE_MS`), shared with the directory's name field and the conversation filter's member rows ([directory decision](../profiles-and-access.md)); the epochs below are the same idea per section.

Device and list sections answer at every keystroke: there is no request to pace. **Server sections
wait for a pause of 400 ms in typing** (`SERVER_PACE_MS`); that pause decides only WHEN a request
leaves, never what is shown. What is shown is decided by an epoch per section: every query bumps it,
and an answer whose epoch is not the latest is dropped. So a slow answer to an old query can never
overwrite the answer to a newer one, whatever the network does. A query shorter than 2 characters
asks nothing (`MIN_QUERY_LENGTH`).

**The one `setTimeout` (`universalSearch.svelte.ts`, in `setQuery`) is a USER-INPUT DEBOUNCE and nothing else** (reviewed 2026-12-05):
it exists so the server is not asked once per letter typed. Nothing is correct because of it, and nothing would be wrong
without it except traffic: the epoch above decides which answer is shown, `submit()` and the chips ask without it, and a
test drives it with fake timers. It is the kind of timer the project allows - it paces a human, it does not wait for a state.

## The local message index

**What it holds.** The searchable words of every message of the direct and group conversations the
device stores: a text, a media's caption, a poll's question. Not a deleted message, not a notice the
app draws ("X a ajouté Y"), not a media without a caption. Salons are not stored on the device
([community-open-budget](community-open-budget.md)), so a salon is found by its name in Communautés,
and its history by the in-conversation search.

**Newest first, in bounded batches, on demand (owner, 2026-12-08: *"Il pourrait ne charger que les
résultats récents, et afficher au fur et à mesure si nécessaire."*).** Measured on production web
(desktop, 175 conversations, 7,669 messages), the first full read took 1.57 s and the first query
fired 2.8 s after the feed mounted: the whole store was read before the history of any conversation
could answer. The index now reads the store through `IStorage.getMessagesPage` (the newest rows of a
conversation first, each with its page key), conversations ordered by most recent activity, and a
BATCH is pages read until `BATCH_MESSAGES` (400) messages are held. A conversation of 50,000
messages therefore gives its newest `PAGE_MESSAGES` (200) before anything else is asked of it, and
cannot hold the first results behind its history. Nothing is read until a search asks: the warm-up
at open reads ONE batch.

**Streaming, stable, and stopped by a proof.** The Discussions provider never awaits the index: the
names answer at once and the index answers what it holds. After each batch the index tells the
search (`onStoreChanged`), which asks the provider again, and the provider decides:

- the section holds fewer hits than it shows AND something is unread: read the next batch (`partial`,
  the line "Lecture des messages de l'appareil...");
- the section is full and something is unread: the scan RESTS (`more`), and "Afficher plus" asks a
  larger limit, which resumes it;
- nothing is left unread (`index.exhausted`: the queue is empty, no conversation is mid-read, no
  write pending): `complete`, drawn as "Tous les messages de l'appareil ont été cherchés.".

No clock decides any of it: the stop is either enough hits or nothing left. Rows carry the `rank` of
the page they were read in and a search sorts by `rank`, then recency, so a later batch APPENDS in
place and never reshuffles what is drawn. Every batch logs `[SEARCH] local index batch: ...` (pages,
messages, failures, conversations left, messages held, ms). In a focused section, an
IntersectionObserver sentinel at the end (`data-search-end`) resumes the scan when it scrolls into
view, as "Afficher plus" does. The sidebar filter (limit 50) uses the same provider
and stops at 50 hits or when everything is searched.

**Time to first result.** Owed to a reading on dev with a seeded account: the production trace above
is the "before" (1.57 s of reading, then the query); the "after" is one batch of at most 400
messages. The numbers go here when taken.

**Kept true without a clock, at the cost of the rows written.** Every message write of the store
crosses one seam, `observeMessageWrites` (`db/messageWrites.ts`), a proxy that `getStorage` puts
under the device-key gate on both backends. `MESSAGE_WRITES` names, per write method, the
conversations AND the message ids it touches (`{ conversationId, ids }`; `ids: 'all'` when a
conversation's rows are all dropped; `'all'` for a clear, a retention sweep or a re-seal); every other
`IStorage` member is listed in `NOT_A_MESSAGE_WRITE`, and `messageWrites.test.ts` parses the
interface and fails on a member in neither list, so a new write cannot bypass the index unseen. A
write applies its own rows without reading any page, by re-reading ONLY the rows named
(`IStorage.getMessagesByIds`): an id the store no longer answers was deleted or moved away and is
forgotten, so **a message deleted or retracted after it was indexed is never shown**. Before this, a
write re-read its whole conversation: one new message in a 50,000-message group cost the whole
group's decrypt again, at every message, for as long as the search stayed open. A write landing
during a batch is read by the next run - work proportional to the writes. A conversation whose read FAILS is searched by none of its messages (not
by rows a write may have deleted meanwhile), logged, and requeued for the next batch; it does not
keep the index unfinished forever, so a failing conversation cannot loop the batches.

**Retention.** `deleteOldMessages` names no rows, so it answers `'all'` and the next pass reads the
store again from scratch: correct, and paid once per sweep while a search is open. The device's
window is 5 years on the apps and 90 days in a browser (`deviceWindowMs()`).

**Its lifetime, and whose it is.** ONE index per realm (`localIndexRegistry.ts`), registered FOR AN
ACCOUNT: `openLocalMessageIndex(owner, ...)` discards an index held for another account rather than
hand it over, and the wiring answers no index once the signed-in account is not the one that opened
the search. Opened, and warmed, when the search opens; **discarded when the search closes, and at
every sign-out** - `clearAuth` and `clearAuthLocally` both call `discardLocalMessageIndex('signed out')`
(`auth.searchIndex.test.ts`). So the account signed in next can never search the messages of the one
that left, whether the switch went through a sign-out or not. A discarded index answers nothing and
stops listening.

**What it costs, measured.** 50,000 messages sealed with AES-GCM, read back on a desktop under bun
(2026-11-26): **6.5 s** of decrypting (one AES-GCM per message, the same per-message cost the store
pays on every read of a conversation), **17 ms** of folding, **13 ms of scanning per query**, and
about **16 MB** of text held. The first pass is linear in the messages held and is paid once per
opening of the search, in the background: the names and every other section answer during it, and
the messages arrive as it fills. After it, a query is a scan, and a write costs its own rows. **A
phone is slower, and that number is owed** by the reading of [the entry](../device-readings-1-10-1-emulator-final.md);
if it is too slow on the Mi 9T, [the sealed snapshot](../backlog.d/boot-render-and-load-performance.md#p2---the-universal-searchs-message-index-kept-sealed-between-openings-if-the-phone-measures-its-rebuild-too-slow)
is the measured next step.

### Why in memory and not on disk: the evidence

The question (review of 2026-11-27): if the whole database were encrypted at rest, a full-text index
inside it (SQLite FTS5 on the apps) would be equally protected and would remove the rebuild.

**The database is NOT encrypted as a whole; the app seals each row.** Read in the code:

- `db/types.ts`, `EncryptedMessageRow`: *"The content field of StoredMessage is never stored in
  plaintext - only this encrypted form exists on disk"*. Each row carries its own 12-byte IV and an
  AES-256-GCM `cipher_text` under the device key; `id`, `conversation_id`, `timestamp` and the order
  key are CLEAR columns (pagination and retention read them).
- `db/sqlite.ts` opens a plain SQLite file through the Tauri SQL plugin (no SQLCipher, no `PRAGMA
  key`) and encrypts in `saveMessages` (`encryptData(toMessagePayload(msg), deviceKeyB64)`) and
  decrypts in every read. The conversations table is plaintext metadata. IndexedDB on the web is the
  same shape (`db/indexeddb.ts`).
- The device key itself is the `SealedStore` key (`messages`, `graine`, `outbox`), re-sealed by
  `swapSealedPayloads` on a key change.

So an FTS5 table (or any token table) written beside `messages` would store every word of every
conversation in clear in a file that today holds only ciphertext - it would undo the seal, and charter
principle 1 refuses it. A keyed-hash token index (HMAC of each word under a key derived from the
device key) would hide the words but leak their frequencies and co-occurrences, and still needs a
substring-capable scheme the search contract relies on; it is not equivalent either. **The in-memory
index is the right design for this store.** If the rebuild is measured too slow on a phone, the step
that keeps the seal is to persist the index SEALED - one AES-GCM blob per conversation under the
device key - so a reopening costs one decrypt per conversation instead of one per message
([backlog](../backlog.d/boot-render-and-load-performance.md#p2---the-universal-searchs-message-index-kept-sealed-between-openings-if-the-phone-measures-its-rebuild-too-slow)).

**Its one limit, on the web: one tab.** The seam sees the writes of its own realm. A message written
by ANOTHER tab of the same browser (two tabs open on the chat) is not noted until the search is
closed and reopened. A phone has one realm, so this is a web-only gap; closing it would mean a
`BroadcastChannel` from the store's writers, which no other part of the app needs today.

## Privacy (charter principle 1, *vos messages sont à vous*)

- **A message match never leaves the device**: the words typed into Discussions, the conversations
  read and the messages found are never sent anywhere - not to the server, not into a log (the index
  logs counts and durations, never a word, a name or a message).
- The words typed are sent ONLY for People, Posts and Comments, all said "Cherché par le serveur de Canari." on the
  page; People and Posts were already server searches before this change, and Comments rides the post search's own audience.
- The decrypted index is never persisted, and is gone at sign-out and at any account change.
- **A message row shows its conversation's face, never its sender's**: a sender's face is a request
  for that member's avatar and name, which would tell the server which members wrote the messages that
  matched. The conversation's face is one the chat list already loaded, **drawn by the same
  `ConversationAvatar` the chat list's tile uses** (hit field `conversation`, 2026-12-08): a group its
  photo or coloured initials, a direct conversation its peer, "Mes notes" the account's own, never the
  grey section icon. A new kind of conversation face is added in that component, not beside it.
- Checked fetch by fetch (review of 2026-11-27): Discussions, Communautés and Paramètres make no
  request; Associations, Événements, Salles and Formulaires make one each per opening, carrying no word
  (`listAssociationDirectory()`, `listAggregatedCalendarFeed(window)`, `listSpaces()`, `getForms()`); only Personnes
  (`/api/users/directory?q=`), Posts (`/api/posts/search`) and Commentaires (`/api/posts/search/comments`) carry the words.

## Accessibility and the keyboard (desktop)

- The field sits in a `role="search"` landmark and has a label; the results are one
  `aria-live="polite"` region with `aria-busy` while sections are answering; each section is a
  headed `<section>`, and the chips are a `role="group"` of toggle buttons (`aria-pressed`).
- **Enter** submits (asks the server sections at once, without the pause); **Escape** clears the
  field, then on an empty field closes the search; **ArrowDown** from the field goes to the first
  result; **ArrowUp/ArrowDown** move between results (a roving focus); ArrowUp from the first result
  returns to the field; **`/` and Ctrl/Cmd+K** focus the field.
- A matched word in a message is marked with `<mark>`, the offsets mapped back through
  `foldWithIndex`, so an accent before a match never shifts the highlight.

## What replaced what

**Removed (each was a duplicate of this search):**

- the post search field of `/posts`, its state and its result list - replaced by this page, whose
  Posts section is the same endpoint with the same two filters;
- the chat sidebar's conversation filter (`conversationMatchesQuery`,
  `selfConversationMatchesQuery`) - replaced by Discussions, which also searches the messages;
  **reversed 2026-12-08** for the chat list only, now fed by the Discussions provider (below);
- the strings only they used (`chat_search_placeholder`, `posts_search_placeholder`,
  `posts_no_results`, `posts_no_results_filtered`).

**Kept, each with a job of its own** (a scoped search is not a duplicate when it does something the
universal one cannot):

- the in-conversation search: one thread, jumping between hits inside it, and a salon's history the
  device does not store;
- the GIF and emoji pickers (they search a catalogue, not the app's objects);
- `UserAutocomplete` and the member pickers (they PICK a person for an action, they do not navigate);
- the share, forward and republish pickers (they pick destinations);
- the bookings space list, the form responses panel and the cotisations roster (each filters one
  table of one page);
- the admin pages (their own scopes and permissions);
- the directory, which becomes the People section's refinement page (`/directory?q=`) and keeps its
  promo, programme and campus filters.

A side effect: the `1.8.2` P3 defect of the post search (the magnifier and the clear button at the
wrong height beside the filters) is gone structurally, because the icon is positioned on the input's
own wrapper and the filters now live under the chips, not under the field.

## Comments, rooms, and the jump to a message

Built 2026-12-06 on `feat/universal-search-comments-rooms-jump`; the two items the entry still owed after #4179.

**Commentaires (server).** `PostsService.searchComments` walks `posts.comments` (a JSONB array, one row
per comment through `jsonb_array_elements`) for the typed words (`ILIKE`, the words' `\`, `%` and `_`
escaped so they match literally). **A comment is found only under the audience of its post, and that
audience is ONE predicate**: `searchPosts` was moved onto `readableByReaderSql` (scheduled, hidden by
moderation, review cohort, blocks, the promo cutoff, `postVisibleToViewerSql`) and the comment search
runs the very same call, so the two cannot drift - a comment on a post outside the reader's audience is
never returned (`posts.service.search-comments.spec.ts`). The comment-level rules ride beside it
(`comment-search.ts`): a comment withheld from a named read-grant reader without "voit les
commentaires" (`commentsWithheldFromViewerSql`), a blocked writer's (`commentShownSql`, extracted from
`postSelectBody` so the feed and the search share it), a moderation tombstone and a hidden comment
never match. **A hit names nobody**: post id, comment id, text, date - never `userId`, so an anonymous
comment or an association's is not reachable through its writer, and the row draws the section's icon.
A hit opens `/posts/<id>?comment=<id>`, the arrival a notification already uses. The server counts
nothing, so the section offers "Tout afficher" (no number) while it filled its page, like Posts.

**Salles (list).** `roomsProvider` reads `listSpaces()` once per opening (the list `/bookings`
draws, spaces the reader may book) and ranks by name and association on the device; a row opens the
booker's page of the space. The words are not sent.

**A message hit opens the conversation AT the message.** The ask crosses the `/posts` to `/chat` route
change inside one page load, so it lives in memory (`utils/chat/pendingMessageJump.ts`): the hit's
`open` calls `openHeldConversation(conversationId, messageId)`, which writes the ask right before
`requestConversationOpening`; a plain open (the mini panel, a name hit) cancels an older unlanded ask.
`ChatArea` takes it, keyed by the conversation, once the entry is revealed and widened (`entering`,
`entryWidening`, `isLoadingHistory` all false: the entry pins the list to the bottom until then) and
goes through `navigateToMessageEnsureLoaded` - the in-conversation search's own path, which pages older
history into memory until the message is held, then scrolls to it and outlines its bubble
(`ChatArea.messageJump.svelte.test.ts`). The reply quote's jump (`navigateToMessage`) has NO load-around
(`onNavigateToMessage` is unwired), which is why the search path, not that one, is reused. The ask is
never persisted: a reload drops it.

**An ask that is never taken dies by an event, never a clock.** Taken by its entry; replaced by a plain
open; dropped when `goto` fails (`openHeldConversation`); dropped when the reader navigates to a page
that is neither `/chat` nor `/communities` (`clearMessageJumpWhenLeavingChat`, `MainChatPage`'s
`beforeNavigate` - a salon hit searched from `/chat` moves between the two and keeps it); dropped at
sign-out (`endSessionImpl`). The paging loop stops when the open conversation changes under it. The two
search routes cap the words (200 characters) and the offset (1000): `posts.controller.search-routes.spec.ts`
reaches them over real HTTP, `comment-search.integration.spec.ts` proves the audience on PostgreSQL.

## From a message hit to a settled conversation (owner trace, production web, 2026-12-08)

One trace, click to `[CHAT_VIEW] entry settled`, took about 6.2 s: 1.15 s to `[OPEN]`, 1.6 s more to
the `backToOrigin` arrival, a window widened in four steps (`56 -> 46 -> 36 -> 26 -> 16`), the stored
page drawn at +11.6 s, then a 1.2 s presence call and the MLS ingest before `settled`. What this
change settled, and what it did not:

- **The index was the first cost.** The old index read all 175 conversations (1.57 s of decrypting on
  the main thread) while the feed was still mounting, and discarded them 0.6 s after the click. The
  newest-first batches above bound that work; see [the local message index](#the-local-message-index).
- **The live list was read twice, 70 ms apart.** The mount read and the first on-screen report of
  the card both read; `LiveFeedCard` now holds `everWatched`: the FIRST watch shows the mount read (the overlap is
  deleted, not timed out), and only a watch AFTER the place was left (scrolled away, page hidden) reads
  again, so no clock decides it. Test: "the first watch
  right behind the mount read adds no second read".
- **The four widen steps are deliberate**, not a bug: the window start is an INDEX, so its numbers
  fall as rows are added above the tail, ten groups per task so no task of the entry exceeds what a
  Mi 9T mounts in about 45 ms ([chat](modules/chat.md)). The log now says how many groups each step
  adds. One step on desktop only would be a device switch with nothing measured behind it.
- **Not measured, so not changed:** the 1.15 s click-to-`[OPEN]` and 1.6 s to `backToOrigin` (the
  trace shows the time, not what runs inside it), the four single-id `forms/summaries` batches (the
  batcher coalesces cards drawn in ONE synchronous turn, so singles mean the cards mounted in
  separate turns; the cause is not yet named), whether the stored page can be the first paint, and
  what `settled` waits for. These need a profile of the click on a seeded dev account; they are owed
  to a reading, with the trace above as the baseline.

## What is left

- **The phone reading**: on [the entry](../device-readings-1-10-1-emulator-final.md) (a reading may only target the earliest tier, so it lives in the `1.9.0` entry itself).

## The chat list's own filter field is back (owner, 2026-12-08)

Owner, 2026-12-08: *"Avoir un outil de recherche globale n'est pas une raison de supprimer tous les
outils de recherche d'avant."* This reverses the 2026-11-26 removal for the chat list (item 6 of
[the 2026-11-26 decisions](../decisions/owner-decisions-of-2026-11-26.md)); the universal search
itself is unchanged and the phone header's magnifier still opens it.

- **Where:** the header of the sidebar (desktop and the phone's chat list / drawer), Discussions tab.
  A field with a clear button; Escape clears, the down arrow moves to the first result.
- **What it does:** it filters on the spot, without leaving the messaging page. While words are in
  the field the conversation tiles give way to the results: conversation NAMES first (best match,
  then most recent), then message CONTENTS read on this device, with the typed words marked.
  A row opens its conversation (a message row at that message). Clearing brings the tiles back.
- **No second matcher:** `ChatListSearch` (`search/chatListSearch.svelte.ts`) runs the universal
  search's own `discussionsProvider`, wired by `wireDiscussionsSearch` in `wiring.ts` (the same
  function `wireUniversalSearch` calls), and the rows are `SearchHitRow`. The wiring is imported
  on the first typed word; the in-memory message index is opened then and dropped on clear and on
  unmount, exactly as for the universal search (charter principle 1: nothing leaves the device).
- **Communities tab:** no field (owner, 2026-12-08: there is none there, only inside a salon, the
  in-conversation search). The pre-2026-11-26 field only ever filtered the conversation list.
- **Last row, "Chercher « ... » partout":** every answer, even an empty one, ends with a link to
  `/search?q=<words>`, the global search prefilled (the page the SEO `SearchAction` advertises).
- **The home page gets no posts field back:** the global search is enough (owner, 2026-12-08). The
  desktop sidebar's magnifier link is gone, the field replaces it. The field is the shared `SearchRow`
  (see "Where it sits"), with the "+" as its trailing button.
- Held also by `MobileHeader.magnifier.svelte.test.ts` (magnifier on `/posts` only).
- **Held by:** `chatListSearch.svelte.test.ts` (names before contents, filter per keystroke, clear
  drops the index, failure is shown), `Sidebar.chatSearch.svelte.test.ts` (typing swaps the tiles,
  clear and Escape bring them back).

### People with no conversation yet, and the gap under the field (owner, 2026-12-09)

Decision: [the Discussions search shows everyone](../decisions/2026-12-09/the-discussions-search-shows-everyone.md).

- **"Personnes" under the conversations.** With two letters or more, `ChatListSearch` also asks
  `discussionPeopleProvider` (`providers.ts`, built by `wireDiscussionsSearch` only when the sidebar
  hands it `startDirect`): the SAME directory query as the universal search's Personnes, minus the
  reader, anyone who already has a direct conversation (those rows are above) and the accounts the
  reader blocked (the server already hides blocked accounts both ways; the client adds its own list).
  The query leaves the device exactly as in the universal search (charter principle 1 is unchanged:
  messages stay on the device). **Single-flight, no timer:** at most one people request is out; the
  words typed meanwhile wait for it, and when it returns with the words moved on ONE more runs for
  the latest words (six keystrokes ask twice). It runs in parallel with the conversations search, so
  the device rows never wait on the directory. The rows of the old words are dropped the moment the
  words change, so a tap cannot start a DM with someone who no longer matches. "Already has a DM" is
  the `startNewConversation` predicate (a `removed` row is not one); the block list is the cached
  `listBlockedUsers`. A re-run for the same words (the index read further) does not ask the server
  again; a failed people ask is logged and leaves the conversations answer standing. The server's
  `/api/users/directory` already hides accounts blocked in EITHER direction (`applyBlockVisibility`)
  and a deleted account has no `users` row ([account-erasure](../account-erasure.md)).
- **A tap starts the DM through `handleStartDirect`**, the "+" panel's own path (`onAddContact`): no
  second creation path, no duplicate (an existing DM is shown above and never offered). A refusal
  is a toast, since no panel is open to read it.
- **The gap.** The Discussions list (phone and desktop alike: the header and the list carry no
  responsive padding variant, so the stack is the same at every width) sat 18 px of list padding (`p-2.5`) under the search row's
  own 8 px bottom padding, on top of the tile's inner space: three stacked paddings. The list now
  has no top padding on the Discussions tab (`pt-0`), so the first row sits one standard gap (8 px)
  under the field, as Mail's list under its chips. Held by `Sidebar.chatSearch.svelte.test.ts`.
- **A tap on a conversation hit opens it in place (owner, 1.9.2, 2026-12-09).** The hit used to call
  `openHeldConversation`, which stores a pending ask and `goto('/chat')`. A page already on `/chat`
  never re-runs the landing (`followPendingChatOpening` re-runs it only on the conversation count and
  the sources settling), so the tap seemed to do nothing until a tab switch remounted the page; the
  stored ask then landed as `[SELECT] ... from=pending-open` at a later navigation, or was logged as
  `carried open ... dropped - X picked first` when another pick came first. `wireDiscussionsSearch`
  now takes `openInPlace`; the Sidebar passes `openConversationInPlace` (`heldConversations.ts`),
  which selects a conversation the page holds in the same frame, writes NO ask, and returns false for
  one it does not hold (then, and only then, the landing path takes the ask). Held by
  `heldConversations.open.test.ts`, `wiring.test.ts` and `Sidebar.chatSearch.svelte.test.ts`.
- **The rows are the Discussions tile's (owner, 2026-12-09).** The chat list's results draw
  `SearchHitRow` with `tile`: `h-18` row, `rounded-2xl`, `px-3`, the 14-unit avatar slot (the tile's
  `xl` size), `text-sm` title and preview. The results panel is `bg-cn-surface`, opaque, so the list never
  shows through. The universal search page keeps its compact rows. A reading is owed in both themes.
- **Held by:** `providers.test.ts` (people without a DM; never self, an existing DM or a blocked
  account), `chatListSearch.svelte.test.ts` (asked once, short words, failure isolated),
  `Sidebar.chatSearch.svelte.test.ts` (people after the conversations, a tap calls `onAddContact`
  once).
