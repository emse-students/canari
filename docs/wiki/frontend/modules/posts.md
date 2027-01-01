# Posts module

**Routes**: `src/routes/posts/`, `src/routes/post/[postId]/`  
**Components**: `src/lib/components/posts/`

## Responsibilities

- News feed with three tabs: Organisations (renamed from "Associations", 2026-11-10: the tab mixes associations, lists and institutions), Pour toi (ranked) and Campus (since 1.6.9).
- Post creation with rich content: Markdown, image, poll, embedded form.
- Reactions (emoji), comments, post sharing.
- Search: the feed's field is the universal search since 2026-11-26 ([universal-search](../universal-search.md)), whose Posts section is `/api/posts/search` with its two filters.
- Pin/unpin (admin only).
- Report posts (moderation).

## Feed tabs

| Tab (`feed=`) | Content |
|---|---|
| Organisations (`associations`, was "Associations", the default) | What associations publish AND republish - a member's post an association carries is ONE card there, "Republie par X", placed at its latest republication. Chronological, pins on top. An entity followed OUTSIDE the reader's spaces adds nothing here: an entity follow opens no visibility door (`postVisibleToUserSql`), so every entity row the old Suivis showed was already in this tab |
| Pour toi (`foryou`, "Suivis" / `followed` until 1.6.9) | What PEOPLE the reader follows write or repost - an association's or an entity's post a followed person reposted included, with its "X a repartage" header (decision A) - and the suggested posts of people (engagement WP-7), RANKED - [below](#pour-toi---the-ranked-tab-owner-2026-11-10). No pin. The only tab with the "Comptes a suivre" carousel |
| Campus (`all`, "Mon espace" until 1.6.9, "Tout" until 1.6; the identifier is unchanged) | Every post the reader may see through their spaces, campus and formation. Chronological, pins on top, NOTHING inserted between posts (no suggestion, no carousel) |

The three tabs are explained once by the guided hint `hint-feed-tabs` (it replaced the (i) button,
[guided-help](../guided-help.md)). **The feed opens on the last tab the reader opened** (remembered
per device, `settings.preferredPostFeed`; first run = Associations) - unchanged since 2026-09-10, and
a remembered `followed`, like a `?feed=followed` link, now opens Pour toi (`parsePostFeed`).

### The owner's decisions of 2026-11-10

1. **"Mon espace" is renamed Campus.** Campus and Associations stay STRICTLY chronological with pins
   on top - no ranking, nothing interleaved (*"un des problemes de Facebook est de trouver les
   informations"*; *"ca n'a pas de sens dans Campus, parce que tout y est deja"*).
2. **Pour toi replaces Suivis**: what the people the reader follows publish or repost, PLUS the
   suggested posts (WP-7's rules: popular, last 7 days, not followed; the header's meta line reads
   `19 h . Suggestion . Suivre`, "Suggestion" a muted word and "Suivre" a quiet text link - no yellow
   badge, no button, only the "..." on the right, owner 2026-11-10 -
   [engagement](../../engagement.md#wp-2---suivre-everywhere-built)). Suggestions leave Campus
   entirely. **Switching feed tab opens the new list at its top** (`resetPageScroll`, before and after
   the navigation; re-pressing the open tab leaves the scroll alone).
3. **Pour toi is ordered by freshness and popularity**, not by date alone.
4. **Tab order**: Associations (default) / Pour toi / Campus.
5. **The feed opens on the last tab the reader opened** (per device; first run = Associations).
6. **Suggestions in Pour toi have no quota**: ranked by the same score (L13's one-in-eight is gone
   there); the badge and Suivre stay.
7. **Pins lead Associations and Campus only**, never Pour toi.
8. **Pour toi is PEOPLE only**: what followed people write or repost, and suggestions of people -
   an entity's post nobody the reader follows reposted never appears there. Amended by decision A.
9. **Associations** = the associations of the reader's spaces plus the entities they follow outside
   them, chronological, pins on top. Campus unchanged.
10. **CanaReels has no tabs**: its set is every reel the reader may see, ordered by the SAME score as
    Pour toi, with the same `asOf` paging ([reels](reels.md)).
11. **The order inside Pour toi**: a followed person's post placed AFTER the reader's "seen up to"
    date comes first (ranked by score among themselves), then the suggestions (by score), then
    everything else by score. A reader with no date yet keeps the 48 h lead
    (`FOR_YOU_LEAD_HOURS`). **Band 0 is capped at the last 7 days** (`FOR_YOU_BAND_MAX_AGE_DAYS`, owner,
    2026-12-27): after a long absence (holidays) an older unseen post is no longer first, it stays in the
    feed and is ranked normally in the last band. Built 2026-12-27, see decision B below.
12. **The "Comptes a suivre" carousel appears in Pour toi only**, and suggests PEOPLE only (lead's
    decision, reversible: Pour toi shows no entity's post, so an entity card there would offer what
    the tab never shows - `feedSuggestionCards` drops the entities; `me/suggestions` is unchanged).
13. **The product principle above every engagement choice** ([engagement](../../engagement.md#the-product-principle-owner-2026-11-10)).

Two more the same day, after the review of #3299:

- **A. A followed person's repost of an association's or an entity's post IS in Pour toi**, drawn
  with its "X a repartage" header (`repostedBy`). Pour toi = the posts written OR reposted by the
  people the reader follows. `forYouFollowedSql` admits any post a followed person's repost carries
  (`MEMBER_REPOSTED_BY_FOLLOWED_SQL`); the authorship disjunct alone stays personal and
  non-anonymous. Before it, such a repost was in no tab (Associations shows no member repost).
- **B. "Seen up to" (BUILT 2026-12-27, migration 258)**: ONE server-side date per account
  (`user_seen_up_to`, `GET|PUT /api/posts/me/seen-up-to`, epoch ms) syncs the "Nouveau" badge across
  devices, and Pour toi leads with what is really unseen. The write is monotone (`GREATEST`) and
  clamped to the database clock (a wrong device clock cannot hide future posts); the client
  (`lib/posts/seenUpTo.ts`) reads the greater of the device copy and the server date at start, debounces
  a scroll into one PUT sent after a 2 s quiet gap (every advance restarts the wait, so the route's
  30 writes a minute are never approached) and flushes on page hide with `keepalive`; a dropped
  request is healed at the next start, the device copy staying ahead. The first start after the
  update seeds the server from the unscoped legacy `posts_last_seen_ts`, which the FIRST account to
  read it takes and removes (another account on the device never inherits it); the per-account copy
  is `ACCOUNT_KEY.feedSeenUpTo`, swept at sign-out and erasure. The GDPR line is C5
  ([register](../../compliance/register-canari-feed.md)) and the privacy policy. Principle 1 checked:
  one instant per account, never a history, deleted with the account.

### Pour toi - the ranked tab (owner, 2026-11-10)

Server: `apps/social-service/src/posts/for-you-feed.ts` (the design note), `PostsService.listRankedRows`
and `rankWindow`, `republished-feed-sql.ts` `forYouFollowedSql`, `suggested-posts.ts` (`peopleOnly`).
Client: `lib/posts/rankedFeeds.ts` (`nextListPage`), `buildListPostsSearchParams`.

- **The candidates.** A non-anonymous personal post of an account the reader follows (accepted), or
  any post a followed person reposted (WP-F6), an entity's included (decision A) - never an entity's
  post nobody they follow reposted, never what an association republished (both are
  Associations'). Placed at its latest followed repost made by `asOf`, else its publication.
  Plus the suggested posts of people (`suggestedPostIds(..., { peopleOnly: true })`, at most 10).
  Every filter of the other arms applies, on every page: moderation hide, live-reel expiry, the review
  cohort, the block filter, the promo cutoff, the whole visibility predicate.
- **The score, ONE SQL definition** (`forYouScoreSql`): `(1 + engaged) / (age_hours + 2) ^ 1.5`,
  `engaged` being `engagement-sql.ts` `engagedAccountsSql` (THE popularity, WP-7's and WP-10's), the
  age read from `asOf`, never from `now()`. Why: the gravity rule news aggregators use - one line,
  monotone in both terms, no constant learnt from data the estate does not have. A post an hour old
  with nobody engaged (0.19) is above a day-old one with 10 accounts (0.08), itself above a 3-day-old
  one with 20 (0.04): freshness leads, popularity reorders within a day or two.
- **The bands** (`forYouBandSql`, decision 11): 0 - a followed post placed after the reader's seen-up-to date (no date: within 48 h of `asOf`), and never older than 7 days before `asOf` (`FOR_YOU_BAND_MAX_AGE_DAYS`, the one spelling, inside `forYouBandSql`);
  1 - a suggestion; 2 - every other followed post of the window. The score orders each band; the
  placement time then the id break ties, so the order is total.
- **The window.** The followed posts placed within 14 days of `asOf` (at most 200, the most recent -
  `PostsService.rankedWindowMax`, a field so the spec proves the cut with three rows), with the
  suggestions, are RANKED, one row per post (the repost lateral aggregates; a post both followed and
  suggested is the followed one). Below them, **the tail**: the older followed posts, newest first,
  below a fixed boundary (the window's first instant, or its oldest row when the cap cut it) - so a
  reader still scrolls down to everything their follows ever published.
- **Deterministic paging - the snapshot.** A reaction carries no date (`posts.reactions` maps a reader
  to an emoji), so "the engagement as of `asOf`" cannot be read back later, and a ranking recomputed
  for page 2 would repeat or skip posts. So the window is ranked ONCE, at the first page, and kept in
  Redis as a snapshot of ids. **Bounded per reader**: ONE hash per (list, reader)
  (`posts:ranked:v2:<list>:<reader>`, the list naming the feed, the kind, the single-media mode and
  replays), a field per `asOf`, at most the 3 newest kept - trimmed in the same Lua step as the
  write - and the key's 2 h renewed by `EXPIRE` on every read, never a rewrite. The two scripts
  (`RANKED_SNAPSHOT_WRITE_SCRIPT`, `RANKED_SNAPSHOT_READ_SCRIPT`) were run against `redis:7` on
  2026-11-10 (five writes keep the three newest, a read renews the TTL, an absent field is null);
  the specs run them by meaning (`ranked-snapshots.it-fixture.ts`).
- **The pages.** Every row served carries `feedAsOf`, `feedPosition` (its place in the WHOLE list),
  for a suggestion `feedSuggested`, for a tail row `feedCursor`. The client asks the next page as
  `asOf=<feedAsOf>&offset=<last feedPosition + 1>` and, below the window, `&cursor=<last
  feedCursor>` (`rankedFeeds.ts` `nextListPage`), never from the count on screen. **The window's
  slice** reads in two steps: the ids left that still pass every filter (ids only), then the full
  rows of the first `limit` of them, under the same filters again - a row withdrawn between two pages (deleted, hidden, blocked)
  takes no place, and a short page still means the end. **The tail** is a KEYSET below the cursor
  (never an OFFSET, which a withdrawn row would shift), excludes every id of the snapshot (`<> ALL`:
  a post ranked through a repost withdrawn since is not served a second time from the tail), and
  counts only the followed reposts made by `asOf` (`followedRepostLateralSql`'s `asOf`): a repost
  written between two pages neither admits a row nor moves one across the cursor. The feed cache
  key carries `asOf` and `cursor` (`postListCacheKey`).
- **Every failure is an ANSWER, never an empty page** (an empty page reads as "Vous avez tout vu"):
  - `410 RANKING_GONE` - the snapshot a page names is gone (2 h with no page, pushed out by 3 newer
    rankings, or lost by Redis: a TTL key is evictable under `volatile-lru`). The client ranks anew
    (a first page, a new `asOf`), appends only the posts not on screen - a post already drawn stays
    where it is and takes its new place, so the next page starts after it - and logs a warning
    (`Log.w('RANKED', ...)`, `readNextPage`). ONCE per read: a second 410 is thrown and shown as the
    retry line, never an endless re-rank. And the re-rank is always a LIVE ranking: **a ranked first
    page (no `asOf`) is never read from or written to the 30 s list cache** (`listPosts`), since a
    cached one could name a snapshot the trim already pushed out - its snapshot write is the point of
    the request. Later pages are cached under their `asOf` and `cursor`.
  - `503 RANKING_UNAVAILABLE` - Redis did not answer the read, or the write of a FIRST page: a first
    page whose snapshot could not be kept is never served, since its page 2 would have nothing to be
    a slice of. The feed shows "La suite n'a pas pu etre chargee" with a retry (`loadMoreFailed`),
    never the end of the list; the CanaReels viewer keeps its toast.
  - `400 RANKING_PAGE_INVALID` - a later page without `asOf`, a cursor inside the window, or an
    offset past it without a cursor: a client that mixed two shapes of one list. The client pages a
    ranked list by its snapshot (`nextListPage`) and a list with no ranking facts by its offset.
- **Proven on PostgreSQL** by `for-you-feed.integration.spec.ts` (17 cases, 2026-11-10): the order
  against a hand computation; three pages that neither repeat nor skip while a post gains 80
  reactions, a new post appears and a ranked post is hidden; a block between pages; a students-only
  post (a student follower only) and an anonymous one (no follower); the cap and its tail; a served
  tail row withdrawn and a repost written between pages; scenario (a), a repost withdrawn after a
  post ranked through it; a post both reposted and suggested; Redis refusing the read and the write;
  the three 400s; two readers with the same `asOf`; and one walk through `listPosts` itself (the
  feed cache and the decorated rows keep the facts). The client half: `rankedFeeds.test.ts`,
  `allReels.test.ts`, `page.forYou.svelte.test.ts` (the next page asked, the 503 retry, the 410
  re-rank drawing no post twice).
- **What the tail still does not freeze**: a followed repost DELETED between two pages lowers its
  row's placement (Pour toi's placement reads no republication) - an unserved row stays below the
  cursor, a served one may come again and is dropped by the client as already shown
  (`mergeListPage`). A post that gains a followed repost after `asOf` waits for the next ranking.
- **A follow or an unfollow between two pages** does not change the snapshot: the ranked rows are
  re-read under the visibility filters only; the tail reads the follows of the page's own request.

### What the installed clients see (1.6.8 and older)

Nothing changes for them: `feed=followed` (their Suivis) and `feed=all` (their Mon espace) answer
exactly as before (`GET /posts/me/suggested-posts`, which those clients interleaved, was removed
2026-12-23), `feed=reels` without `ranked` is still newest first. The 1.6.9 client's fallback for an estate older than the `rankedFeeds` capability (Pour toi asked as `followed`)
was retired with the 1.12.0 floor ([legacy-compatibility](../../legacy-compatibility.md#entries-1120-retires-the-floor-raise-of-both-estates-2026-12-21)).

**A republication is an association publishing, so the feeds of what associations publish carry it
(user, 2026-10-24).** The Associations and Suivis arms of `listPosts` read `posts."associationId"`
alone, so a member's post the BDE republished (D38b) entered neither, only "Tout" under its own
date. The client filters nothing per tab, so the server's clauses were the whole cause. The clauses
now live in `apps/social-service/src/posts/republished-feed-sql.ts`:

- a row is in Associations when an association published it OR a republication of it COUNTS for
  the reader; in Suivis, when a followed association republished it (never an anonymous post). It
  is an `EXISTS`, never a join, so a post carried twice is still one row;
- it is placed at `GREATEST(publishedAt, latest counted republishedAt)` - pinned posts still first,
  the CanaReels list with no pin;
- a republication COUNTS only when it is by an association the reader sees
  (`associationVisibleToUserSql`, read grants included) - and, in Suivis, one they follow - so a
  republisher the reader cannot see neither admits a post nor moves it.

Visibility of the post itself is untouched (`postVisibleToUserSql` already lets a republisher's
audience read it), and since a member's post can now be in the Associations arm, `blockedAuthorSql`
applies there as in the others. Proven against PostgreSQL by
`republished-feed-sql.integration.spec.ts`. The card still shows the post's own `publishedAt`; only
its place is the repost's. A republication does not move the promo cutoff (it reads `publishedAt`) nor the "new" marker (it compares
`publishedAt`): as built, and final.

Posts are loaded via `GET /api/posts` (social-service), paginated with infinite scroll (`IntersectionObserver`).

The tabs and a clap icon share ONE row (`FeedTabRow`, 2026-10-16): the icon opens the full-screen
reel viewer at the newest reel, and the feed itself is never filtered to reels - the 2026-10-15
filter bar is gone ([reels](reels.md#the-canareels-entry---an-icon-beside-the-tabs-that-opens-the-viewer-user-2026-10-16)).
The publisher's picture, name and link (`PostAuthorAvatar`, `postAuthorName`, `postAuthorHref`)
and the text renderer (`PostMarkdown`) are shared by the card and the reel viewer's overlay.

### Who wrote it: "Anonyme" big, the real author small (2026-10-24)

The user's two decisions, for posts, reels and comments alike:

- **"Republie par X" sits on the time's line** - "2 h . [repost] Republie par BDE" - not on a line
  of its own (`PostHeader`'s `data-post-time-line`, `ReelSlide`'s `data-reel-time-line`; the words
  are `republishedByText`, one implementation). It names ONE republisher and counts the rest
  ("Republie par BDE +2"), and it gives way first: on the card it truncates before the time; in the
  reel overlay, where it shares the author's row, the time line is `contents` so the time is an
  unshrinkable item and the republishers an item of basis 0 - the author name shrinks only once
  they are gone. The repost glyph is `aria-hidden`; the words carry it.
- **An anonymous post or comment is NAMED "Anonyme" for every reader, with the mask avatar.** A
  reader the server sent the author's id to - `authorId` on a post (`viewerSeesWriter`:
  the author, a content moderator, a platform admin), `userId` on a comment (`serveComment`: the
  writer, a content moderator, a platform admin) - also gets ONE small line under the name: a mask
  glyph and the real name linking the profile (`RevealedAuthorLine`, mounted from
  `revealedPostAuthor` / `commentRevealedAuthorId`). "Anonyme" itself links nowhere. In the reel
  overlay that link is a 44 px row (`tall`) - not `tap-target`, whose enlarged box the truncating
  overflow would clip. Everyone else
  sees "Anonyme" alone. An anonymous comment stores no name, so the name is resolved from the id
  (`UserName`, the app's one id-to-name reader); a post's line paints its own name columns first.
  The media viewer's sender (`postAuthorName`) says "Anonyme" too, so it never disagrees with the
  header. This replaced the 2026-09-17 shape (real name and photo, an "Anonyme" badge by the time).
  Component tests per state: `PostHeader.anonymous`, `CommentItem.anonymous`, `CommentsPreview`,
  `ReelSlide`. **Read by tests only; no phone has looked at it.**
- **An association's post names its writer to its moderators the same way (owner, 2026-11-15,
  [decision 11](../../moderation-authority.md)).** The server serves `authorId` on it to whoever
  moderates the post (the platform admin, a BDE whose spaces hold it) and to the writer, nobody
  else (`viewerSeesWriter`). The association stays the name and the avatar, big; the writer is the
  same small line, with a pen instead of the mask (`RevealedAuthorLine`, `under: 'association'`,
  from `revealedPostAuthor`). Test: `PostHeader.anonymous` ("PostHeader association post").
  **Read on both phones and the web on `1.7.0-alpha.8`** ([readings](../../device-verification.md)).

**The row is ONE floating glass pill, not a band (owner, 2026-10-31, iPhone: unequal margins, a grey
band "in the middle of nowhere").** The three tabs are a segmented control inside one `.glass-chrome`
pill (the conversation header's recipe and tokens: `--glass-chrome-*`, nothing new) and the CanaReels
entry is the matching round glass button (the `ui-icon-button` box: 44 px touch, 38 px pointer; the pill follows the same split with `h-11` and `md:pointer-fine:h-9.5`, never a size on the button itself, which `iconButtonScale.test.ts` forbids). The sticky wrapper has NO background and
no horizontal inset, so both edges are the feed column's own gutters and cards scroll under the glass;
it is `pointer-events-none` with its buttons `auto`, so the gaps stay the feed's. The glass is drawn at
every width, unlike the phone-only conversation chrome (`usesGlassChrome`), because on desktop the row
floats over scrolling cards too, and a desktop-only opaque twin would be a second look for one
control. The active tab keeps its amber fill, plus `font-semibold`; chips have the `tap-target` 44 px
hit box on touch. The reveal logic below is unchanged.

**The tab row collapses like Instagram's header (member report, 2026-10-22: the tabs were reachable
only at the very top).** The wrapper in `routes/posts/+page.svelte` is `sticky top-0` in
`.page-scroll-wrap` (the one scroller, at every width, so desktop behaves the same) and slides out
with `-translate-y-full` when `tabsShown` is false: a transform on one boolean, so nothing reflows
and the infinite scroll's position is untouched. The direction is read from that container's
`scrollTop` by `nextScrollDirection` ([`utils/scrollDirection.ts`](../../../../frontend/src/lib/utils/scrollDirection.ts)),
a pure step with an 8 px dead zone measured from where the reader turned; the row is always shown
at the top, and `scrollTop` is clamped to the maximum so a bottom bounce is not an upward scroll.
The handler is passive and logs nothing per event. `motion-reduce` drops the slide, `inert` keeps
the hidden row out of the tab order, and **the row never hides while focus is inside it**
(`focusin`/`focusout` drive `tabsFocused`): `inert` on a focused row would drop that focus to the
body. The direction is **seeded at the container's `scrollTop` at mount**
(`initialScrollDirection(top)`), not at 0, so a page restored mid-scroll does not read its whole
offset as one scroll down and hide the row unasked. **While a search replaces the feed** the row's
content is hidden and the wrapper is neither `sticky` nor padded, so no empty opaque band sits over
the results. Read by code and unit test only: no phone has looked at it (the tab swipe, #1223, is a
horizontal gesture on the same container and is not touched). **Owed ONE iPhone reading** (review,
2026-10-23): the row when the page header unmounts with the keyboard open.

## An anonymous poll stores a tally and no voters (2026-09-30)

A poll can be created **anonymous** (`PollInputDto.anonymous`), fixed at creation like a form's
(`normalizePolls` keeps the STORED value on an edit, so a request cannot flip it either way).
`apps/social-service/src/posts/anonymous-poll.ts` is the whole mechanism:

- **Stored**: `option.votes` is a NUMBER, and `poll.voters` is the list of accounts that voted, with
  no choice attached and **sorted**, so the list is not the order of arrival. `votesByUser` is `{}`.
- **Served**: `servePolls` drops `voters` and adds `voted` for THAT reader. It runs at the two
  points every served post goes through (`shapeListRow`, `toPublicPostFromEntity`), so a
  participant list is never sent to anybody - not the author, not a moderator.
- **The vote goes through the read's gate and the read's shaping** (2026-10-24): the route asks
  `PostsService.assertMayVote` (`assertOpenable`, the gate `getById` uses, with the vote's
  grant-free audience), then answers through `PostsService.serveToReader`, the shaping `getById`
  uses. A poll id the post does not have is a 404 (`posts.controller.vote-response.spec.ts`).
- **Final**: one vote, no change, no retraction. Changing a vote needs the previous choice, which is
  exactly what was not kept. The card therefore does not send an anonymous single-choice vote on the
  tap: it waits for the "Voter" button, as a multiple-choice poll does.

The price, stated: after a reload an anonymous voter sees THAT they voted and the results, but not
which option they picked - the server does not know.

## Who voted: a capped hover, and an info button that opens the full list (2026-10-24)

`PostPolls.svelte` is the ONE poll card, for a post poll and a channel poll (`ChannelPoll` wraps
it), so this is one implementation. The voter list used to be a hover tooltip on the vote count,
reached on a phone only by a long press (hard to hold without voting) and as tall as the voter list
(45 names overflowed the screen).

- **Hover (mouse only)** on the info button shows `POLL_TOOLTIP_MAX_VOTERS` (10) names, then
  "+ N autres personnes" (`post_poll_voters_more`, plural), and its `max-height` follows the room
  above the anchor. A touch pointer never opens it (`pointerType === 'mouse'`).
- **The info button** (Users icon, 44 px) is a SIBLING of the vote button, never a child: the old
  count badge was a `role=button` nested in the vote button and relied on `stopPropagation`. It
  opens `PollVotersSheet.svelte` - `Modal`, so a bottom sheet on a phone and a dialog on desktop,
  with the focus trap, Escape, the back gesture and focus return. The sheet scrolls and, with
  two options or more, switches option through a row of toggle buttons (`aria-pressed`; a `tablist` is reserved by `sectionMenus.test.ts`).
- **Anonymous polls and empty options get no button**: the server sends an anonymous poll no voter
  ids (a tally), and an option with 0 voters has nobody to list. The server is unchanged.
- Helpers (cap, name resolution) are in `posts/pollVoters.ts`.
- **Not verifiable without a phone**: the sheet's height and scroll under the keyboard-aware
  overlay, and that a scroll starting on the info button never votes (it cannot by construction -
  the button has no vote handler - but nothing here ran on the Mi 9T).

## Post creation (EditPostForm.svelte)

- **Editing a reel sends its caption alone** (`EditPostForm`, `isReel(post)`): no media, poll, form or schedule is named and no attachment chip is drawn, because the server answers any of them on a reel with a 400 ([reels](../../services/reels.md)). Ordinary posts keep sending their media.
- Markdown content editor. **A body OR a media entry, and either is enough** - the client's
  `hasContent` and the server's `PostBodyOrMediaConstraint` (`post.dto.ts`, create and edit) say the
  same thing, whitespace counting as no body on both. Until 2026-10-02 the server said
  `@IsNotEmpty()` alone: a captionless photo or video was prepared, encrypted and uploaded, then
  refused with `markdown should not be empty` - read on the Mi 9T while proving CanaReels R2.
- Optional image upload. **A media added on edit goes through the publish queue** (below, [the other
  composers](#the-other-composers-on-the-same-queue)); an edit with nothing to upload is one request.
  **Encrypted like any other media** (per-file CEK, the
  key travelling in the post row) and marked `retentionClass: 'archive'` so the media service's idle
  sweep never takes it - see
  [media-service](../../services/media-retention.md#the-classes).
  This line claimed the opposite until 2026-09-23: *"CEK not used here - public media via
  `POST /api/media/upload/public`"*, a route only `AssociationsService` has ever called. Read
  literally it said a post image was permanent, which is the one thing it was not.
- Optional poll (question + options).
- Optional embedded form (link to an association form).
- Optional scheduling (publish at a future time). A scheduled post is listed at the top of EVERY
  feed tab, to the members who may edit it only (`getScheduledPostsIMayEdit`), because nobody else
  may know it exists before it publishes.
- Publish on behalf of an association (if admin with `MANAGE_ASSO`).

### The composer's layout: full screen, the text taking the height, the actions under the thumb (2026-09-29)

Compared on the Mi 9T with Facebook's and Instagram's composers (the user's decisions C1-C10, and
the stages still open, are in [reels](reels.md#the-chantier-the-comparison-the-ten-decisions-the-build-order-user-2026-09-29)).
What it was: a modal over the feed holding three nested bordered boxes, three titles saying the
same thing, a full-width "Publier en tant que" select, eight Markdown buttons on two rows above an
empty field, four unlabelled icons, and "Publier" ABOVE them. The measurement it was taken from:

| | Facebook | Instagram | Canari before R1 |
| --- | --- | --- | --- |
| Frame | Full screen, one title | Full screen | A modal over the feed, three nested bordered boxes |
| Author | Avatar + name, one line | - | A full-width "PUBLIER EN TANT QUE" select |
| Text area | The whole screen, borderless, no toolbar | - | ~250 px, boxed, behind 8 Markdown buttons on two rows |
| Primary action | "Suivant", bottom right, disabled while empty | "Suivant", top right | "Publier" ABOVE the attachment bar |
| Attachments | Labelled chips + a pinned bottom bar | Gallery grid, camera as the first tile | Four UNLABELLED icons |
| Adding a photo | Full-screen photo grid | same | Android's generic DocumentsUI, because one input's `accept` listed images, video, audio, PDF, Office and zip together - hence Photo/video and Fichier are two inputs now |
| Camera | From the gallery | `+`, or a swipe right from the feed | None |

- **`Modal`'s `phoneFullScreen`**. Below `sm` the panel covers the screen edge to edge and the body
  is handed over unpadded and unscrolled. The overlay already follows the visual viewport, so a
  panel that fills it has its bottom edge on the keyboard: `CreatePostForm` is a scroll region plus
  a footer, and the footer sits on the keyboard with nothing computed. The rules are
  `.modal-phone-full` in `app.css`, which lift the 1rem moat and the `92dvh` cap and move the safe
  areas onto the panel.
- **The author is one line.** The avatar of the chosen identity, and the "who is publishing"
  `<select>` drawn AS the name - its personal option carries the member's own name, not "Profil
  personnel".
- **`PostComposerBar`, shared by the composer and `EditPostForm`.** Row one: labelled chips
  (Photo/vidéo, Ouvrir la caméra, Sondage, Formulaire, Fichier, Programmer). Row two: "Aa",
  a status, and the action. **Markdown stays** (user) and "Aa" swaps row one for the formatting
  row: a pinned bar above the keyboard cannot afford a third row. The field is driven through
  `MarkdownComposerField.format()`, and the toolbar prevents `mousedown` so a tap keeps the caret
  and the keyboard.
- **Two file inputs, because the accept list chooses the chooser** (it was four until 2026-10-11).
  One input taking images, video, audio, PDF, Office and zip is what made Android open its generic
  file browser instead of the photo picker, so photos/videos and documents have one each.
  **There is NO capture input and no system camera (user, 2026-10-11, D-camera).** The ONE camera chip
  ("Ouvrir la camera", not drawn for a fine pointer) opens the in-app CanaReel camera as an overlay
  (`CameraOverlay`, `ReelCapture` with `destination="post"`): a PHOTO taken there comes
  back as a file through `onFiles` and is attached - and retained - as any picked post media, with
  the POST class, never as a reel. **A VIDEO filmed there is a CanaReel since 2026-10-19** (user:
  one camera, one behaviour): it goes to the reel publish step with the composer's text as caption,
  that step says it is deleted after 30 days, and "Garder comme post" hands it back here as an
  ordinary attachment, with the caption and identity as edited there. A new post with a schedule, a
  poll, a form or a linked event keeps the old outcome (a reel carries none of them): its camera
  attaches the video. A video picked from the gallery stays a post, and the post EDITOR's camera
  (`destination="post-edit"`) attaches videos too - an existing post never becomes a reel
  ([reels](reels.md#the-two-ways-into-the-camera-publish-the-same-thing-2026-10-19)). The
  sound-removal button and the gallery shortcut of the reel flow are not offered there. **The post camera asks the lens and the microphone as TWO requests**
  (`postCameraOpener`, PR #1859 review 2026-10-15; one opener per camera session, which does not ask again after a refusal, so a lens flip asks nothing): one combined request made a refused microphone a
  refused camera, so a post took no photo either. A refused microphone leaves a live camera with no
  audio track: every press is a photo, said once ("Micro indisponible : photos uniquement"). A cap
  not yet read (offline) disables only the video, never the photo. **In the iOS app "Photo/video" is
  the native photo library** (`opensNatively` + `pickNatively`, as the chat's "Phototheque"): a file
  input accepting images or videos is answered by WebKit's sheet, whose "Prendre une photo ou une
  video" IS the system camera. The documents input stays an input: no image or video in its accept
  list, so WebKit opens the document picker directly. The Android manifest lost its `<queries>` for `IMAGE_CAPTURE` /
  `VIDEO_CAPTURE` and the FileProvider its `Pictures/` root; `androidCaptureManifest.test.ts` pins
  their ABSENCE. **Every pick ADDS**: each input empties itself after handing its files over, so a
  PDF added after a photo no longer replaces the photo.
- **A picked video shows its first frame** (`PickedMediaPreview`, both forms). Every previewable
  pick used to go into an `<img>`, so a video - gallery or camera - drew a broken image, and an
  audio file did too because `needsThumbIcon` only iconised `'file'`. Only a picture or a video has
  a frame now; everything else is the icon card.
- **The error banner is in the footer**, above the bar, so the keyboard cannot cover it.
- **One caption field, opened from its photo** (user, Mi 9T: *"A-t-on besoin d'un 'Legende
  (opt.)' ?"*). An input under every thumbnail put four empty boxes under a four-photo post. The
  feed prints a caption under its photo, so it stays - behind a `MediaCaptionChip` in the thumbnail's
  corner, which opens ONE `MediaCaptionField` under the strip and turns amber once that photo has a
  caption. The field is keyed by index, so `shiftAfterRemoval` moves it with its photo when an
  earlier one is removed instead of re-pointing it at the next.
- **No chip wears a ring after a tap.** The ring was `focus-within`, and a file input keeps focus
  once its chooser closes, so the last chip tapped kept a halo, cut flat by the scrolling row. It is
  `:focus-visible` now (keyboard focus only), asked of the input through `has-`.
- **Who publishes, and the linked event, are the app's own `Picker`** - a bottom sheet with avatars
  on a phone, a popover on a wide window - never a native `<select>`, which on Android opens the
  system's dialog of bare names (user: *"il ne vaut mieux pas sortir de l'experience de
  l'application"*). The rule is app-wide, in [durable-rules](../../durable-rules-ui-components-and-text.md).
- **So is every date**: the schedule chip, a poll's deadline, a form's opening, an event's start
  and end are `ui/DateTimeField` - a month grid with hour and minute columns, a draft until
  "Valider". The schedule chip's minimum used to be `toISOString().slice(0, 16)`, a UTC time read
  as local, so in Paris it refused the next two hours; it is `toDatetimeLocalValue` now.
- **A video in the feed plays like Instagram's** (user, Mi 9T: *"L'affichage actuel est assez moche
  non ? Je veux un truc joli comme instagram"*). It drew the native controls - Android's grey bar -
  inside a 16:9 box of its own, a "Plein ecran" pill and a download button over it, and a phone's
  vertical clip became a strip between black bands over a grey one. Now `preparePostMedia` records
  a video's `width`/`height` at upload (the on-device encoder's own output since R2,
  [video-preparation](../video-preparation.md)), so `PostContent` reserves the box
  at the clip's own shape; the video is CONTAINED in it (`object-contain`: the WHOLE
  frame at the clip's own ratio, never cropped - user, 2026-10-22, a portrait clip past the
  `--media-max-height` ceiling used to lose its top and bottom). The bands the ceiling leaves on the
  sides are a blurred copy of the clip's own first frame, the picture post's backdrop
  (`BlurredBackdrop`): the feed's player (`VideoPlayer variant="feed"`, `backdrop`) draws the frame it already decoded ONCE into a 48 px canvas
  (`captureVideoFrame`) - no second `<video>`, no second stream, one `drawImage` and a few hundred
  bytes - and until it exists the box is the neutral `bg-cn-surface` under the usual poster. A reel
  goes through the SAME box (`singleMedia`), with a 9:16 fallback when it carries no dimensions. The
  square gallery cell still crops (`videoFit="cover"`, its shape being the point). It plays muted on its own (`VideoPlayer` `feed`, rule in
  [durable-rules](../../durable-rules-ui-components-and-text.md)).
  The download lives in the viewer. A video posted before this carries no dimensions and keeps the
  4:3 box, contained the same way. Measured on the Mi 9T: a 1080 x 2340 clip in a 402 x 567 box,
  playing, looping, silent at every start until its button is pressed, then audible on every video
  at once; the viewer opening PAUSES the feed's video and closing it resumes it - before that rule
  the two played together, sound on both.
- **A segmented video can play before it has finished downloading** (CanaReels R2, reader only):
  `PostMedia` streams it through MSE when its ref is segmented and names its codecs, and reads it
  whole otherwise - every video posted today. The format, the choice and the writer flip it waits on
  are on [media-service](../../services/media-segmented-format.md).
- **No stray logo before a video's first frame** (user, Mi 9T: *"un logo bizarre qui s'affiche avant
  que la video ne charge"*, also on every swipe back to the feed). Filmed at 60 fps it was TWO
  things. The loading placeholder drew a camera icon over media already decrypted in memory, because
  a rebuilt feed waited one frame for its `nearViewport` observer before asking -
  `retainWarmDecryptedMediaBlobUrl` now answers synchronously and deferring only holds a COLD media
  (it exists to spare the network). And the Android WebView draws its own default poster, a large
  grey play button, until a frame is decoded - `object-cover` blew it up to the whole card - so a
  video that plays by itself carries `TRANSPARENT_VIDEO_POSTER` (`utils/videoPoster.ts`), and the
  box's black shows instead. The composer's paused preview keeps no poster: one would hide the
  first frame `#t=0.1` decodes.

## The background publish queue

**An oversized video is prepared BEFORE it is queued** (2026-12-13, [decision](../../decisions/2026-12-13/a-large-video-is-compressed-before-it-is-queued.md)): a video above the raw ceiling is compressed in the composer or the editor (`prepareFilesBeforeQueue`; progress and cancel shown, media frozen meanwhile) and only the prepared bytes plus `media.prepared` reach `enqueuePost`; enqueue failures are classified by type (`enqueueFailure.ts`).

Owner decisions of 2026-11-06 ([backlog](../../backlog.d/slow-and-weak-links.md#p2---sending-several-photos-or-videos-is-slow-on-a-bad-network-and-the-send-stops-when-the-app-goes-to-the-background)):
Publish closes the composer AT ONCE, the send goes on in the background behind a discreet progress
line with a Retry, and the post is never lost. Code: `lib/posts/publishQueue/`.

**The composer only queues.** `CreatePostForm.publishPost` answers every refusal it can from its own
state (`localPublishBlocker`, the attachment cap), mints the post's id (`crypto.randomUUID()`), and
hands the payload plus the RAW files to `enqueuePost`. It closes only once `enqueuePost` resolves,
which means the post and every file were written in ONE IndexedDB transaction; a failed write (a
full disk: `publish_queue_enqueue_storage_full`) keeps the composer and everything in it.

**The durable state** (`publishQueueStore.ts`): one database per account, `CanariDBPublish_<userId>`,
two stores - `posts` (the record: payload, landing feed, one entry per media with its prepared shape,
its open upload session and, once uploaded, its media ref) and `files` (`<postId>/<index>`, the
original bytes, REPLACED by the prepared bytes in the same transaction that records the prepared
shape, so a media is never prepared twice and never uploaded from the wrong bytes). An `update` of a
post the member deleted meanwhile writes nothing and says so, so nothing resurrects. The store
closes itself on `versionchange`, so the device wipe's `deleteDatabase` never blocks. Like the
composer draft, it is not sealed by the device key.

**Whose it is, and how long it stays.** A plain sign-out KEEPS the queue, as it keeps the message
database: the next sign-in of that account resumes it, and no other account can read it (the queue
runs only for the signed-in account, and every request it makes is checked to carry that account's
token). The account's deletion or revocation DELETES it (`accountIndexedDbNames`, review of #3061:
the queued photos are in the clear, and outliving the account was the defect). What that means on a
SHARED BROWSER: a member who signs out with posts still queued leaves those posts and their media on
that browser until they sign in there again or delete their account - the same as their messages.
Deleting the queued post (or letting it publish) before signing out is what removes them. The
composer and comment drafts are per-account keys of the same kind (`ACCOUNT_KEY.postComposerDraft`,
`postCommentDraft`, `workspaceSnapshot`), deleted with the account since the same review.

**The pass** (`publishQueue.ts`, one at a time per account across tabs through `navigator.locks`),
oldest post first, media in order, ONE file at a time:

1. the mute check, before the first byte leaves;
2. per media: prepare (the same `preparePostMedia` as before: the image pipeline, or the video
   transcode under the upload ceiling), record it; then upload it RESUMABLY
   (`MediaService.uploadResumably`, 1 MiB parts, `retentionClass: 'archive'`), the open session
   recorded at each step so a reload or a kill resumes from the server's list of received parts
   (`GET /api/media/upload/session/:id`), never from byte 0; what `writesSegmented` names (a video,
   writer on) goes `segmented-v1`, everything else `single-block` (see
   [media-streaming-upload](../../services/media-streaming-upload.md#routes)
   - the link preview reads only single-block images);
3. `createPost` with the client id, `createSent` written to the record BEFORE the request leaves.
   **The id is the idempotency key**: a create whose answer was lost is sent again with the same id
   and the server answers with the post it already holds
   ([social-service](../../services/social-service-posts.md#a-post-created-twice-is-the-same-post)).
   Then the record and its files are deleted.

**Between every two steps, and before the create, a checkpoint**: the pass stops if the member
paused or deleted the post or signed out, and goes on only if the access token's subject is the
queue's account (`assertAccount`; the upload's own token getter refuses the same way). A token of
another account (a sign-in in another tab) or a session that ended HALTS the pass with nothing
recorded - the post waits for its own account, and is never sent as anybody else. The create and
the withdrawal go through `apiFetch`, whose own guard refuses a token of another account than the
session's (`IdentitySplitError`, also `halt`).

**Nothing is sent to an estate that cannot take it.** A stable reaches both stores before production
deploys, so a new phone build meets the OLD services for days: they drop the client id (a lost
answer then duplicates the post), refuse `single-block` (`400`) and answer the withdrawal `404`.
core-service's `/api/version` carries the capability `publishQueue: true` (the three services are
built from one tag and deployed together, as for `presencePost`), read by `serverPublishQueue()`;
until it is `true` - an older estate, or no answer yet - the pass sends nothing, its rows wait, and
it ENDS rather than climb the retry ladder (re-reading the same local value is no retry). The
`/api/version` answer that turns it `true` starts the next pass (an `$effect` on
`serverPublishQueue()`), so a post never sits out a rung for it.

**A 2xx that is not JSON is an edge answer.** The post API's request helper types it at the throw
(`ApiRefusalError`, `origin: 'edge'`), so a captive portal's `200` page waits instead of stopping
the post on the `SyntaxError` of `json()`.

**What stops it, and what starts it again** (`classifyPublishFailure`, by WHO answered):

| What came back | Verdict | What the queue does |
| --- | --- | --- |
| A transport failure; an EDGE page (the host's proxy, a non-JSON answer) with no refusal cause - from an upload or the post API alike (`ApiRefusalError.origin`, as `MediaUploadError` carries it) | `wait` | waits on the ladder (`PUBLISH_RETRY_LADDER_MS`, 2 s to 60 s), cut short by any wake: a reconnect, `online`, the page visible, the app foreground |
| The APP's `5xx`, `408`, `425`, `429`; a resumable session it lost and could not reopen (`sessionLost`) | `busy` | asked again over the ladder ONCE (a counter no wake resets), then stops with a Retry |
| A `401`; `SessionExpiredError`; a token of another account (`PublishAccountMismatchError`, `TokenAccountChangedError`, `IdentitySplitError`) | `halt` | the pass ends, nothing recorded: the app's auth is the one authority on a 401, the queue never spins on one |
| A `VideoPrepareError` with the `interrupted` fault: the encoder stopped while the app was out of view | `interrupted` | logged at info; the post is KEPT as it was and the pass ends - no ladder; the app back in view (`onAppViewChange` -> `backInView`) prepares it again. Already back in view when the outcome lands, it goes again at once |
| Anything else: moderation, a `4xx`, a `410` (a deleted id), a video that cannot be prepared, a refused media | `failed` | stops the post with its sentence, logged by `console.error`; only Retry, Pause or Delete moves it |

**A post that stopped is left out of the pass, whatever it was doing.** That includes a withdrawal
that was refused: before the review of #3061 the pass picked any `withdrawn` post first, failure or
not, and a `403` or `404` withdrawal was asked 51 times in a few milliseconds and starved the queue.
A refused withdrawal shows as a stopped row with Retry and Delete, each of which asks once more.

Read on the local estate on 2026-11-06: before `busy` existed, a create that kept answering `500`
was asked every minute for ever, and the review of #3061 found the same for media-service's own
`5xx` and a lost session (which re-uploaded every part each time). The ladder is a cadence, never a
correctness bound: what makes a resend safe is the recorded session and the client id.

**What the member can do to a queued post.**

- **Pause** (the cross on a row being worked on): the transfer stops, `paused` is written, the post is
  kept and skipped; "Reprendre" clears it. This replaces the composer's old cancel of a video being
  prepared, which the queue had dropped.
- **Retry** a stopped post.
- **Delete: the post exists NOWHERE afterwards.** `withdrawn` is written and the pass takes the post
  back before forgetting it, in ONE idempotent request whether or not the create left:
  `POST /api/posts/:id/withdraw {mediaIds}` retires the id (a create still on its way is then refused
  `410`), deletes the post if it landed, and deletes the media the queue uploaded for it EXCEPT any a
  live post or comment cites ([social-service](../../services/social-service-posts.md#a-post-created-twice-is-the-same-post)).
  Then every open session is released. The citation check is made on the server because neither the
  client nor media-service can make it: an uploader's own `archive` objects include the media of
  posts already published (an association's among them), and the client route that once deleted
  them by owner and class alone was the review's P2 - a former admin could strip an association's
  images with it. `archive` is exempt from the idle sweep, so an uncited one would otherwise stay
  for ever. **A Delete pressed while the create is on the wire wins**: the create's answer is
  followed by a read of the store, so there is no "published" toast, and the withdrawal takes the
  just-created post down. **A Pause pressed then does not**: a landed post cannot be paused, so it
  is published and its row goes.

**The member's marks are never erased by the runner.** `withdrawn` and `paused` are written by
`PublishQueueStore.mark` alone, in one transaction; every runner write (`update`) takes them from
the STORED record (`runnerWrite`) and hands them back to the runner's copy, so the next checkpoint
sees them. Before the review of #3061, `update` wrote the runner's whole copy, read before the
member acted: a Delete from another tab during an upload's `persist` was erased, and the post was
published. And a SEND failure the runner writes as the member deletes the post is dropped
(`runnerWrite`: a withdrawn post keeps only a `withdraw` failure) - kept, it would have left the
post out of the pass and the Delete would never have run.

**Several tabs.** One tab runs the pass (the Web Lock). Every tab draws the rows from the STORE at
start (`refreshViews`, no lock needed), and the runner broadcasts its rows on a `BroadcastChannel`
(`canari-publish-queue-<userId>`). Only the runner's rows are broadcast: rows read from the store
carry no progress, and a tab's own `refreshViews` used to overwrite the runner's progress in every
other tab. A Retry, Pause or Delete in a tab that is not the runner writes
the store and NUDGES the runner on the same channel: it aborts that post's transfer at once (pause,
delete) or ends its wait (retry) instead of acting at its next rung. A tab still behind its PIN draws nothing: the
queue starts with the session (`globalSession.isLoggedIn`), never before. Read on the local estate on
2026-11-06: a second tab, unlocked, drew the first tab's row at 4 %, its pause stopped the first
tab's transfer at once, and its Resume finished the post from the recorded sessions - one create.

**A video whose encoder the system stopped is kept (1.8.1-alpha.1 reading, iPhone 12).** Home pressed
about 1 s after "Publier", while the take was being prepared: WebKit's hardware encoder session
(VideoToolbox, in the GPU process) was torn down right after `applicationWillResignActive`, the
conversion rejected, and the queue logged `refused at mediaPrepare VideoPrepareError: video: the
encoder failed` - 47 ms BEFORE `[LIFECYCLE] App in background`, which iOS sends at
`didEnterBackground`, about 0.8 s after it resigned. The row said "Failed" with a Retry, which
published the reel once. A leave 2.5 s after the press, or once the encode was done, passed: only
the PREPARE step dies with the view; an upload simply resumes. The fix classifies at the throw, from
facts the page already has, never from the error's text: `prepareVideoForUpload` latches, for the
length of the conversion, whether the app left the view (`watchViewLoss`: the shell's
`canari:active` edge from `willResignActive`, `canari:foreground`, or `visibilitychange` - each
written before the system acts on it, so the cause is never read after its effect), and an encoder
failure with that latch set is the `interrupted` fault, logged at info. The queue keeps the post
(nothing prepared was recorded), ends the pass, and prepares it again on the edge that brings the app
back in view - on iOS `didBecomeActive`, on Android `onResume`, on the web `visibilitychange`. An
encoder failure with the app in view throughout stays `encode`: a failure with its Retry. Android
runs the same code (its shell writes `canari:foreground` from `onPause`/`onResume`); the encoder
dying there with the app has not been observed. **The chat outbox's take is kept the same way:**
`prepareQueuedChatReel` types the fault as `OutboxPrepareInterruptedError` at the throw, and the
outbox holds the take (`holdForView`: drawn `queued`, logged at info, never the `error` park and its
Retry) until `onAppViewChange` says the app is back in view, then prepares it again once; an encoder
failure in view there is `OutboxPrepareError`, parked as a failure. **Two holes closed in review:**
an edge that landed after the pass's last look but before the Web Lock settled set `again` on a pass
that would not look again - `drain` now runs one more pass when it ends with `again` set (a
`backInView`, a resume, a nudge alike); and a foreground edge that comes before the app is in view
(iOS: `willEnterForeground` before `didBecomeActive`) leaves an interrupted post to the view edge
instead of starting an encode doomed to be interrupted again. An `encode` failure's line names the
view facts as they stood (`foreground`, `active`, `visibility`), so a rejection that beat its edge is
named on the reading.

**Backgrounding, without native code.** A native shell emits `canari:foreground` when the app comes
back; the queue then ABORTS the transfer in flight (it was frozen with the webview and its socket is
likely dead) and starts the pass again, which resumes from the server's part list. On the web, a
background tab keeps uploading. A native Android foreground service and an iOS background
`URLSession`, so the send goes on WHILE the app is away, are a later step (the backlog entry): no
native upload exists to build on today (`OutboxRetryWorker` drains MLS text messages through the
Rust context, and the queue's bytes live in the WebView's IndexedDB, which native code cannot read).
iOS behaves as Android: WKWebView's requests stop with the app.

**The screen stays on while a post is worked on (2026-11-24).** A phone whose screen goes to sleep
STOPS the app - the page is `hidden`, `[LIFECYCLE] App in background` - and under battery saver a
stopped app loses the network within seconds: a member who watched a slow CanaReel publish, never
leaving the app, saw it fail four times ([reels](reels.md#publishing-r3-on-c2-and-c3)). The runner's
rows decide (`publishHoldsTheScreen`): a post being prepared, sent or created holds the screen
(`screenAwakeHolder('publish')`: the Screen Wake Lock, the idle timer on iOS). `PublishScreenHold`
asks the platform only when the hold is NEWLY wanted - nothing worked on, then something - and once
on each return to visible while wanted, never once per progress row (a refused lock warns on every
ask, and the runner draws a row per uploaded part). Nothing working - every post waiting, paused,
stopped, or none - releases it, and so does EVERY end of the pass (`passEnded`, from `drain()`'s
`finally`: an emptied queue, a `halt`, an unexpected error, a last post gone with no row drawn
after it) and a sign-out. One line per change (`[PUBLISH-QUEUE] screen held on` / `released`; on a
hidden page `screen wanted on, NOT held`, since nothing is asked until the page is back).

**The CanaReels camera publishes through this queue (2026-11-24).** Its take is queued with
`QueuedMedia.take` - the cap, the removed sound, the trim to the picture, prepared under the encoder
lease - so a resume prepares it the same way. **A take ALSO sent to conversations** carries the chat
take's id (`chatTakeId`, reels-in-chat 15.5): before its session opens, the media's class is decided
once and recorded (`uploadClass`): `reel-pending` when the prepared take is a reel (the only class a
chat hold can be put on), `archive` otherwise. After the upload and BEFORE the create, the chat take
ADOPTS the file and its wait ends (`handOverTake`, `takeHandedOver` written so a resumed pass never
tells it twice; the outbox answers `adopted`, `declined` or `forwarded`, and the line says which);
a post that stops, is paused or deleted, or a sign-out, ends the wait instead, and the take uploads
its own. **A post a chat take waits on goes before older posts** in the pass (until it is handed
over), so a slow post queued earlier never holds the conversations - which means a CanaReel sent
to chats can appear in the feed BEFORE a composer post queued before it; and an estate that does not
serve the queue (`publishQueue` absent from `/api/version`) hands the take over at once, durably,
since no row would move there. A withdrawal names only the `archive` media: media-service refuses
any other class there, and a `reel-pending` file is ended by its 24 h sweep or kept by the chat
hold. **A create delayed past the `reel-pending` window** (a post paused, failed or offline that
long) is refused at the claim with a TYPED `400`, `reel_media_expired` (social-service, only when
every refused file is the author's own pending upload that expired - media-service's `claimReels`
now answers `expired` beside `refused`, read from the object's state or, once the sweep took it,
from its tombstone - a purge BY TIME (`retention_expired`, `reel_expired`) of a pending reel upload keeps the owner and the
class there, built by the one `tombstoneOf`; a delete, a moderation or an erasure keeps neither, so a
moderated file is never "expired" and never uploaded again): the queue clears that media's ref and session and uploads
the same prepared file again (`uploadAgain`), never re-sending the dead reference; any other
refusal stays the failure it is. **On the web with two tabs** the take's wait lives in the outbox
LEADER: a runner tab that is a follower forwards the end of the wait (`outbox_reel_take_end_wait`)
the way it forwards the adoption, and an end following a forwarded adoption is held until the
leader acknowledges that adoption (`outbox_reel_take_adopt_ack`, sent even when the adoption
failed), so the leader never ends the wait before writing the file it was handed.

**What the camera's queue keeps on the device, in the clear.** A CanaReels take queued here sits in
`CanariDBPublish_<userId>` unencrypted - the camera's original bytes, then the prepared file - until
it is published (the record and its files go at the create's success) or the member deletes it in
the progress line. **A sign-out keeps it**, exactly as it keeps a composer post in the same queue
(above): the next sign-in of that account resumes it. The account's deletion or revocation deletes
it (`accountIndexedDbNames`). On a shared browser, a member who signs out with a take still queued
leaves that video on the browser until they sign in again, delete it, or delete their account - the
composer queue's behaviour, unchanged, now also the camera's.

**The composer forgets the media it handed over.** `holdPostComposerMedia([])` is called before
`onPostCreated`: the hold `$effect` would only have run on its next flush, after the parent had
unmounted the composer, so the next open brought the published photos back and a second Publish
posted them again (read on the local estate, 2026-11-06; the test unmounts in `onPostCreated` as the
parent does).

**"Post publie".** When a queued post lands, a discreet in-app toast says so (owner, 2026-11-06,
`publish_queue_published`). It exists only while the app runs: a post published by a pass that ran
after the app came back says so then, and nothing is shown while the app is closed.

**The line** (`PublishQueueBanner.svelte`, in the root layout's banner column under the offline
banner): one row per queued post, the media being worked on 1-based, its percentage, a progress bar
over the whole post, a pause cross while it is worked on, and Resume or Retry plus Delete on a
paused, waiting or stopped post. The feed refreshes when a queued
post is published (`onPostPublished`), and a toast says so.

**Release order, and why it holds by itself.** core-service, media-service and social-service (with
migration 135) ship from one tag and are deployed together; the client waits for their
`publishQueue` capability, so a client older than the estate is harmless and a client newer than
the estate sends nothing until the estate catches up. An older media-service refuses a
`single-block` session (`400`) and has no `internal/own-archive-delete`; an older social-service
strips the `id` (a duplicate on a lost answer) and has no withdrawal.

### What a post sends, measured (2026-11-06, local estate, desktop Chrome)

Synthetic inputs standing in for a phone's: a 4032x3024 JPEG at 3.78 MB (the size of a 12 MP phone
photo) and a 16 s 1080p H.264 video at 16 Mb/s (45.5 MB). Read from the queue's own log lines
(`prepared: ... in N ms`, `uploaded ... in N ms`) and the network panel. A desktop CPU: a phone's
prepare times are owed (the Mi 9T reading of the backlog entry).

| Media | In | Prepared (what is encrypted and sent) | Prepare | Requests | Upload, no throttle | Upload, Slow 3G (400 ms RTT, 50 kB/s) |
| --- | --- | --- | --- | --- | --- | --- |
| Photo | JPEG 3.78 MB | WebP 2048 px q0.92, **436 KB** (8.7x smaller) | 370-670 ms (1 s once, under a reload) | 3: open, 1 part, complete | 100-140 ms | **~10 s** |
| Video | MP4 45.5 MB | MP4 720p ~2.5 Mb/s target, **2.83 MB** (16x) | 1.6-2.1 s (WebCodecs) | 5: open, 3 parts, complete | 0.8 s | **~57 s** of transfer |

What follows from it:

- **The bytes are already the prepared ones**: a photo leaves at ~11 % of its size and a video at
  ~6 %. On a weak link the time is the uplink, ~10 s per photo at 50 kB/s - which no client work
  can hide, only shrink.
- **The session costs two round trips per photo** (open and complete around the single part):
  ~0.8 s on a 400 ms RTT link against ~9 s of body, about 9 %. It buys resume and the one-by-one
  order; kept.
- **Encryption is not a cost worth chasing**: AES-GCM of 436 KB or 2.8 MB is inside the upload
  figures above, which are dominated by the network even unthrottled.

**The photo row above is the state BEFORE #3064**: a post photo has left at 1600 px, quality 0.85
since 2026-11-06 (`IMAGE_COMPRESS_PRESETS.post`), not at 2048 px / 0.92. What is left to decide is
whether to go lower, and the owner chose to MEASURE first (2026-12-28), then KEPT the shipped setting ("Garder le réglage actuel", 2026-12-28): `bun
tools/photo-quality-measure/measure.mjs <dir>` runs the real `compressImage` on one synthetic
4032x3024 input at 2048/0.92, 2048/0.85, 1600/0.92 and the shipped setting, and saves each image
for a side-by-side look ([README](../../../../tools/photo-quality-measure/README.md)). Run of
2026-12-28 (input 3.36 MB, row 1 weighing about what the wiki measured): **419 KB**, **182 KB**,
**160 KB**, shipped 1600/0.85 **101 KB**. A synthetic picture ranks the settings; it is not a
real photo's size. No quality was changed.

**Reductions, status:**

1. **Photo quality / size**: measured as above; DECIDED 2026-12-28: the shipped 1600 px / 0.85 (101 KB) stays, the lighter-than-baseline options being heavier (160 and 182 KB).
2. **BUILT (2026-12-28): media N+1 is prepared while media N uploads.** In `process`, once the
   upload of media i is about to start, `startAhead` prepares media i+1 (read, resize or encode,
   placeholder) under the pass's abort, with no store write and no progress line (the row belongs
   to the upload). The loop takes that result at i+1 and records it as it always did, so the
   durable-state rules, the one-by-one upload order, Pause, Retry and Delete are unchanged. Memory
   is bounded to ONE prepared-ahead media. A failure of the ahead preparation is kept and thrown
   when its turn comes, at stage `mediaPrepare`, through the one classification path; Pause,
   Delete, a failed upload or the end of the pass abort it and drop its result (log:
   `prepared-ahead media N discarded`). Saves the prepare time of every media but the first.
3. **A feed thumbnail** (WP-W7 of the weak-network page): the feed would download a small preview,
   not the 2048 px image. Sending side unchanged.

### The other composers on the same queue

An EDIT that adds media and a COMMENT with a picture are the two other writes a member waited on while
their files went up. Both now go through THE SAME pass, durable store, Pause, Retry and Delete as a
post - one queue, one runner, three kinds of record (`QueuedPost.kind`: absent = a new post,
`'edit'`, `'comment'`; `publishQueueStore.ts`). The composers are thin callers
(`publishQueue/queueWrites.ts`: `queueEdit`, `queueComment`; the post composer builds its own
record). What differs by kind is ONE module, `publishQueue/queuedWrite.ts`, and the pass never
branches on a kind anywhere else:

| | new post | edit that adds media | comment with a picture |
| --- | --- | --- | --- |
| record id | the post's id | its own, sent as the PATCH's `editId` | the comment's id |
| media prepared by | the queue (post preset) | the queue (post preset, as the editor did) | **the composer** (`IMAGE_COMPRESS_PRESETS.comment`, recorded as `prepared`, so the queue never prepares it again) |
| ends with | `POST /api/posts` under the id | ONE `PATCH /api/posts/:id` carrying `keep` (the media the post held, in order) then the new refs | `POST /api/posts/:id/comments` under the client `id`, the picture cut to the fields the comment route takes (`commentMediaOf`) |
| a resend of a lost answer | the id | the `editId`: the server answers the post it holds, an edit is never applied twice | the id: the server answers the comment it holds, no second notification |
| Delete | `withdraw` (id retired, post deleted if landed, uncited media deleted) | `POST /api/posts/:id/edits/:editId/withdraw`: the server answers whether the edit LANDED; only if not are the uncited uploads deleted | `POST /api/posts/:id/comments/:cid/withdraw` (id retired, comment deleted if landed, uncited media deleted) |
| waits for | `publishQueue` | `publishQueue` and `queuedWrites` | `publishQueue` and `queuedWrites` |
| told on landing | a toast; the page reads its feed again | a toast; `publishPostEdited` -> every card showing the post (`postEdit.ts`) | no toast; `publishPostComments` (`commentBus.ts`) -> every thread showing the post |

[Server side](../../services/social-service-posts.md#a-queued-comment-or-edit-is-the-same-write-twice):
the claim tables (`comment_client_ids`, `queued_edit_ids`, migration 199), the two withdraw routes
above. **A queued write's Delete answered with a BARE `404`** (no refusal code - the server's own
handlers never answer a 404 on these routes - so a rolled-back estate whose cached `queuedWrites` is
still `true`) is the capability gone, and the outcome is UNKNOWN, not "not landed": logged at error
level, `/api/version` asked again (`onQueuedWritesAbsent`), and for an edit DECIDED by re-reading the
post (`readPost`: it landed when the post holds the edit's text and every media it uploaded; the older
server ignores the edit id and applies the PATCH). A comment's cannot be decided (the older server
dropped its id) and is read as not landed, said at error level. A 404 that carries a code is the
server's answer about its target, not a missing route. **Every edit names what it started
from** (`base`: the text and the media ids), the direct one too, and a `409 POST_EDIT_STALE` is a
FINAL refusal (no Retry). **Release order**: `/api/version` carries `queuedWrites: true` (`serverQueuedWrites()`), and
the pass sends an edit or a comment only once the estate says so, per post (`queuedWriteReady`) - a
new post goes on while they wait, and each capability's answer wakes the pass
(`publishQueue.svelte.ts`, one `whenBecomesTrue` per capability). A store build that meets an older
estate queues, shows "En attente du réseau", and sends nothing.

**A comment of text is the same record with no media (2026-12-08).** A comment tapped while the device
is offline (`connectivity.isOffline`, read BEFORE any request), or whose request got NO ANSWER (a
`TransportFailureError`, by type; a refusal is an answer and is told as before), was rolled back and
its text handed back to the box. `PostCommentThread.add` now mints the comment's client id before
anything leaves, sends it in the request, and on either of those two facts hands the comment to
`queueComment` under THE SAME id (`media: []`), so a request that landed and lost its answer is not
doubled (`comment-client-id.ts`). No row is drawn for a queued comment - the provisional row and its
count are taken off - the banner is its progress line and the comment arrives, under its id, through
`publishPostComments` when the queue lands it, exactly as a comment with a picture does. A device that
cannot hold the record says why and hands the text back. It is gated by `serverQueuedWrites()`: an
estate that does not store the id keeps the old behaviour (no id sent, rolled back and told), since an
older server would drop it and double a replay. **Since 1.11.1** the like, the edit and the delete of a comment are owed writes too
([the comment writes, owed since 1.11.1](../../offline-comment-writes-and-saved-copies.md)).

**An edit with nothing to upload is NOT queued.** It is one small request, sent and answered in the
editor (nothing to defer, so no second path: `EditPostForm.submitEdit`). The editor closes through
`onQueued` once the edit and its files are on the device; the card keeps the OLD content until the
queue lands the edit, then takes the server's answer (`PostCard.applyEdited`, the same code as an
inline save). **A second edit of a post whose edit is still queued is refused** (`hasQueuedEdit`,
the banner's line carries `kind` and `postId`): it would be built on the media list the first one
was built on and could drop its media. A card in ANOTHER tab of the same account is not told (the
runner tab's surfaces are): it shows the edit at its next read.

**A Delete pressed while the PATCH is on the wire has ONE answer.** The PATCH carries the record's id
as `editId` and the server claims it, holding the claim row for the whole edit; the Delete asks
`POST /api/posts/:id/edits/:editId/withdraw`, which waits for an edit in flight and answers
`landed`. Landed: nothing is discarded, the card takes the post as the server holds it
(`onEditLanded` -> `announcePublished` with its own sentence, "Vos modifications étaient déjà
enregistrées"), never "cancelled". Not landed: it never will (a PATCH of a retired id is a 410) and the
uploaded media no live row cites are deleted - so the post can never cite a blob the Delete removed.
([the order](../../services/social-service-posts.md#a-queued-comment-or-edit-is-the-same-write-twice).)
**A stale edit is refused, not applied**: the PATCH names what it started from (`base`: the text and the
media ids), and a post that changed since answers `409 POST_EDIT_STALE`, said as "ce post a changé
depuis vos modifications" (`publish_queue_edit_stale`), the member Deletes the line and edits again.

**DIRECT WHILE THE ESTATE DOES NOT SERVE `queuedWrites` (decided, 2026-12-06).** A tester build reaches
phones before production deploys the routes, and a queued edit or comment would sit "en attente" for
ever. So the editor and the comment thread choose by what `/api/version` says, and log the choice
(`serverQueuedWrites() === true`: the queue; anything else, `false` or not known yet: the composer
uploads itself and sends one request, as it always did - `EditPostForm.uploadNewFilesDirect`,
`uploadCommentPicture`). This is capability gating, decided before anything is sent, never a fallback
after a failure; the direct code goes the day every estate advertises the capability.

**An estate whose capability is not KNOWN counts as absent** (a cold install that never was online): `serverQueuedWrites()` is not `true`, so a text comment is sent live with no client id and, with no answer, handed back as before - the queue path opens only on a served `queuedWrites`. A comment tapped offline empties its box only once the queue holds it.

**The comment's picture is prepared where the member sees it.** `CommentComposer` still compresses
at pick time (a failure is said beside the box with a Retry that re-prepares the same file), but
uploads NOTHING: it hands a `PreparedPicture` to `onSubmit`, and `PostCommentThread.send` queues it
(`addWithPicture`; on an estate without `queuedWrites` it uploads the picture there and adds the
comment carrying it) - **no row is drawn before the server holds the comment** (the banner is the
progress line), `clear()` runs once the comment is on the device, and a send that did not go keeps
the picture (it was never uploaded). A comment with no picture is unchanged: shown at once under a
local id, sent at once. Before this the composer uploaded the picture the moment it was picked
(`encryptAndUpload`, the chunk route, no resume) and the send waited on it.

**Chat media do NOT join this queue (decided, 2026-12-06; the reason is the entry's).** A chat
attachment is one row of the chat outbox that owns BOTH the upload and the message, per-conversation
lanes keep a conversation in order (an entry that retries holds its successors), the MLS sealing
happens at send time inside the lane, and the receiver deduplicates on the inner message id. This
queue is account-wide, ordered by when each write was pressed, and its writes end in an HTTP request
that is idempotent by id; folding chat in would split ONE message's state across two durable
queues, with a hand-over between them - exactly the chat-take adoption the reel path needed
(`chatTakeId`, `adoptPublishedUpload`), at the price of a retention class and a failure model each
queue would then have to share. The honest extension is the other way: widen the chat outbox's own
resumable path (RC-5, today a reel's) to photos and videos, inside the outbox. That is a backlog
entry of its own.

### A post edit and a post delete are owed writes (1.12.6)

Both ride the durable owed-writes base (`utils/chat/owedWrites.ts`), the path the reactions, votes and
comment writes already take: `posts/postChangeWritesOwed.ts` (charter 2: what the member typed is never lost).

- **Delete** (`post-delete`, target the post id): the tap is confirmed (`postDeletion.ts`), then owed and
  attempted at once. With no network it is kept; the card goes off the list at once (and again after a
  kill: `PostCard` takes a card off whose delete is owed) and the delete is sent at the reconnect. A post
  already gone answers 404, a SETTLED delete, so a replay lands once. Taking a delete forgets what was owed for
  the post (an edit, a reaction, a vote). A server refusal (403) is told by the handler and the post stays.
- **Edit** (`post-edit`, latest wins per post): only an edit that adds NO new file is owed; a file is a blob and
  rides the publish queue. The whole edit travels with `base` (what it started from): the server answers
  `POST_EDIT_STALE` (409) for a post that changed meanwhile, so an offline edit never overwrites a newer one.
  A live form that is refused stays open on the text with the server's reason; a refusal at a replay is a toast
  carrying the typed text. While owed, the card shows the new text and media over the served copy
  (`applyOwedEditToPost`) and, offline, says the edit is kept. The answer reaches every card on the post bus
  (`postEdit.ts`), as a queued edit's does.

Same pattern for the profile bio (`profile/profileBioWritesOwed.ts`; `updateMyProfile` now throws a typed
`ApiRefusalError`, so a 400 is a verdict and a 503 is not).

## The header's Publish and search are commands, stripped BEFORE they act (2026-10-28)

The phone's app header reaches the feed with a link: `/posts?compose=1` (Publish). The feed strips the parameter with a `goto(..., { replace: true })`, so no
history entry carries it, and only then opens the composer. (`?search=1` and `?q=` were commands of the same kind until 2026-12-08; the search is the `/search` page now and `+page.ts` forwards both to it, [universal-search](../universal-search.md).)

The order is the whole fix. The strip is a navigation, and the root layout's `beforeNavigate`
closes every open overlay first (`drainHistoryOverlayStack`). Kit 2 kept the arriving navigation
open through `await commit_promise; await tick(); await tick();`, and `_before_navigate` skips every
callback while one is open, so a strip fired by the arriving page ran no hook and drained nothing.
Kit 3 ends the navigation as soon as the page has settled (`finish_navigation`), so the strip runs
the hooks. Since #2613 a composer opened in the same tick was therefore closed as it opened. A
replace issued while an overlay's own history entry is under the pointer would also overwrite that
entry: a second reason to strip first.

Whether the strip landed is read off the page, never off the error. Kit rejects an overtaken
navigation with an untyped `Error('navigation aborted')`. A strip overtaken by another navigation
drops the command with an info line, and only a strip that failed on the feed itself is logged as
an error.

On the Mi 9T the sequence was read over CDP: the overlay pushed at 130 ms, the dialog mounted at
134, unmounted at 164 with no popstate, and the router's replace at 180, which also overwrote the
overlay's own history entry. No Live chip could be reached, so LIVE-WEB-2 and LIVE-STALL-1 could
not run. The search field is not an overlay and was never closed.

`page.feedCommand.svelte.test.ts` mounts the route with a `goto` double in kit 3's order (a
microtask, the drain, the new URL). It fails on the old order. It cannot see the real router or
the WebView's history: the phone reading is what proves the router keeps that order. The drain now
logs how many overlays a navigation closes, which was silent.

## Key components

| Component | Role |
|---|---|
| `posts/+page.svelte` | Feed page with tabs, the universal search ([universal-search](../universal-search.md)), infinite scroll |
| `posts/[postId]/+page.svelte` | Single post detail page |
| `CreatePostForm.svelte` / `EditPostForm.svelte` | Create / edit a post (markdown, media, poll, form, schedule) |
| `PostComposerBar.svelte` | The shared bottom bar: attachment chips, the formatting row, the action |
| `PostCard.svelte` | Post card in the feed |
| `PostReactions.svelte` | Emoji reaction bar |
| `PostComments.svelte` | Comment thread + composer (text, mentions, image/GIF) |

### Why the feed reads `postsOverride` OUTSIDE the `{#await}`

`load` returns `posts: listPosts(...)` **unawaited** - a streamed promise, so the page renders while
it is still in flight. The consequence is a Svelte semantic worth knowing before writing any
`{#await}` over route data: **a promise that has REJECTED stays rejected, so the `{#await}` sits in
`{:catch}` for the life of the component.** Nothing re-enters `{:then}`; only a new promise does,
which in practice means a remount.

That is what made the feed's "Réessayer" dead. `refreshPosts()` writes `postsOverride`, and the
template read it only as `postsOverride ?? initialPosts` **inside `{:then}`** - unreachable exactly
when the retry mattered. Measured on device: the retry's own fetch returned `200` in 326 ms and the
error screen stayed up with zero cards. Leaving the page and coming back worked, which is why the
whole thing read as a network problem (it was not - `/api/version` and `/api/posts` both answered
200 from the same WebView at the time).

So the list rendering lives in a `feedList` snippet consulted **before** the await:

```svelte
{#if postsOverride}{@render feedList(postsOverride)}
{:else}{#await data.posts} … {:then initial}{@render feedList(initial)} {:catch} … {/await}{/if}
```

The generalisation, which applies to every retry in the app: **state a retry writes must be read
from outside the thing that failed.** A retry whose result is only consulted on the success path of
the failed attempt cannot work by construction.

**This class is not unit-testable here** - the defect is purely *where* the template reads its
state, and the repo has no component-rendering setup.
`tools/cross-client-harness/check-feed-retry.mjs` covers it, injecting a one-shot `/api/posts`
failure and asserting the retry both fetches and renders. Verified on device: the error screen and
its button are gone and two cards are back, against a build where the same injection left the error
screen up after a `200`.

## Who sees which control: three served booleans, never `authorId`

`PostOverlayControls` draws every gate from a boolean the SERVER answered for this reader -
`canManage` (pencil, bin), `canPin`, `canReport` - and derives none of them. It cannot: an
association post is served with its `authorId` removed, so the comparison the card used to make
(`authorId === currentUserId`) was against a field that is absent precisely on the posts an
association's officers manage - nobody but a platform admin could edit them, and the absence of a
button raises nothing anywhere. Nothing in a post says whether its reader moderates the feed either,
which is why the pin followed `isGlobalAdmin` and a BDE `MODERATE` holder never saw it.

**Three fields rather than one, because the three controls do not share a rule**: a moderator edits,
deletes and pins what it did not publish and may still report it; an association's officer edits and
deletes its own, pins nothing, and has nobody to report itself to. The tiers and the predicates
behind them are on
[association-permissions](../../association-permissions.md#a-right-the-client-cannot-compute-the-capabilities-served-on-a-post).

Consequence for any new post surface: it must fetch its posts through an endpoint that carries the
viewer (`GET /api/posts`, `/api/posts/search`, `/api/posts/:id` all do), or every card it renders
will be read-only. And a response that merges into a card - `onPostSaved` does exactly that - has to
carry the three too, or saving an edit removes the control that started it.

**What a "no bin on my own post" report has already been read against (user, 2026-09-17, a post
published as an association, on prod).** `createPost` used to stamp its response with
`isGlobalAdmin: false`, so a global admin posting as an association got its own post back
`canManage: false` - fixed. But `CreatePostForm` discards that response and refetches the feed, so
that defect was invisible to this client. Ruled out by reading: the feed passes the real admin flag
and stamps every row through `shapeListRow`; `getById` passes its own; the feed cache is keyed per
reader; `PostCard` reads `canManage` straight from the response; and `viewerIsPublisher` resolves an
association post through `POST_AS_ASSO` for creation and management alike. What would settle the
report is the post itself: whether its publisher held `POST_AS_ASSO` on that association, or reached
the composer through the global-admin route alone.

## Asking the author of a personal post (D38b, 2026-10-19)

A personal post is carried by an association only with its author's consent; the decision, the
refusals and the proof are on
[profiles-and-access](../../republication-and-proposals.md#a-personal-post-republished-with-its-authors-consent-d38b).
On the card, three served fields:

- `canRequestRepublication` draws "Demander à republier", which opens
  `RepublishDialog` in `request` mode (`personalRequestCandidates`).
- `republicationRequests` draws "Demande envoyee au nom de X" under the header and "Annuler la
  demande de X" in the menu (`withdrawProposal`).
- `canUnrepublishAs` lists EVERY republisher for the post's author, who may withdraw any of them.

A refused request is read by its typed `code` (`personalRequestRefusalMessage`), never its message.
The author answers in `/notifications/requests`, reached from the notification, its push
(`fr.emse.canari://republication-requests`) and a link on `/notifications` while one waits.

## The bell re-checks the post (review of #2965, 2026-11-03)

A bell row about a post is shown only while its recipient still SEES that post: `bellRowShownSql`
(`post-notifications.service.ts`) re-checks `postVisibleToViewerSql` for every type in
`POST_BOUND_NOTIFICATION_TYPES`, so a withdrawn republication, a member who left, an archived
carrier or a hidden post takes the row out on the next read. A push already delivered to a device
cannot be recalled. A row bound to something else is re-asked against THAT, below.

### The bell re-checks what a row points at (audit of 2026-11-14)

**The rule: a bell row is served while the predicate of the thing it names still admits its
reader** - a post's rows above, and every other kind the same way, in the same statement. Until
2026-11-14 a row naming no post was re-asked against nothing, so an event's title or a form's
title outlived its reader's right to it for the row's whole 90-day life.

`BELL_ROW_GATE` (`apps/social-service/src/posts/bell-row-gates.ts`) gives EVERY kind its gate and is
exhaustive over `NotificationType`, so a new kind does not compile until it says what its row is
re-asked against; `bell-row-gates.spec.ts` holds it to `POST_BOUND_NOTIFICATION_TYPES`. The
target-bound kinds become one `CASE` over the row's type (`targetBoundRowShownSql`), spliced into
`bellRowShownSql`: each row runs its own kind's correlated subquery, on about one page of rows (the
plan above, unchanged; asserted again by `bell-target-rows.integration.spec.ts`).

| Kind | What `postId` names | Shown while |
| --- | --- | --- |
| `repost_proposed`, `coorganise_proposed` | the receiving association | the reader holds `POST_AS_ASSO` there (who `holdersOf` told) |
| `event_validated`, `event_updated`, `event_deleted`, `event_rejected` | the organiser | the reader holds `PROPOSE_EVENT` there |
| `event_proposed` | the organiser | the reader holds the BDE agenda right over it (`holdsBdeAgendaRightOverSql`), or is a platform admin; a row that REPLACED its reader's party notice (`meta.toldAsParty`) also while they are a party as `event_pending` (see below) |
| `event_pending` | the organiser | `PROPOSE_EVENT` in the organiser, or in an ACCEPTED co-organiser of `meta.eventId` (written since 2026-11-14; an older row names no event, and only the organiser's holders keep it) |
| `event_pending_coorganiser` | the organiser | `meta.audience = 'validators'`: as `event_proposed`; otherwise as `event_pending` |
| `event_coorganiser_accepted` | the organiser | as `event_pending` (a partner accepted an event still pending; floor `1.8.2`) |
| `event_open` | the event | the event is validated, its organiser not archived, and `eventVisibleToViewerSql` admits the reader - the VIEWER predicate, which counts read grants and an institution's reach, while the writer chose followers with the plain user predicate (a read grant never notifies). So a row once written stays while its reader can still see the event by ANY read door; the gate does not re-ask the follow (unfollowing keeps the row) |
| `booking_open` | the booking space | the space is listed, has no audience (L25), its association is not archived and is visible to the reader (`associationVisibleToViewerSql`, `listedSpaces`' predicate) - the VIEWER predicate, read grants counted, as `event_open`, and the follow is not re-asked either |
| `form_paid_over_capacity` | the form | the reader owns the form or holds `MANAGE_FORMS` in its association |
| `lydia_payments_*`, `delegation_*` | the association | the reader holds `MANAGE_PAYOUT_ACCOUNT`, resp. `MANAGE_PRODUCTS`, there |
| `admin_profile_correction` | the correction request (core's `profile_correction_requests`) | the reader is a global admin (`users.admin`) AND the request is still `pending` - so it leaves EVERY admin's bell when one applies or refuses it ([admin](admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18)) |
| `admin_report` | the report that announced its subject | the reader is a global admin or holds `MODERATE` in some association (one scalar on the `userId` index; the scope chose the reader at the announce and is not re-asked, [admin](admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18)) AND a report about the same subject (`contentType`, `contentId`) still waits that this notice answers for - not one filed after the subject's next `admin_report` (`reportNoticeOwedSql`) |
| `community_nickname_report` | the report that announced a nickname to its community | the reader still moderates that community and it is not their own case (`communityModeratesNicknameReportSql`, owner 2026-12-01) AND the notice is owed as above, against the subject's next `community_nickname_report` |
| `admin_alumni_duplicate` | the duplicate's MiConnect uuid (core's `alumni_duplicate_flags`) | the reader is a global admin AND the duplicate is flagged, not resolved, and no non-cancelled `alumni_merges` row names it (`alumniDuplicatePendingSql`) - so it leaves EVERY admin's bell when one marks it for a merge ([admin](admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18)) |
| `admin_lydia_credential_refused` | the association (a Business key) or the Provider kind (`provider_public`) whose check turned refused; `meta.subject` names the vendor token or the kind | the reader is a global admin AND that credential's last check is STILL `refused` (`lydia_business_key_status` / `lydia_platform_credentials`) - a key replaced or a check that passes takes it off every bell. Written once per TRANSITION to refused, in the transaction that records the verdict (`LydiaCredentialsService.recordProviderCheck` / `recordBusinessCheck`, under an advisory lock of the credential), never again for a daily check that finds it refused still; a recovery then a new refusal tells again. Bell only, no push, floor `1.12.3` ([decision](../../decisions/2026-12-23/lydia-credentials-in-platform-admin.md)) |
| post-bound kinds | a post | the section above |
| `birthday` | - | `birthdayRowShownSql` |
| `form_reminder`, `form_cash_expiring` (the reader's own cash answer), `booking_*` (the reader's own place), `profile_correction_*`, `follow_*`, `lydia_refund_issued`, `lydia_cashier_added`, `lydia_responsable_handed_over`, `live_cut`/`_suspended`/`_withdrawn` | - | always: about the reader's own account, booking, payment or live (a fixed sentence for `form_reminder`); a follow request withdrawn deletes its row |

A role is read through the reader's OWN membership row - the member tier the writers chose the
recipients with - so a row is shown exactly while its reader would be told again. A row that fails
is not served, so it is not counted unread either (the count is the served page's); it is not
deleted by the read and goes with the 90-day sweep, as a post-bound row. Rows are SERVED by this
statement alone. The other reads of `post_notifications` serve nothing of their own: the campus-trend
writer's dedupe (`campus-trend.ts`, "has this reader already had a row for this post"), and the two
post-read passes of `getNotifications` - `resolveTrendLikedBy` and `repostProposalTextWithheldSql` -
which only narrow rows this statement already admitted; the mark-read routes write `read`.

**A validator told in place of their party notice keeps that row by EITHER right, and reads it as
the party notice once only the party right is left** (decided 2026-11-14). `announceEventReopened`
reads the event's parties ONCE (`eventPartyIds`), writes the validators' notice, then the parties'
notice to the parties it did not reach - so someone who both validates and holds `PROPOSE_EVENT` in
the organiser or an accepted co-organiser gets the validators' row only. The writer KNOWS which
validators those are, and records it on their row: `meta.toldAsParty` (written apart from the other
validators' rows, same notice), with `meta.eventId` on every reopening's validators' notice, a date
move's included.

- The gate (`validatorRowSql`): the validator's right, OR `toldAsParty` AND the party's right
  (`eventPartySql`: the organiser, or a co-organiser of `meta.eventId`). A first proposal, or a
  reopening row that replaced nothing, follows the validator's right alone - so a validator who
  loses the right while holding `PROPOSE_EVENT` somewhere is not kept a row they were never sent as a
  party. A row written before the flag carries none, and fails closed the same way.
- The link: a validators' row opens the validation queue (`/admin/agenda`), which a non-validator is
  turned away from. So a `toldAsParty` row whose reader no longer validates
  (`validatorRowServedAsPartySql`, one statement per page in `getNotifications`) is SERVED as the
  party notice it replaced - type `EVENT_REOPEN_NOTIFICATION_TYPE[meta.reason]`, meta
  `{reason, eventId}`, no `audience` - which every client, an old build included, opens on the
  agenda.

**Decided by the lead, 2026-11-14, reversible (owner's absence delegation):**

- a row that fails its gate is HIDDEN, never deleted: it returns with the right, and only the 90-day
  sweep removes it;
- an `event_pending` row written before `meta.eventId` names no event, so a partner association's
  members lose it (fail closed); the organiser's holders keep it;
- a validators' row keeps its party arm only when the writer recorded that it replaced a party
  notice (`meta.toldAsParty`); every other validators' row, older ones included, follows the
  validator's right alone (fail closed);
- `event_open` and `booking_open` rows stay while the reader can still see the target by ANY read
  door, read grants and an institution's reach included, and do not re-check the follow.

A mention is held to the read's rule when it is WRITTEN, since #2947: only who may open the post
(`mentionRecipientsOf`, the read's gate), a post's mentions told by `PostAnnounceScheduler` alone
under its one-shot claim, so a scheduled post tells nobody before its time.

**The cost, and the query shape.** The check is a correlated subquery per row. Measured on
production, read-only, 2026-11-03: 24,136 rows over the 90-day retention, 517 recipients, per
recipient p50 52, p90 55, p99 99, max 149 rows; by type association_post 22,927, reaction 580,
event_validated 311. `bellPageQuery` keeps the predicate and the `LIMIT` in one SELECT with no join,
ordered by `createdAt DESC`, and migration 126 adds ("recipientId", "createdAt" DESC), so the plan
walks the reader's rows newest first and stops once the page is full: the check runs on about one
page. `bell-page.integration.spec.ts` asserts that plan with `EXPLAIN ANALYZE` (the index, no sort,
at most a page read) on a reader seeded with 600 rows among 6,000. The page is bounded too:
`?limit=` is `bellPageLimit` - 30 by default, held to 1..50, a typed 400
`NOTIFICATIONS_LIMIT_INVALID` for anything not a whole number. The entity declares the index under
the migration's name, so a `TYPEORM_SYNCHRONIZE=1` boot keeps it (TypeORM cannot say DESC, and
does not compare order).

**The target gates, measured against `origin/main` (2026-11-14, local, `jit=off`).** A throwaway
PostgreSQL 18 database with the bell spec's schema: 3,000 users, 150 associations with audience
rules, 3,000 memberships with mixed flags, 3,000 events (500 co-organised), 200 booking spaces, 500
forms, 5,000 posts, 30,000 background `association_post` rows; and three heavy readers - an
ex-officer with 5,000 rows, 70 % of them gated kinds that FAIL (`repost_proposed`,
`coorganise_proposed`, `event_validated`) interleaved with visible posts; the same ex-officer with
5,000 rows that ALL fail; a BDE validator with 4,000 `event_proposed` and 1,000 `event_open` rows;
and a FORMER validator with 2,000 `event_proposed` rows written in place of a party notice
(`toldAsParty`), a party now only through one co-organiser, so about 1 row in 65 passes.
`EXPLAIN (ANALYZE, BUFFERS)` of the bell statement, minimum of 8 runs (first discarded). Two
sessions:

| Reader, page | `main` plan / exec | branch plan / exec | branch buffers |
| --- | --- | --- | --- |
| ex-officer, 30 | 24.7 / 6.8 ms | 26.7 / 7.3 ms | 632 |
| ex-officer, 50 | 27.7 / 6.7 ms | 28.7 / 8.2 ms | 1,053 |
| validator, 30 | 26.8 / 6.3 ms | 30.3 / 8.5 ms | 302 |
| validator, 50 | 21.0 / 5.3 ms | 31.0 / 10.0 ms | 502 |
| all-failing, 30 | 22.4 / 5.6 ms (serves 30 stale rows) | 30.5 / 19.8 ms (serves 0, walks all 5,000) | 15,030 |
| former validator, 30 (second session) | 40.7 / 7.8 ms (serves 30, stale) | 92.3 / 237.2 ms (walks 1,950 rows for 30) | 29,232 |

The first five rows: the role checks as scalar subqueries on a column; the final `bit_or` form,
re-run on a fresh seed, read the same buffers. The last row: the final code (`toldAsParty` and the
re-read of the parties), a second session on a busier machine whose `main` timings ran 20-60 %
above the first's; its other rows read the same buffers as above (validator 317 / 527 with the
extra `meta` test). Index walk and no sort in every case. Caveat: a Windows workstation running
PostgreSQL in Docker, planning time swinging by 15 ms or more between identical runs; the deltas on
a normal page are inside that noise. A reader whose rows nearly all FAIL pays for walking a history
`main` served stale: about 0.1 ms per row walked, bounded by the 90-day retention (production
2026-11-03: max 149 rows per recipient, so at most about 15 ms).

**What is hashed and what is not, read on the plans.** The first draft read a role with an
`EXISTS`, and the planner turned it into a HASHED subplan: one scan of every flag holder in
`association_members` per kind met on the page, a cost that grows with the estate rather than with
the reader. The role and admin checks are scalar aggregates on the unique key instead
(`holdsFlagSql`, `bit_or`/`bool_or` so any number of rows stays defined), which the planner never
hashes. `holdsBdeAgendaRightOverSql` (the validator's right, an `EXISTS` with joins) stays an
`EXISTS`: on both the validator's and the former validator's plan it is a correlated subplan, an
index probe of `association_members` by user per row walked (loops = rows walked), never hashed;
the co-organiser arm probes the estates' unique key (`event_id`, `association_id`, migration 074;
the bell's spec schema now creates it too, without which it was a sequential scan per row). The
hashed subplans that remain on those plans all belong to the reused visibility predicates
(`vis_member_*` hashes the READER's own memberships by the user index, `sc_rule_*` an
association's audience rules) - none to a target gate.

**The 1-13 s bell was JIT compilation, not the walk (measured 2026-11-09).** Production answered
`GET /api/posts/notifications` in 1.1-3.6 s for one account and 12.8-13.8 s for another while other
reads took 80-600 ms. The statement is ~47 KB of SQL (~89 KB with the review cohort set) and about
1,350 JIT functions, and PostgreSQL JIT-compiles a plan whose ESTIMATED cost passes `jit_above_cost`
(100,000), and also optimises and inlines it past 500,000. The estimate grows with the reader's rows
and the predicate's guessed selectivity, so a heavy reader crossed the thresholds and paid the
compilation on every poll. On dev (`EXPLAIN (ANALYZE)` of the exact statement, read-only, the
heaviest bell reader, thresholds forced with `SET LOCAL` because dev's small data stays under them):

| session | planning | execution |
| --- | --- | --- |
| JIT off | 53-65 ms | 8.7-9.7 ms |
| JIT, no optimisation (cost >= 100,000) | 53 ms | 0.99-1.09 s (emission ~0.8 s) |
| JIT optimised and inlined (cost >= 500,000) | 56-61 ms | 11.6-12.3 s |

The walk was ruled out on a throwaway PostgreSQL 18 holding dev's schema and production-sized
synthetic data (24k bell rows, 517 recipients, 2,500 users, 5,000 posts): a reader whose 149 rows
are ALL hidden (the worst walk the 90-day retention allows) executes in 36-45 ms without JIT and
1.2-1.9 s with it, because its estimate crossed 100,000 on its own. A reader whose rows pass stays
under the threshold and answers in 13-28 ms.

**The fix**: every social-service connection starts with `jit=off` (`PG_SESSION_OPTIONS`, passed as
the pool's libpq `options` in `app.module.ts`). JIT changes no result, and no statement of this
service scans enough rows to repay a compilation (the feed predicate took 40-75 % longer with it,
[profiles-and-access](../../profiles-and-access.md)). `bell-page.integration.spec.ts` asserts it:
`SHOW jit` is `off` on the service's session, the bell's plan with `jit_above_cost = 0` carries no
`JIT` section, and the same statement with `jit = on` does, so the test can fail.

**What is left, measured, not built.** Planning is now the larger part: 53-65 ms on dev, per poll,
for a statement of this size. A named prepared statement plans it once per connection: on the
throwaway database PostgreSQL switched to the generic plan after five executions and each call then
took about 3 ms (the same index walk). And the client polls every 60 s (`PostNotificationBell`,
`postNotifStore.load`): no WebSocket event carries a bell change today - a new row reaches a device
only as a native push (`PushService.notifyContent`) - so a push of the unread count on the existing
channel would replace the clock.

## The search stops where the feed stops (2026-10-04)

`/api/posts/search` is ONE server query - `ILIKE` over the body and the association name, pinned
then newest first, 20 rows - and it owes every exclusion the feed applies, because a hit renders
the same card as a feed row: report-hidden posts, the store-review account, live reels, blocked
authors, **and the viewer's promo cutoff** (`promo-visibility.ts`: nothing before the August their
promo opens on, no limit for a global admin or a row with no promo). The cutoff was the one missed,
and the user found it (2026-08-23: *"la recherche desactive les filtres ?"*). It is a RELEVANCE
limit, not a confidentiality one, so its absence was an inconsistency and not a leak. The tab and
kind chips are a reader's choice and are hidden while a query is typed, so they do not apply.

**Two filters, a person and an association (owner, 2026-11-19; built 2026-11-26).** `GET /api/posts/search` takes `authorId` and `associationId` beside `q`, each alone or combined, and `q` may be empty when one is given (`post-search-filters.ts`, one implementation of the clauses). A filter is one more `AND` beside every exclusion above, so it can only narrow: the audience predicate is unchanged. **A person is their PERSONAL, non-anonymous posts** (`associationId IS NULL AND NOT anonymous`): an association's post stores the officer's id as `authorId`, and filtering on it would name the officer the feed never names. Both columns are indexed. The page (`PostSearchFilters.svelte`) shows a "Personne" and an "Association" button under the field; a person is picked through `UserAutocomplete`, an association from the reader's directory (accent- and case-insensitive match); each becomes a removable chip, and a filter runs at once while the words stay debounced. `searchEpoch` keeps only the latest answer. Read on both phones and the web, and run against a real PostgreSQL by `post-search-filters.integration.spec.ts` (2026-12-11: a person never lists an association's post, a block still wins on a person). Decisions taken here (reversible): the placement under the field, and the person filter excluding association and anonymous posts.

## A profile lists its publisher's posts, through the feed's own filters (owner, 2026-12-05)

*"Sur le profil d'une asso / de quelqu'un : voir tous les posts de cette entite qu'on peut voir."* An
association's page (an institution and a campaign list share it) has a **Publications** section,
first in its hub (`/associations/<slug>/posts`, `/lists/<slug>/posts`, offered behind the feed door,
`feedPostsOfferedTo`), and a person's profile (`/profile/<id>`) ends with the same list (`ProfilePostsSection.svelte`):
the existing `PostCard`, newest first, an empty state that says "Aucune publication que vous pouvez voir".
**A PERSON'S PROFILE ONLY PREVIEWS** (owner, 2026-12-09: an infinite scroll hides what is below it): the newest
three (`PROFILE_POSTS_PREVIEW`; the read asks for four, which is how "there is more" is known without a count)
and a "Voir toutes les publications" button to `/profile/<id>/posts` (own profile included), which draws the
same section with `infinite`: an IntersectionObserver sentinel asks the next page by its cursor, ten at a time,
re-armed after every step. An association's page keeps ten at a time behind "Voir plus".
A card deleted from a preview re-reads it (quietly), so it shows three again and the link follows whether a fourth exists; `/profile/<id>/posts` is titled "Publications" (noindex) and shows the refusal state to a reader outside the feed audience.
Decision: [a profile previews its publications](../../decisions/2026-12-09/a-profile-previews-its-publications.md).

**The server is `GET /api/posts/published-by?associationId=|authorId=&cursor=&limit=`**
(`PostsService.listPublishedBy`, behind `NginxAuthGuard` and the feed's own `FeedAudienceGuard`;
exactly one publisher, else 400 `PUBLISHED_BY_ONE_PUBLISHER`). Which rows are the publisher's is
`published-by.ts`; **who may read them is not decided there**: the query splices
`PostsService.readableByReaderSql`, the ONE statement of a list's filters, which the ranked lists
(Pour toi, CanaReels ranked) use too since this change - hidden by moderation, a dead or expired reel,
a replay unless asked and one whose broadcaster removed the reader, the review cohort, a block either
way with a personal post's author, the promo cutoff, and the WHOLE audience predicate
(`postVisibleToViewerSql`: spaces, memberships, republications, accepted follows, member reposts, read
grants, an institution's reach) - plus the schedule (`scheduledAt` past; the author's own scheduled
posts are drawn to their editors at the top of the feed, [scheduled posts](#scheduled-posts-where-they-show-and-the-event-picker-order-2026-10-06), never on a profile). The whole predicate, not the "Tout"
tab's narrower one, because a profile is "everything of this publisher you may see": a post the reader
reaches only as an accepted follower is in Suivis, and on the profile.

- **A person** is their PERSONAL, non-anonymous posts (`personalPostsOfSql`, the search's person
  filter's own definition): an association's post stores the officer as `authorId`, and an anonymous
  one must not be reachable through its author.
- **An association** is what it publishes AND what it republishes - the Associations feed's own
  admission narrowed to it (`republishedForViewerSql`: a republication counts only when the reader
  sees the association and it is not archived), a carried post placed at the date it was republished.
  **Decision (lead, 2026-12-05, reversible):** republications are shown, marked by the card's existing
  "Republie par" line (`republishedBy`), because the feed already models a republication as the
  association publishing. **A person's member reposts (WP-F6) are NOT listed:** a repost is a reach to
  the reposter's followers and the card names a reposter only to them (`repostedBy`); a profile
  listing them would name the reposter to every reader of the post.
- **No ranking, no pin** (principle 3, [principes](../../../principes.md)): `ORDER BY at DESC, id DESC`.
  **The page is a keyset** on (placement instant, id), the ranked tail's cursor spelling
  (`forYouCursorOf`, microseconds), read one row past the page to know whether `nextCursor` is null -
  never an offset over a set that moves while it is read. Not cached (a profile is opened, not
  refreshed every few seconds like a feed). **One known skip:** a post the association withdraws and
  republishes while a reader scrolls jumps to its new date, ABOVE that reader's cursor, so that scroll
  does not meet it again (it is at the top of the next opening).
- **An association's rows come from an indexed set, never a scan of every post** (review of #4468).
  `published-by.ts` JOINs `posts` to a `UNION ALL` of its own posts (`posts."associationId"`,
  indexed) and the posts it republished (`post_republications`, indexed on the association; an
  anti-join leaves out a post of its own it would also carry, so no post is listed twice); a carried
  row still counts only through `republishedForViewerSql`, and is placed at this association's
  `republishedAt`, read from the set rather than by a subquery per row. A first version admitted
  `associationId = $id OR EXISTS(...)`, which no index serves. The plan, `EXPLAIN` on the integration
  database with sequential scans priced out: `Limit -> Sort (GREATEST(publishedAt, at), id) -> Nested
  Loop -> Append [Index Scan on posts("associationId"); Nested Loop Anti Join (Index Scan on
  IDX_post_republications_association, Index Scan on posts)]`, then the visibility subplans per
  candidate - no `Seq Scan on posts` (asserted by the spec, for a person too, whose rows come from
  the `authorId` index).
- **Offline: not kept, and it says so.** The feed is drawn from a sealed device copy first; this list
  is not. A failed read never draws an empty list (which would claim the publisher published
  nothing), and says WHAT failed, by type and status: a transport failure says the publications need
  a connection, with a retry (a debug line); **a 403 is the feed's ANSWER that the reader is outside
  its audience** (`FeedAudienceGuard`): `isOutsideFeedAudience` corrects the remembered verdict and
  the section says the publications are not open to this account, with no retry (a debug line);
  any other answer (an expired session, a server fault) says they could not be loaded, with a retry,
  and only a server fault warns. **Neither profile offers the section to a reader the remembered
  verdict places outside** (`feedPostsOfferedTo`: signed in and `feedAudienceState() !== false`; an
  unknown verdict offers it, and the read's own 403 corrects it). Review of #4468: the first version
  told every outside reader to find a connection, and warned on every visit.

**Proven against PostgreSQL** in `published-by.integration.spec.ts`, on the shipped query: for every
reader of the cast and every publisher, the profile is a SUBSET of the feeds' own arms (`listPostRows`:
Associations, Suivis, Mon espace) for that reader - the security property - and the exact list per
reader, one rule at a time, the review account and a platform admin included as readers (audience, follow accepted and pending, anonymity, an association's post
never under its officer, hidden, scheduled, expired reel, a block both ways and through a
republication, the review cohort, the promo cutoff, a republication's placement and its reader), and
a keyset that neither repeats nor skips, a post published between two pages included. Read on dev 1.10.1-alpha.5, 2026-12-12:
verdicts.

## A body made of Markdown cannot hold an image, so nothing but text is ever put in it

`MentionComposerInput` is the ONE `contenteditable` in this repository - the post composer, the post
editor, the comment box and the chat composer all mount it - and until 2026-09-18 it left paste and
drop to the browser. The browser's default for a `contenteditable` is to insert the clipboard's
`text/html`, so an image dropped into a post body rendered on screen, and
`serializeMentionEditor` - which keeps text, `<br>`, block boundaries and mention chips, and walks
THROUGH everything else - dropped it silently on save. The reader was shown something the document
could not hold, and found out by publishing (user, 2026-09-18: *"ce qui n'est evidemment pas
sauvegarde ... du coup ca ne devrait meme pas etre possible"*).

**Across an origin it is worse than a disappointment.** Copying a picture out of a Messenger tab
puts no file on the clipboard at all - only `text/html` naming `blob:https://www.messenger.com/...`,
which only the page that created it may read. Inserting that markup made the browser refuse the
load with a security error the reader could do nothing about.

**The rule is now one sentence, and it lives on the editor rather than on each of its five
callers**: the default is refused unconditionally, files go to `onmedia`, and everything else is
inserted as `text/plain`.

| what arrives | where it goes |
| --- | --- |
| a dropped or pasted FILE | `onmedia(files)` - the caller's attachment list, exactly where its own media button delivers |
| rich text | its `text/plain`, so the words survive and the styling a Markdown body cannot represent does not |
| foreign markup with no file (the Messenger case) | nowhere, and a log line saying so - there is no file to rescue |

`onmedia` is optional: a composer with no attachments (a comment box) still gets the refusal, which
is the honest outcome. `filesFromTransfer` in `$lib/utils/composerTransfer.ts` is what reads the
payload, and it reads `files` AND `items` because the two disagree - a drop fills the first, a
pasted screenshot only the second. `ChatComposer` had one collector for each event, each correct
only for its own; both are gone.

`MentionComposerInput.transfer.svelte.test.ts` pins the properties on the editor's own DOM rather
than through the serialiser, because the defect was visible on screen before anything was saved.

### The filler holding the caret must be the character the serialiser strips

Pasted text is inserted by hand, so a paste ending in a newline ends the fragment with a `<br>` -
and a caret placed after a trailing `<br>` anchors to the PARENT and types before it, not after.
One zero-width space is appended to give the caret something to sit in, and
`stripComposerDomFillers` removes exactly U+200B on the way out. That makes the IDENTITY of the
character load-bearing: anything else put there is not a filler, it is content, and it reaches the
sent message.

The first version of this insert carried the mojibake of U+200B - its own UTF-8 read as Latin-1 and
re-encoded, three visible characters the stripper does not match. Both filler sites in the component
now use `COMPOSER_EMPTY_LINE_FILLER` from `$lib/utils/mentions/mentionEditor`, the same export the
stripper is written against, so the two cannot drift apart again. The test asserts against that
constant rather than against "some invisible thing", which is the only way the difference shows up
in a diff at all.

**Invisible to the eye, never to the caret - so every key that crosses it is handled by hand.**
The browser counts the filler as a character. Native Backspace deleted the filler and left the `<br>`
(then doubled it), which is why `removeNewlineFillerBeforeCursor` removes both at once. The arrows had
the same defect until 2026-09-26 (user: *"I have to press left arrow two times to get back to the line
before"*): the caret sits AFTER the filler, so the first ArrowLeft crossed it and moved nothing on
screen. `stepOverFillerBesideCaret` now moves the caret (or, with Shift, the selection's focus) past
the filler run and leaves the key's default to take the one visible step - measured in Chromium, one
ArrowLeft then types at the end of the line above (`helloX<br>`) where it used to type at the start
of the new line (`hello<br>X`). Ctrl/Alt/Meta jumps stay the browser's.

**And every EMPTY line carries its own filler, with the caret inside text - Firefox demands both.**
Pressed on an empty line, `insertNewlineAtCursor` split in front of that line's filler, pushed it down
with the caret and left `a<br><br><br>` behind, the caret at the parent's child index. From there
Firefox moved two lines or straight to the top (measured 2026-09-26 on Firefox 155, user: *"pressing
left should bring me up one line, not to the top"*); Chromium happened to cope. The insertion now puts
the caret inside the text it splits off, and `anchorEmptyLineBefore` refills the line it leaves -
the shape `renderMentionEditor` already draws. Measured in both engines on the real component:
Shift+Enter three times on an empty composer, then each ArrowLeft/ArrowRight moves one line.

## "Voir plus" clamps the rendered post, and never cuts its Markdown (2026-09-28)

`PostContent` used to cut a long post at 400 characters of SOURCE and render the cut. A cut inside
`**gras**` left an unmatched `**` on screen, and the emphasis appeared only once "Voir plus" revealed
its closing pair (user, 2026-09-28) - the same for a link, a code block or a table. The post is now
rendered WHOLE and clamped by lines (`line-clamp-8`), the way `PostComments` always clamped a
comment (`line-clamp-5`), so no syntax can be broken by the fold.

**The button is a MEASUREMENT, not a length.** A `ResizeObserver` compares the box's `scrollHeight`
with its `clientHeight` while clamped, so a long post that fits shows no button and a short one that
wraps into nine lines does. It measures only while clamped: expanded, the box reports no overflow and
would hide the "Voir moins" that folds it back. The cut is therefore at a line and not at a character
count. Measured on Chromium and Firefox at 390px, across a heading, paragraphs and a list: eight
lines ending in `…`, the bold rendered, no raw `**`. **WebKit is not measured** (no engine here);
`-webkit-line-clamp` originates there. `PostContent.seeMore.svelte.test.ts` fails on the old cut.

## A post's text could not be copied on a phone, because nothing marked it as content (2026-09-29)

Reported from the app: *"on ne peut pas copier le texte dans les posts (ce qui peut etre utile pour
recuperer une info)"*. Not a post-specific defect: `app.css` INVERTS `user-select` under
`@media (pointer: coarse)`, because a long press was selecting navigation labels and setting
descriptions - and the opt-in it left is Tailwind's `select-text` written at a call site. Exactly one
call site ever wrote it, the chat message body. Everything else rendered from Markdown - a post, a
comment, a profile bio, a partnership description - was chrome as far as a thumb was concerned.

**The opt-in is `.post-markdown` in the stylesheet, not four class attributes**, for the same reason
the list and blockquote rules live there: a rule written into one class string is a rule the other
three surfaces cannot inherit, which is precisely how the list markers went missing on the most-read
surface in the app. `user-select` inherits, so the block's descendants come with it, and a mouse drag
on a desktop was never affected - the media query is the whole scope.

## Attachment layout (PostContent / PostMedia)

A post attachment is decrypted client-side, so its container has to hold a shape before the bytes
arrive. That reservation is per media type, not universal - `reservesAspectRatio` in
`utils/mediaLayout.ts` is the single decision, and `resolveMediaType` is the single
explicit-type-then-mime fallback:

- **image / video** - the container sets `aspect-ratio` (from `width`/`height`, else 4:3) so the
  feed does not jump when the media lands. `PostMedia` fills it with `absolute inset-0`
  placeholders.
- **file / audio** - no reservation: the card sizes itself. A document has no `width`/`height`, so
  reserving would apply the 4:3 fallback and strand a ~70 px card in a ~430 px box. Its skeleton
  and its error box must therefore be in the flow, not `absolute` - a parent with no reserved
  height renders an absolutely-positioned child as nothing, including the decrypt-failure state.

**The reservation also carries a CEILING, and that is the half that keeps a feed scrollable.** The
ratio is clamped to `[0.25, 4]`, which still allows a box four times the card's width - about two
phone screens of a single picture - so `mediaAspectStyle` emits `max-height: var(--media-max-height)`
(80svh, defined once in `app.css`) alongside the `aspect-ratio`. Past the ceiling a PICTURE or a
VIDEO is no longer cropped: both are contained over a blurred backdrop (see the video paragraph
above). **The crop below is the one that remains - the gallery cell's, and it is CENTRED** (`object-cover object-center`): the ceiling was
first shipped with a top anchor, on the argument that a screenshot or an infographic says what it
has to say at the top - but a post attachment is overwhelmingly a photograph, whose subject is in
the middle, and a top anchor reads as a bug on one. The full frame is one tap away in the viewer,
which is what makes cropping right here. A chat image (`MessageMediaRenderer`) is centred by the
same argument. The only `object-top` anchors LEFT are the three `PdfThumbnail` call sites, and they
are not an oversight: a 44px square cover-crop of an A4 page shows its title at the top and a strip
of one paragraph at the middle, so a document is the one attachment whose top IS its identity.

Two unit choices in that token are deliberate and neither is cosmetic: `svh` rather than `dvh`, so a
collapsing mobile URL bar does not re-lay-out the feed under the reader's finger; and NOT
`--app-viewport-height`, which tracks the soft keyboard - a picture must not resize because someone
started typing. Because the ceiling lives in the shared helper, the feed, the gallery cells, a
comment image and a chat bubble are bounded by one decision instead of four local patches.

### The card's spacing, read on the Mi 9T (2026-10-01)

Four changes from one reading of the feed on the phone, each measured at 436 px in Chromium first:

- **An empty comment section is a composer and nothing else.** Opened on a post with no comments,
  the input sat 45 px under the action row: the section's `py-4` (16), the EMPTY list's `mb-4` (16)
  and the input area's `pt-3` (12) - spacing between a list and the composer, drawn with no list.
  Now the list element exists only when it holds something, the section pads `pt-2 pb-3`, and the
  input pill dropped from 58 px to 50 (its 44 px send target sets the height). Measured after: 9 px.
  `PostComments.empty.svelte.test.ts` pins the cause, since happy-dom lays nothing out.
- **One separator, not two.** `PostActions` carried a `border-b` that sat one pixel above the
  comment section's `border-t`; it is gone, and the row's first glyph lands on the text's 20 px.
- **The picture is inset and rounded.** The media block pads `px-3` and the box is `rounded-lg`:
  18 px card corner, 12 px inset, 8 px media corner - the concentric pair, and the scale's card
  corner. **It is padding on the block, never a margin on the box**: the box's width would then come
  from `aspect-ratio` under the `max-height` ceiling, and a portrait video SHRANK to 270 px wide
  instead of being cropped (seen in the first draft).
- **The card stands off the page**: `shadow-md` at 8 % in light; in dark mode, where a shadow has
  nothing to fall on, the edge goes from 10 % to 15 % white.

**The video sound button was green** while the app is amber. It was 55 % black over a backdrop
blur, which takes the hue of the frame under it. It is now an amber glyph on a near-opaque
`--color-cn-scrim` while muted and a solid `--cn-yellow` disc once the sound is on.

### The card zone: one family, a fixed order (owner, 2026-11-15)

The owner's decision, "Une seule famille de cartes", read on dev screenshots of 2026-11-15 (one post
holding a text with two links, a photo, a PDF and an attached form). What they showed: the same form
twice - a link card in the text ("Form" chip, diagonal arrow, "Open") and an attached-form card under
the action bar (40 px glyph tile, no chip, "Fill out the form", exit arrow, narrower inset); seven
card shapes, arrows and chips; the event ABOVE the text, the links and the media between the text
and the action bar, the attached form and the poll AFTER it; the PDF's 22rem first page; and every
URL left in full in the text above its own card.

**ONE CARD, `AttachmentCard`** (`components/shared/AttachmentCard.svelte`), modelled on the chat's
link card, which was already coherent: a 64 px tile, a type chip (the host, "Formulaire", "PDF",
"Événement", "MiGallery"; dropped when the title only repeats it), a title (two lines), ONE subtitle
line, ONE arrow, one border, `rounded-2xl` (12 px, the scale's larger card), `p-3`. Every non-media
attachment is it.

- **The arrow says "this card opens something", and where**: the exit glyph out of the app, a
  chevron inside it (the up-right arrow it replaced read as "external" too). A card that opens
  nothing (a file that is not a PDF) has none; a hero showing its call to action has none, and
  neither has a file row, whose download button beside it already says what the card is for
  (`showArrow`). A card with an address is ALWAYS a link, a tap handler of its own included
  (middle click and copy link work); only a tap with no address (a PDF opening in the viewer) is
  a button, `ui/Button variant="bare"` ([controls](../controls.md)), and everything a card draws
  is phrasing content (spans), which a button requires.
- **The tile is one treatment**: the accent-tinted surface (`bg-accent/10`), a glyph or a picture on
  it. The Canari logo stays for an in-app LINK only, where it identifies the destination.

| Kind | Caller | Tile | Subtitle | Arrow, and the control beside it |
| --- | --- | --- | --- | --- |
| Link, external | `LinkPreviewCard` | Open Graph picture, favicon, globe | the page's description | exit |
| Link, in-app (post, form, association...) | `LinkPreviewCard` | the target's picture or the Canari logo | the target's line | chevron |
| MiGallery album | `LinkPreviewCard` (the old `EcosystemCoverPreview` is deleted) | the square cover once PROVEN to decode, else the album glyph | the album's description | exit |
| Attached form | `FormCard` | the form glyph, a check once answered | answered / opens on / open (`link_preview_form_open`, the link card's word) | chevron; the reminder bell beside it when not open yet |
| File | `PostMedia` (`fileCard`) | the file glyph | the size | none: the download beside it; a PDF's row still opens the reader, named `pdf_open_named_document_label` |
| Calendar event | `PostEventCard` (was an amber pill above the text) | a calendar page: the locale's short month in sentence case, and the day | short weekday, date, hour | chevron |

The control beside the arrow is the ONE that is not the card's destination (the bell, the
download), so it sits beside the link and never inside it. What a banner or the band below shows
(a link's picture, a post preview's photo with its own zoom button) is `inert` and takes no pointer
events: it repeats the row's destination and is never a control of its own. The chat keeps the same card: it is the model, and a
MiGallery album in a conversation is now the same family too.

**THE ORDER IS FIXED: text, media, cards, poll, action bar.** `planPostAttachments`
(`utils/posts/postAttachments.ts`, pure and tested) decides it once for `PostContent`:

- the **media** are the pictures and videos, full-bleed, in the gallery (unchanged);
- the **card zone** follows, on the text's 16 px inset, `space-y-2`: the **event**, the **attached
  forms** in the post's order, the **files**, then the **links** of the text in the text's order;
- the **poll** closes it, just above the action bar (`PostCard`): it is the one attachment the reader
  acts on in the post, so it sits where the hand already is; it takes the cards' corner and border
  and keeps its own voting body. Before, it was under the action bar. Its inset is the host's
  (`PostPolls` `inset`): `px-4 pb-3` under the cards of a post, `px-5 py-4` in a channel bubble,
  where it is the whole bubble.

**A form is drawn once.** A link to `/forms/<id>` or `/f/<id>` whose form is also attached is not a
second card: the attached form's card stands for both (`linkedFormId`). The moderation preview
reads no forms, so it draws the link card.

**A URL that has a card leaves the text** where it ends its line - alone on it, after the words
introducing it ("inscription ici https://..."), or as a trailing run of several: `stripCardedUrls`.
In the middle of a sentence it stays (taking it out would leave "plus d'infos sur et inscription"),
and so do a labelled Markdown link (text in brackets, then the URL) and an `<url>` autolink. A URL
is matched by the link identity the cards were drawn by, so `https://x/` leaves with the card of
`https://x`. The punctuation after the last URL of the run stays, and so does the author's before
it ("!!! https://x" keeps "!!!"); a line left EMPTY goes, its list, quote or heading marker
included (no bare `-` or `>`). `\r\n` lines are read like `\n` ones.

**Code is never a link** (`utils/markdownCode.ts`, `codeRanges` / `codeBlockLines`): a URL in an
inline code span, a backtick or tilde fence, or an indented block gets no card
(`extractPreviewUrls`, which the chat shares) and is never taken out of the text. A span's closing
backtick used to end up inside the URL. CommonMark's reading, which the renderer draws: a backtick
run whose info string holds a backtick ("```x``` voir") opens no fence, a closer is fence characters
and white space only, and under a list item an indented block needs four columns PAST the item's
content - four columns under "- item" continue the item, its URL a link. `extractPreviewUrls` also draws `https://x` and
`https://x/` once (the first spelling kept).

**A MARKDOWN LINK PREVIEWS ITS TARGET** (2026-12-06). The composer stores a pasted URL as a markdown link whose text is the URL itself; the bare-URL scan read the glued pair as one address and drew a card titled with it. `extractPreviewUrls` now matches a markdown link first (one level of balanced parentheses) and previews the target only, and a bare URL is cut at `](`. Only the preview path changed: the body renderer and `stripCardedUrls` (which takes bare URLs only) are untouched, pinned by a test. A card with no metadata is its host as the title and the PATH as the muted line, never the query string (`view_key` and the like are credentials: the click target and the server fetch keep them, nothing displays them, and the server's preview cache is keyed by a digest of the URL, `urlCacheKey`).

**HERO: a lone attachment under a short caption is put forward** (owner, 2026-11-15). The rule,
`planPostAttachments`: exactly ONE card, NO picture or video, NO poll, not a replay, and at most
`HERO_TEXT_MAX` = 140 characters of PLAIN text (Markdown marks and the URL the card replaces not
counted), counted as a reader sees them (`Intl.Segmenter` graphemes: a family emoji is one, not
eight UTF-16 units; the length alone decides below 140 units or above 140 x 11, and an engine without
`Intl.Segmenter` counts code points and says so once) - a one-sentence caption, two lines on a phone. Then the card is drawn large:

- a **link** with a picture runs it full width at 1.91:1 (the Open Graph ratio) above the chip and the
  title; an album its cover; a post preview its own photo. A link with no picture stays a row;
- a **PDF** shows its first page full width (4:3, top-anchored: a document's top is its identity)
  above the row, its box reserved before the file arrives so nothing moves; a tap opens the reader.
  Any other file stays a row;
- a **form** or an **event**, which have no picture, keep the row and gain a full-width call to
  action ("Remplir le formulaire", "Voir l'événement") - decorative (`aria-hidden`, `tabindex=-1`),
  the row being the one tab stop, and the row's arrow is dropped (the button says it). A form not
  open yet shows its bell instead.

A lone PICTURE needs no rule: it is already drawn at its own shape, full width.

Pinned by `postAttachments.test.ts` (order, the form drawn once, the URL taken out or kept - markers,
runs, fences, indented code, CRLF - and every side of the hero rule, emoji included),
`messageDisplay.test.ts` (no card for code, one card for `x` and `x/`), `PostContent.cards.svelte.test.ts`
(the combined post of the screenshots, rendered), `AttachmentCard.svelte.test.ts` (the arrow, the
chip, the inert picture), `PostCard.order.test.ts` (the poll between the cards and the action bar),
`PostMedia.compactFile.svelte.test.ts` (the named row, the reserved page) and `FormCard.svelte.test.ts`.

### Several media: square cells, and a "+N" past four (2026-10-05)

Decided by the user with a screenshot: a post of several pictures was a two-column grid whose
cells kept each picture's OWN shape (#1378 had dropped the square cells), so a landscape photo
beside a portrait one left a blank area under the shorter one. The gallery is now the
Facebook / Instagram / Messenger shape, decided by one pure helper,
`postGalleryLayout(count)` in `utils/posts/postGalleryLayout.ts`:

| Pictures and videos | Layout |
| --- | --- |
| 1 | drawn at its own shape, exactly as a single-attachment post (`singleMedia` snippet) |
| 2 | two squares side by side |
| 3 | `feature`: a 3x2 grid, the first cell spanning 2x2 - one large square, two stacked squares |
| 4 | a 2x2 |
| more | the first four in the 2x2, the fourth under a `cn-scrim` veil saying `+N` (N = total - 4) |

- **Three is the large-plus-two shape, not three in a row**: a row of three gives each picture a
  third of a 390 px card, about 120 px, too small to read.
- **Every cell carries `aspect-square`, the spanning one included.** Its height then comes from
  its width and never from the picture, which would otherwise stretch the rows it spans. A square
  also has a height known before any download, so the gallery reserves its exact box and nothing
  under it moves when the pictures land - `mediaAspectStyle` is no longer asked for a cell.
- **The cells are drawn FROM `galleryMedia`** (`plan.media`), the list compacted to image/video, so a cell's
  position IS its viewer index and a document cannot renumber the pictures after it. The `+N` cell
  opens the viewer at index 3, and the viewer moves through all of them.
- **Files and audio are never cells**: they are rows under the grid, each drawn by the same
  snippet as a single attachment, caption included.
- **A video cell passes `letterbox`**, which for a clip means "fill the caller's box, cropped";
  without it `PostMedia` draws its own 16:9 card inside the square.
- The per-cell caption overlay is kept, and hidden under the `+N` veil.

#### ONE viewer for every post: CanaReels (owner, 2026-11-26, built in `1.9.0`)

A tap on ANY picture or video of a post - a lone picture, a lone video, a grid cell, the "+N" -
opens `ReelViewer` on that media, charter principle 7 and the standing directive "une app
homogene" ([decisions](../../decisions/owner-decisions-of-2026-11-26.md)). `MediaLightbox` is no
longer a post viewer; it stays for a comment picture, the conversation and PDF shells.

- **The post as the viewer draws it** is `viewerPostOf(post)` (`reels/fullScreenPost.ts`): the
  post's pictures and videos in its order, with the attachments a page cannot draw (files, audio, a
  poll, forms, a linked event) left to the card, which stays under the viewer. A post the page rule
  already accepts is handed back as the very same object. A post with no picture or video has no
  viewer (`openReelViewer` says so in a warning).
- **No cap on the opened post.** The server's list stops at ten media
  (`CAROUSEL_MAX_MEDIA`); a post opened from its own card does not, so the viewer reads
  `viewerPageOf` (`fullScreenPageOf` with no cap) in the slide, the pager and the look-ahead.
- **Stop at the edge, a counter, display-only dots.** No wrap past the last or first media (the
  strip springs back, [reels](reels.md#carousel-pages---a-post-of-several-photos-and-videos-owner-2026-11-06)),
  a "3/9" counter (`reels_carousel_counter`, `data-reel-carousel-counter`) beside the dots, which stay
  display-only: a swipe, an arrow key or a desktop chevron moves the position (owner's open question
  answered with the recommended option, reversible).
- **Nothing the lightbox offered is lost** (charter principle 2). The rail's tools hold, under the
  send, THE SAVE for the media on show - a picture as well as a video (`saveReel`: a picture goes
  through `saveBlobAs`, the function the lightbox's Download used, under the name it was posted with
  or `canari-photo-<day>-<id>-<place>.<ext>`; only a video has the phone's gallery path) - then an
  INFORMATION button (`data-reel-info`) opening `MediaInfoPanel`, the panel extracted from
  `MediaLightbox` so both viewers draw the same lines (publisher, date, name, size, pixels), as a
  bottom sheet that Back closes first, and a right-hand column over the right edge from `md` up
  (`column="overlay"`).
- **A saved PHOTO leaves as a JPEG or PNG, never `.webp`** (owner, 2026-12-07, [decision](../../decisions/owner-decisions-of-2026-12-07.md)).
  Storage stays WebP and upload is unchanged; the conversion is CLIENT-SIDE, AT DOWNLOAD TIME, one
  implementation: `toPortablePicture` (`utils/portablePicture.ts`). A still WebP becomes a JPEG at
  0.92, or a PNG when its header declares alpha (VP8X alpha flag or VP8L alpha bit, `webpMayHaveAlpha`,
  the one parser `compressImage` uses; no pixel is guessed at), with the extension rewritten. An
  animated WebP (VP8X animation flag, `isAnimatedWebp`), JPEG, PNG, GIF, HEIC stay byte-identical.
  WHETHER IT IS A PHOTO is never sniffed: `isPhotoRef` reads the ref's declared `type === 'image'`; a
  file sent as a file (`type: 'file'`) is never offered to it. A decode or encode failure is a typed
  `PortablePictureError`, logged at error, surfaced as a failed save (the save button's error toast,
  or `downloadDecryptedFile`'s), and nothing is written: the WebP is never the fallback. Wired at
  every path that saves a photo: the viewer's save (`saveReel`), the chat message image's download
  (`MessageMediaRenderer`), the post media lightbox (`PostMedia`), and the conversation media viewer
  (`ConversationMediaViewer`), the last three through `downloadDecryptedFile(..., { photo: true })`.
  NOT converted on purpose: the composer's own pending-file preview (the member's original, not a
  stored copy), a chat file/document, association documents, the agenda sheet. Pinned by
  `portablePicture.test.ts`, `fileDownload.photo.test.ts`, `saveReel.test.ts`.
  - **The panel owns the keyboard and the gestures while open**: Escape closes the panel (a capture
    handler in the slide, as the reaction drawer's), then the next one the viewer - a reel has no
    zoom to peel; the arrows never page the viewer (`ReelViewer`'s `infoOpen`, bound from the
    slide); a touch, pointer or wheel on it never reaches the pager (native listeners, because
    Svelte's delegated `ontouchstart` would run after the frame's). A page change closes it. It is
    registered with the overlay stack (`useOverlayLayer`) and the history stack (Back).
  - **Dimensions**: measured on the element on show first, the declared size otherwise.
  - **Two deliberate differences from the lightbox.** The sender is the post's `postAuthorName`
    (`senderName`), never an author id through `UserName`: a post may be anonymous, and an id would
    name its author; the id path was a chat message's. And **swipe-up-for-info is dropped**: a
    vertical drag is the viewer's paging between posts, so the same gesture cannot also open a
    panel; the button is the one way in.
- Pinned by `fullScreenPost.test.ts` (`viewerPostOf`), `PostContent.gallery.svelte.test.ts` and
  `PostContent.reel.svelte.test.ts` (a lone picture, a picture cell, the "+N" over twelve, a video
  beside a poll), `ReelViewer.carousel.svelte.test.ts` (the counter, the edge, a picture's save and information, the panel), `saveReel.test.ts` (a picture's save).

### Decisions of 2026-12-31, taken by the lead during the owner's absence (reversible)

Charter principle 7 (simplicity): nothing new is built, what is drawn today is the decision.

- **The feed keeps the grid, the viewer is the carousel.** Decision 26 of 2026-11-19 ("a carousel with a counter") is met by
  the CanaReels viewer (counter, dots, stop at the edge). The feed's block stays as built above: a lone media at its own shape
  under `--media-max-height`, and every cell of a grid square (the first picture sets no shape). A video cell is exactly as
  built: cropped to its square, drawn with its poster, and played by the feed player's own rules (`VideoPlayer` variant
  `feed`, played while visible, its chips); nothing about the poster, duration badge or autoplay changes. Alternative not
  taken: a swipeable feed carousel.
- **`PostHeader` / `PostActions` stay apart from the `ReelSlide` author line / `ReelActionRail`.** They already share their
  helpers (`postAuthorName`, `postAuthorHref`); a card and a full screen are two surfaces, and
  folding them would redraw the feed card for no new behaviour.

The chat has no equivalent grid (one attachment per message), and the composer's previews are
already fixed `aspect-square` thumbnails in a scrolling row.

### Several documents: compact rows, and a cap of ten attachments (owner, 2026-11-02)

A post of five PDFs was a column of five first-page previews, up to 22rem each. Images were already
compacted into the gallery; documents were not.

- **A document is a compact card; only the post's LONE attachment is large.** Superseded on
  2026-11-15 by [the card zone](#the-card-zone-one-family-a-fixed-order-owner-2026-11-15): the
  "one document keeps its first-page preview" rule of 2026-11-02 drew a 22rem page for a PDF beside a
  photo and two links. Every file is now a compact card of the one family (`compact` on `PostMedia`)
  unless the plan names it the hero, and only a PDF has a large shape at all - any other file is a
  row whatever the caller asks (`PostMedia.compactFile`). `EditPostForm`'s strip of existing
  attachments always draws the compact row. Audio keeps its player, in the card zone.
- **A compact row downloads nothing until it is asked.** It is drawn from the metadata the post
  already holds (`PostMedia`, `compactFile`); the row and the full card are ONE snippet
  (`fileCard`). What a tap does (`activate`):
  - **Feedback**: while the fetch runs the card is `aria-busy` and the download icon is a spinner.
  - **The first request wins**: a second tap while one is pending is ignored (it used to overwrite it).
  - **An open and a save both run as soon as the file is in**: the viewer opens, or the same
    `downloadBlob` as the ready path saves it. One tap on every platform (owner, 2026-12-14: a
    download is never refused, so the second action follows the first). The old "ready - tap to
    save" second tap is gone. The reading is taken by the lead on the bench iPhone and the Mi 9T
    ([device-verification](../../device-checks-media-calls.md#m-bis-several-documents-in-a-post)).
  - **A failure drops the pending request.** "Reessayer" fetches again and the row is then simply
    ready: the next tap acts at once, the old request never comes back by itself.
  - **A tap beats `deferred`**: a row far from the viewport still fetches when tapped.
- **The cap is ten attachments per post, images and documents together.** The constant is stated
  three times and pinned by one file, `libs/contracts/post-attachments.json` (`max`, `code`):
  `posts/post-attachment-cap.ts` (social-service), `lib/posts/attachmentCap.ts` (frontend), each
  spec asserting equality with it.
  - **Measured 2026-11-02**: production holds 213 posts and none has more than 10 attachments (the
    maximum is 6); dev has none either. So there is **no escape hatch for old posts**: every write
    over ten is refused, create or edit alike. Reading is untouched - a stored post renders whatever
    it holds.
  - **Server.** `PostsService.createPost` and `updatePost`, the single write funnel, refuse past it
    with a `400` carrying `code: POST_ATTACHMENTS_TOO_MANY` (and `max`); it is checked there and not
    by an `@ArrayMaxSize` because the global `ValidationPipe` answers a message list with no code.
    `media` wins over the legacy `images` when both are sent. **Behaviour change**: on an edit, a
    `media: null` used to write null over the stored attachments; it now falls through to `images`,
    and with neither leaves them alone (tested in `posts.service.attachment-cap.spec.ts`).
  - **Composer.** `PostComposerBar` takes `attachmentCount`, disables its chips at ten and shows
    "n/10"; `CreatePostForm` and `EditPostForm` (kept media counted) pass every route - picker,
    camera, drop, paste, and a restored draft - through `admitAttachments`, which takes as many files
    as fit, in order, and toasts how many were left out (a Paraglide plural in fr and en). Both
    also refuse BEFORE the upload loop, so no blob is sent only to be refused. The server's code is
    mapped to the same sentence in `publishFailureMessage`, by code and never by message.

## PDF previews, and the in-app reader

`utils/pdfDocument.ts` is the one pdf.js seam: it loads the library once, opens a decrypted
document, and rasterises any page into a detached `<canvas>` (a render that can be cancelled).
`PdfThumbnail.svelte` (page 1 only, encoded to a WebP object URL by `canvasToBlob`) and `PdfViewerModal.svelte` (the
whole document, canvases shown as they are) both go through it. Two constraints fix this design:

- **No server-side thumbnail is possible.** Media is encrypted with a per-file CEK before upload;
  the backend only ever holds an opaque blob.
- **No `<iframe>` either.** Desktop browsers and iOS WKWebView render a PDF natively, Android's
  WebView does not - it would be blank on the main mobile platform. Rasterising is what lets one
  component serve web, Android, iOS and desktop identically.

pdf.js and its worker load through a dynamic `import()`, so they stay out of the main bundle. The
preview is a bonus and never a gate: on any failure the file icon and the download button remain.
A post renders the page full-width under the file row; a chat bubble uses the 44 px icon square.
List surfaces that do not decrypt their files (`ConversationMediaPanel`, `AssociationDocumentManager`)
are excluded on purpose - previewing there would mean downloading and decrypting every listed
document, and a password-protected vault document cannot be decrypted at all without its password.

**The whole card opens the reader**, header row and preview alike - a preview nobody can click is
decoration. The download button is carved out of that area, which is why the clickable region wraps
the row's *content* rather than the row (a `<button>` inside a `<button>` is not markup), and the
preview repeats the header's action with `tabindex="-1"` rather than adding a second tab stop.

Things in `PdfViewerModal` that are not obvious, each of which produced a blank, flickering or
frozen viewer before it was right:

- **Its effects must depend on the document URL, and on the render width, and on nothing else.**
  Reading the page arrays inside either one makes every arriving page re-run the teardown, which
  frees the canvases currently on screen. Both read them under `untrack`.
- **The document handle is `$state.raw`.** A `$state` handle is a deep proxy, never `===` the raw
  handle the render queue holds, so every finished render was dropped as belonging to a closed
  document - the first build of the 2026-10-11 rewrite rendered nothing at all.
- **The old bitmap is never taken off screen.** A zoom leaves every bitmap the wrong size; it stays,
  stretched by CSS (each canvas is `width: 100%` of a column that widens), and is replaced in place
  when the sharp one lands. An old bitmap is the right image at the wrong resolution, strictly
  better than a blank or *cut* page (the placeholder is an `aspect-ratio` box with
  `overflow-hidden`). `tools/cross-client-harness/archive/check-pdf-render.mjs` measured that rule:
  **473 blank-or-cut frames out of 475 before it, 0 out of 474 after**.
- **The re-render guard is the CSS width a page was rendered FOR, tracked in `renderedAt`.** It
  cannot be read back off the bitmap, whose size is in DEVICE pixels and capped by the pixel budget.

### Making the reader fluid on a phone (2026-10-11)

Asked by the owner on a scanned 81-page magazine (14 MB, one 1240 x 1754 JPEG per page behind a
Flate filter, an OCR text layer). Measured on the Mi 9T with the REAL reader component, served to
the app's own WebView over `adb reverse` from a temporary route, old and new builds through the
same scripted pass (renderer RSS sampled from `/proc`, frames from an in-page `rAF` probe and
`dumpsys gfxinfo`):

| | before | after |
| --- | --- | --- |
| first page after the blob is ready | 4.96 s | 0.65 s |
| landing page after 7 flings to the end | white for 28.9 s | 43 ms |
| main-thread long tasks during that fling | 151, 32.5 s, longest 1.26 s | 22, 1.8 s, longest 0.14 s |
| one zoom click (x3 walk) | 25-27 s long task each | longest 0.5 s, sharp page 57 ms after the last click |
| renderer RSS peak over the pass | 1.82 GB (one run CRASHED the renderer, `code 5`) | 0.70 GB |

What each number came from, and the fix that bounds it:

- **`canvas.toBlob` for PNG or JPEG waits for an idle main thread.** The reader used to encode every
  page to a PNG for an `<img>`. On the phone the same `toBlob` took 150-350 ms on a quiet page and
  **4.07 s** while the reader scrolled, for a 1040 x 1470 page and a 109 x 154 thumbnail alike,
  when the render itself took 55-83 ms; WebP took 360-470 ms. Pages now stay canvases (no encode,
  no decode, the pixels held once); the thumbnail goes through `canvasToBlob` (`toDataURL`), the
  same cure the camera took on 2026-10-07 ([reels](reels.md)).
- **Nothing was ever cancelled.** A fling queued a render for every page flown past (57 of them),
  and the page the reader landed on waited behind all of them. `utils/pdfRenderQueue.ts` runs at
  most two renders, visible pages first, and cancels (`RenderTask.cancel`) a render whose page left
  the window. The caller re-states WHAT it wants on every change; the queue decides what to start,
  keep or cancel. Pure and unit-tested.
- **The "near" window did not exist.** The observers were rooted on the viewport, and a page below
  the scroll container's visible area is clipped by the container before the root margin applies:
  `rootMargin: 100%` did nothing and every page started rendering once already on screen. They are
  rooted on the scroll container now.
- **Memory had no bound.** Every bitmap was kept, and pdf.js kept every page's decoded image (8.7 MB
  each here). Now: a per-page cap of 6 MP (a x3 zoom asked for 8 MP, 32 MB, per page), a 96 MB
  budget over sharp bitmaps with farthest-first eviction (never a visible page), and
  `page.cleanup()` when a page leaves the window or is evicted.
- **A page is never blank for more than one cheap pass.** Each page first gets a ~60 000-pixel
  PREVIEW (~240 KB), then its sharp bitmap. Previews have their OWN budget, 24 MB (about 100
  pages), evicted farthest from the reader first: a page scrolled back to inside it is blurry rather
  than white, one further away re-renders its preview. Unbounded, a 600-page document read to the
  end would hold 144 MB of previews, and WKWebView kills canvas allocation past a total
  (`WEBKIT_CANVAS_MEMORY_LIMIT`, set at 384 MB here, conservative for an iPhone 12); the three
  pools (sharp, preview, in-flight) are tested to stay under half of it.
- **Zoom is a CSS stretch, then one sharp render.** The render width the queue plans against is a
  SETTLED width (`SettledWidth` in `pdfRenderQueue.ts`), written only 250 ms after the zoom stops
  moving - the queue never reads the live width, so a click mid-walk starts no sharp render and
  walking 1 -> 1.5 -> 2 -> 3 costs exactly one; coming back to the settled width before the timer
  fires costs none. Pages off screen keep their stretched bitmap until they scroll in. The
  two-scale scheme (`RENDER_ZOOMS`) went with the pixel cap that made it unnecessary.
- **The text layer was the zoom freeze.** `PdfTextLayer` fitted each span with its own action - a
  transform write then a width read, span after span, so one forced layout per span - and re-did it
  on every zoom step, on every page whose text had ever loaded. It now measures all spans of a
  page in one read pass and one write pass, one frame after the width changes, reading the target
  off the laid-out layer itself (a fit between the prop update and the font-size update made every
  span 24 % too wide); and only pages within THREE SCREENS of the reader carry a layer (a window of
  its own, wider than the one-screen render window).
- **What that window costs, honestly.** The browser's find-in-page (Ctrl+F) only searches text that
  is in the DOM, so a page read and then left more than three screens behind is no longer found
  until it scrolls back near; before, every page whose text had ever loaded stayed searchable.
  Likewise a drag selection can span about three screens of pages, not the whole document. The
  window is a trade between that and the zoom freeze: a layer on every visited page is what made
  each zoom step re-fit thousands of spans. The batched fit alone removed most of the freeze, so
  the window is wide rather than tight; an in-viewer search over `getPageText` would lift the
  find-in-page limit and is not built.
- **A copy kept no line ends** ("les**autres**", Mi 9T, 2026-10-12): the spans are absolutely
  placed, so nothing between them serialises as a break. Each run now carries pdf.js's `hasEOL`
  (an EMPTY item that ends a line gives it to the run before it: 3 of 230 items on page 40 of the
  scan) and the layer puts a `<br>` after it, as pdf.js's own viewer does. Read in the WebView: the
  same selection copies `les
autres` with the `<br>`, `lesautres` without.
- **And the layer was font-size times too wide, on every PDF.** `textRunBox` multiplied pdf.js's
  `item.width` by the run's scale, but pdf.js gives that width already in page units: a 43-character
  line measured 3.3 page widths. Selection and highlight boxes now match the glyphs
  (`pdfTextGeometry.test.ts` pins the real numbers).

Not done, deliberately: range requests or streaming. The source is a blob already decrypted in
memory, read whole in ~60 ms for 13 MB; the document opens in ~220 ms. **Owed:** one look on the
installed app, which needs a build carrying this change; the numbers above were taken on the same
WebView, renderer and phone, but not inside the signed-in app shell.

### The pinch, and why it needs a focal point

A pinch cannot rasterise every frame, so the gesture is previewed as a CSS `transform: scale()` and
SETTLED on release to the nearest of `ZOOM_STEPS`, which is what triggers the re-render. That much
was enough to make pinching *do* something, and it shipped that way on 2026-08-07.

It was not enough to make it usable. Reported from the device the same day: the zoom grew but "ca
augmente pas a l'endroit qu'on veut". The column scaled about `origin-top` and nothing touched the
scroll, so the paragraph under the fingers slid away exactly as the zoom took hold - on a phone,
where the pinch IS how you aim, that makes the feature worse than the buttons.

The correction has two halves that must share one focal point, or the preview visibly jumps as it
hands over to the real zoom:

- **During the gesture**, `transform-origin` is the pinch midpoint in the column's own coordinates.
  Scaling about a point leaves that point fixed, so the preview tracks the fingers. Both rects are
  measured at `touchstart`, while `pinchScale` is still 1 - reading them mid-gesture would fold the
  preview's own transform back into the origin.
- **On settle**, the column is re-laid out at the new width, and only THEN can the scroll be
  corrected. `anchorScroll` in [`utils/pinchZoom.ts`](../../../../frontend/src/lib/utils/pinchZoom.ts)
  puts the same content point back under the same finger. It runs after `await tick()`, because
  before the flush the column is still the old width.

**The correction anchors on the pinched PAGE, not on the zoom ratio, and that distinction is the
whole reason this needed a second pass.** A ratio-based correction - content sits at
`(scroll + focal) / from`, lands at `content * to`, so scroll becomes `content * to - focal` - is
what shipped first, and it is only exact if every pixel of the document scales together. It does
not: the scroll container's `py-3` and the column's `gap-3` are fixed CSS lengths. Measured on
device at x3, page 2 sits at `12 + 1677 + 12 = 1701` where the ratio believes `3 × 583 = 1749`, so
the correction overshot by **48 px** - and by one more gutter-pair for every page deeper in, ~192 px
by page 8. So the settle records WHICH page was pinched plus the fraction within it
(`anchorFraction`, `nearestBoxIndex` for a pinch that lands in a gutter), re-measures that page's
box after the relayout, and scrolls by the measured difference. That is exact whatever the
surrounding chrome does, including the `mx-auto` centring margin that the ratio also got wrong
horizontally.

Two consequences worth keeping:

- **The transform transition must be suppressed while the settle measures.** The column animates
  back to `scale(1)` over 120 ms and `getBoundingClientRect` reports the *animating* box, so a
  measurement taken mid-transition reads part of the gesture's own preview. `settling` gates it.
- **The zoom buttons are the same anchored zoom, about the viewport's CENTRE** (`pageAnchor`, then
  `anchorScroll`; one `zoomAbout` in the component serves both). Until 2026-10-12 they changed the
  zoom and left `scrollTop` alone, so every page grew under a scroll that did not move and the
  reader landed at page / zoom. Read with real taps on the Mi 9T (`pic86.pdf`, from page 40): before,
  x1.5 / x2 / x3 landed on pages 27 / 20 / 14; after, page 40 at every step and back down, the
  position within the page within 0.0005 of a page; sharp 0.6-0.9 s after the tap, longest task
  0.26-0.36 s. A real tap on the icon's SVG stroke itself produced no `click` in that WebView
  (`input tap`; pointerdown and pointerup arrive, no click), one on the button's padding did - the
  rig taps the padding.
- The module is deliberately pure and tested rather than inlined: it is the seed of the shared
  gesture WP-VIEWER-1 wants, and the arithmetic is the part worth pinning. MiGallery's `PhotoModal`
  can keep the ratio form because it scales ONE bitmap about its centre with no unscaled chrome
  between content and container; a PDF is a scrolling column of independently rasterised pages, so
  it needs both the anchor and the scroll model rather than a global translate.

`nearestStepIndex` breaks a tie towards the LOWER step, because overshooting into a more expensive
re-render on an ambiguous gesture is the worse outcome. `anchorScroll` and `anchorFraction` return
their input unchanged (respectively `null`) on an area-less or non-finite box rather than `NaN` - a
`NaN` assigned to `scrollLeft` is swallowed by the DOM, which would make the whole correction fail
invisibly.

### The two viewers share one shell, and two zoom models (WP-VIEWER-1, 2026-08-11)

Asked for on 2026-08-07: *"c'est presque la meme interface, ca meriterait d'etre joli, pratique et
homogene"*. The image lightbox and the PDF reader did the same job - take over the screen, name what
is shown, offer download and close - with two independent implementations of every part of it.

[`FullScreenViewer.svelte`](../../../../frontend/src/lib/components/shared/FullScreenViewer.svelte)
now owns the portal, the backdrop, the card, the header (`headerLead` / `headerActions` snippets plus
a close button it draws itself), the safe-area padding top and bottom, the focus trap and Escape.
[`MediaLightbox`](../../../../frontend/src/lib/components/shared/MediaLightbox.svelte) and
[`PdfViewerModal`](../../../../frontend/src/lib/components/shared/PdfViewerModal.svelte) bring only
what is theirs.

**The drift the merge exposed is the argument for having done it.** Neither copy looked wrong on its
own, and side by side they disagreed about things a reviewer cannot see from one file: one close
button carried a raw `aria-label="Fermer"` next to `m.common_close_label()` on the other (plus a
literal `"Suivant"` and `"Image {n}"` - three untranslated strings, now
`media_lightbox_next_aria` / `media_lightbox_dot_aria`), and one card said `z-[300]` where the other
said `z-300`. Two copies of a dialog do not stay identical; they stay *plausible*.

**What the shell deliberately does NOT own is the content area**, and the reason is the same
difference the pinch section above is about. A photo is one bitmap centred in a box that must never
scroll - so `MediaLightbox` passes `lockTouch`, which puts `touch-action: none` over the whole card.
A PDF is a scrolling column of re-rasterised pages, and that same `touch-action: none` would kill the
one-finger scroll that is *how a document is read*. Giving the shell a prop to decide which layout to
be would only move the knowledge of both viewers into the one component that was supposed to know
about neither, so `children` is rendered as the card's flex child and each viewer supplies its own.

The gesture is shared as arithmetic rather than as a component, for the same reason:
`clampTranslation` and `zoomAboutPivot` join `anchorScroll` and friends in
[`utils/pinchZoom.ts`](../../../../frontend/src/lib/utils/pinchZoom.ts), so the module now carries
**both** models - the global translate for a single bitmap, the anchor for a paged column - with the
warning that they are not interchangeable. The lightbox's DOM reads shrank to one `panBounds()`
helper; everything else is pure and tested (36 tests, 20 of them new). `zoomAboutPivot` *resets*
rather than clamps the translation at the minimum scale, which is not a detail: a clamp would leave
a photo wherever a gesture ended whenever the arithmetic happened to land inside the bounds, and
"unzoom puts it back" is the one thing a user is entitled to assume.

**Drag-to-pan now exists on the PDF, for a mouse only.** A finger already panned - the pages live in
a real scroll container with `touch-pan-x touch-pan-y` - but a mouse had nothing, and at x3 a page is
wider than the window, so following a line meant hunting for the horizontal scrollbar. It moves the
container's own `scrollLeft`/`scrollTop` rather than a transform, so it composes with the zoom
instead of competing with it. **It must not steal a text selection**, and `PdfTextLayer` makes that
test honest rather than heuristic: the layer is `pointer-events: none` with `auto` on the spans, so
a pointer-down whose target is a span is a selection and one anywhere else is a pan.

### The browser took the pan gesture first, on every image in the app (2026-09-22)

Reported from the app: *"on ne puisse pas (sur PC en tout cas) se deplacer dans la visionneuse (le
fait de tenter de drag l'image la selectionne)"*.

An `<img>` is `draggable` by DEFAULT. Press on one and move, and the browser starts a drag-and-drop
of the picture: it paints the translucent ghost the reader read as a selection, and it stops
delivering pointer moves. `handlePointerMove` never runs, so `panTo` never runs, so nothing moves.
Zooming worked (a wheel event is not a drag), which is what made it read as a broken viewer rather
than as a missing refusal.

`select-none` on the transform wrapper does NOT cover it. Measured in a live engine 2026-09-22: an
`<img>` inside a `user-select: none` container computes `user-select: none` and still fires an
uncancelled `dragstart`. Text selection and the native image drag are two different gestures, and
only one of them was being refused.

The refusal is `ondragstart` **on the transform wrapper**, not `draggable="false"` on the image. The
content is `{@render children}` and five call sites pass their own markup - `PostMedia`,
`PostContent`, `MessageMediaRenderer`, `ConversationMediaPanel`, `ChatComposer` - so an attribute
each of them has to remember is one of them eventually not remembering it. The wrapper already owns
the zoom, the pan and the dismiss drag; it owns their competitor too, for whatever is rendered
inside it. `MediaLightbox.nativeDrag.svelte.test.ts` pins both halves and fails when the handler is
removed.

### The photo viewer takes MiGallery's frame, gestures and information panel (2026-09-27)

Decided by the user on 2026-09-27: Canari's viewers take what MiGallery's viewer learnt copying
Google Photos, **with an information panel of simple facts**. `MediaLightbox` (all five call sites)
now works like this:

- **The frame.** `FullScreenViewer` gained an `immersive` frame: black edge to edge at every width,
  no card. The bars float over the picture on a flat `bg-black/45`, with no blur and no gradient. A
  single tap hides them (`chromeHidden`), and Back sits on the LEFT. The PDF reader keeps the card,
  because a column of pages needs its header in the flow, above the text.
- **The title** is the date on one line and the time on the next ("Hier / 11:42"), from
  `formatViewerDateTitle` in [`utils/mediaViewerInfo.ts`](../../../../frontend/src/lib/utils/mediaViewerInfo.ts).
  That function is ported from MiGallery with its tests. A photo still in the composer has no date,
  so it keeps its file name as the title.
- **The gestures:**
  - a horizontal swipe follows the finger and commits past 25 % of the width or on a flick;
  - a downward drag shrinks the picture and fades the black ground, so the page shows through, and
    closes past 20 % of the height;
  - a swipe up opens the panel;
  - a double tap toggles 2.5x.

  Which gesture a touch is, and whether a release commits, is decided in
  [`utils/viewerGestures.ts`](../../../../frontend/src/lib/utils/viewerGestures.ts). That module is
  MiGallery's, where every threshold is explained. It replaced `lightboxSwipeDismiss.ts` (a bare
  110 px threshold, with no flick and no shrink). **The zoom is still `pinchZoom.ts`**, for the
  reason given in the WP-VIEWER-1 section above.
- **A snap lands on the transform's own `transitionend`, never a timer.** A snap that would not move
  anything, or a reader who asked for reduced motion, runs its continuation at once: a transition
  that does not happen fires no end event.
- **The information panel** is a bottom sheet on a phone and a 320 px right-hand column from `md`
  up; the picture narrows beside it. It shows the date, the sender and the file (name, then size
  and dimensions).
  - The sender is a `UserName` for a message. For a post it is `postAuthorName`, now shared with
    `PostHeader` so the two can never disagree.
  - **The dimensions are MEASURED** on the element on screen (`load` / `loadedmetadata` in the
    capture phase), whatever the sender declared.
  - There is no camera and no place: the media is encrypted, and it is compressed before it is sent,
    which drops its EXIF.
  - Escape peels the panel, then the zoom, then the viewer. A swipe down closes the sheet before it
    closes the viewer.
- **`formatFileSize` now uses the locale's decimal separator.** The panel printed "2.3 Mo" beside
  "1,2 MP" on the same line; every size in the app now reads "2,3 Mo" in French.

Measured 2026-09-27 on a local preview, in Chrome with real `TouchEvent`s at 393 px (touch) and
1440 px:

- swipes to next and previous;
- the spring-back of a short slow drag;
- the refusal past the first item;
- tap / tap and double-tap / double-tap;
- swipe up opens the sheet;
- down closes the sheet, then the viewer;
- mid-drag: scale 0.91 and ground at 65 % at 150 px;
- Escape order, and the arrow keys.

**Owed on the Mi 9T**: the feel of the thresholds on a real finger.

### Rasterising is right; losing the TEXT was not (2026-08-11)

Reported from the app: "avec la visionneuse pdf on ne peut pas selectionner le texte, ni rechercher,
tout a ete transforme en image". Both halves of that are accurate, and the first clause is a correct
description of a decision that has to stay - a bitmap is the only renderer Android's WebView has (see
above). But **rasterising costs the text only if nothing puts it back**, and that is a gap rather
than a price: pdf.js's own viewer draws the same bitmap and lays the real characters over it,
transparent and positioned. That is what `PdfTextLayer.svelte` now does, fed by
`PdfDocument.getPageText`.

The layer has to survive the zoom, which re-rasterises the page underneath it, and that is what
decides its units:

- **Every box is a FRACTION of the page box, never a pixel** ([`utils/pdfTextGeometry.ts`](../../../../frontend/src/lib/utils/pdfTextGeometry.ts)).
  One extraction then serves every zoom step, every column width and every device pixel ratio, and
  nothing is recomputed when a page re-renders. A pixel layer would have been tied to one particular
  rasterisation and silently misaligned at the next.
- **Sizes are `em` against a `font-size` set to the page HEIGHT**, so the whole layer scales with the
  page by CSS alone - no measurement, no `ResizeObserver`, nothing to go stale between a relayout and
  the next frame.
- **The glyph height is `hypot(t[2], t[3])`, not `t[3]`**, and the run's advance `hypot(t[0], t[1])`:
  read off the matrix entries directly, a run rotated 90° collapses to zero height. Rotated text in a
  PDF is not exotic - a page-margin watermark is usually exactly that.
- **A run whose box cannot be computed is DROPPED, not placed at the origin.** A pile of spans in the
  top-left corner is selectable text that belongs nowhere, which is worse than text that is absent.
  Same reason `asMatrix` checks the length instead of casting: pdf.js types these transforms as plain
  `number[]`, and a five-entry array cast to a tuple yields an `undefined` that arithmetic turns into
  `NaN`, which CSS swallows.

Two things about the DOM side. `horizontalScale` stretches each span onto the width the PDF says the
run occupies, because the browser lays it out in a substituted font and the **selection highlight
follows the span**, so without the correction the highlight drifts further from the glyphs with every
word. And the layer is `pointer-events: none` with `auto` on the spans only: the gaps between runs
have to stay transparent to the pinch and scroll handlers above, or a text-heavy page becomes
impossible to drag.

`getPageText` is separate from `renderPage` rather than returned with it because the two have
different lifetimes - a page is re-rasterised on every zoom step and its text never changes - and
because it is the cheap half, no canvas and no PNG encode, which is what makes it affordable for
every page merely on screen.

**In-document SEARCH is not this**, and is not built: it needs the text of pages that have never been
on screen, a match model across runs (a word is routinely split over several), and scroll-to-match.
The extraction this adds is its prerequisite, not its implementation.

**What the device check must assert is the ANCHOR, never that the zoom changed.** The first run
here passed on "width% 100 → 300" against a build the user immediately reported as zooming in the
wrong place. `tools/cross-client-harness/check-pdf-anchor.mjs` identifies a content point (page
index + fraction) before the gesture and re-locates it after, and it was validated as a negative
control against the unfixed build first: drift (395, 1370) px there, (-17, -49) with the ratio
correction, and the anchor correction closes the rest - measured (-0.8, -0.5) on device.

## Autolinking bare domains, and why the TLD shape cannot decide it (WP-LINK-1)

`postMarkdown.ts` and `messageDisplay.ts` both turn bare hostnames in user text into links. A
heuristic that asks "does this token END in something TLD-shaped" is wrong in French: inclusive
writing and elided forms produce endings that collide with real TLDs - `.es`, `.it`, `.re` and `.ne`
against `auteur.rice`, `cher.e.s` and the like - and no amount of narrowing separates them, because
the two really are the same string. An exact WHITELIST of the hosts worth autolinking sidesteps the
ambiguity instead of trying to out-narrow it: a token is a link because it is on the list, not
because it looks like one. `postMarkdown.test.ts` and `messageDisplay.test.ts` pin both directions.

## A media that cannot be shown says why, typed at the throw (2026-10-01)

Every failure but a retention purge read "Impossible de charger le media" (user, Mi 9T): offline,
deleted and damaged were one sentence with nothing to do about it. The cause is now decided where
the failure is SEEN, as a type, and every renderer reads it through one classifier.

| Thrown by `mediaBlobCache` | When | `mediaFailureCause` | Retry offered |
| --- | --- | --- | --- |
| `MediaUnreachableError` | `fetch` itself rejected (offline, DNS, TLS, dropped) | `unreachable` | yes |
| `MediaPurgedError` | 410 | `expired` | no |
| `MediaNotFoundError` | 404 | `not-found` | no |
| `MediaDecryptError` | the bytes arrived, AES-GCM refused them | `corrupt` | yes |
| `MediaDownloadError` (`status` field) | any other non-2xx | `other` | yes |

- **Only the `fetch` is wrapped as unreachable**: a request dropped from `mediaRequestGate`'s queue
  rejects with its own `AbortError`, which every caller already ignores once it is torn down.
- **A ciphertext that fails to decrypt is evicted from the Cache API** before the error leaves, or
  the retry would re-read the same damaged bytes and fail identically.
- **`MediaLoadFailure.svelte`** draws the icon, the sentence and "Reessayer" (44 px, `stopPropagation`
  so it never also opens the viewer); the BOX stays the caller's. `mediaFailureLabel` writes the three
  new causes once and takes each surface's own wording for `expired` and `other`.
- **Retry is an `attempt` counter the download effect reads**: in place, no reload. Used by
  `PostMedia` (card and gallery viewer), `MessageBubble` -> `MessageMediaRenderer`, and the
  conversation media panel's viewer; `SharedMediaThumb` names the cause on its tooltip.
- **`logMediaFailure`** is the one log line: `console.error` for a retryable cause, `warn` for a 404
  or a purge, which are answers rather than failures. `MessageBubble` and `SharedMediaThumb`
  logged nothing before.
- **A defect it closed**: `MessageMediaRenderer` took `loadError` and `mediaPurgedByRetention`, a
  purge set only the second, and the image and video branches tested only the first - a purged photo
  pulsed as a loading skeleton for ever. One nullable cause replaced the pair.

**A streamed video fails with the same types (#1295's reader).** `httpRangeSource` throws
`MediaUnreachableError`, `MediaNotFoundError` and `MediaDownloadError` exactly as a whole download
does (an aborted read stays an `AbortError`), and a `SegmentedMediaError` reads as `corrupt` - a
tampered, reordered or truncated segment - EXCEPT the faults `encoding` and `version`, which a NEWER
client wrote: those are `other`, and their cached bytes are kept, since an update reads them.
`PostMedia`'s stream path classifies and logs through the same two functions as its download path.

## A video is Canari's to play: `VideoPlayer`, never `controls` (2026-10-01)

> **Being replaced (owner, 2026-11-09): ONE shared player, one glass controls kit, one gesture map
> (tap = sound, hold = pause) for every surface, and the sound REMEMBERED per device** - the decisions,
> the kit and where the migration stands are in [video-player](video-player.md). What follows is the
> history each step of it keeps or retires; a surface already migrated is described there.

The viewers handed a clip to `<video controls>`, which is the ENGINE's bar: Android's grey strip
with its own "plein ecran" pill and download button on the Mi 9T, another one on iOS, neither themed
nor sized to a 44 px target. ONE component now carries every video the app shows (owner, 2026-11-09:
`InlineVideo` was folded into `VideoPlayer` as its `feed` and `chat` variants and deleted).

| Where | Component | What it is |
| --- | --- | --- |
| Feed card | `VideoPlayer variant="feed"` | Instagram-style: muted autoplay while on screen, the kit's speaker chip, its tap opens the viewer (2026-11-10; no expand chip) |
| Chat bubble | `VideoPlayer variant="chat"` | Discord-style: the flat white play triangle, no autoplay, its own sound (see below) |
| Single-media viewer, gallery viewer, chat viewer, conversation media panel | `VideoPlayer` | The full player |

- **A conversation's video plays when asked, not when scrolled to** (user, 2026-10-02, *"comme sur
  Discord"*): `VideoPlayer variant="chat"`. It shows its first frame with the flat white **play
  triangle**; **the triangle starts the video where it is, with sound of its own**;
  **a tap on the picture opens the viewer, whose player starts it** (owner, 2026-11-15; the expand chip
  of 2026-11-09 and the tap-is-the-sound rule are SUPERSEDED, and a press held pauses it). No `playWhileVisible`, no
  loop (it stops on its last frame and offers play again).
  **A conversation has NO app-wide sound button, and its videos never touch `videoSound`** (user,
  2026-10-02: *"le bouton mute ne devrait pas apparaitre dans les conversations ... quand on appuie,
  TOUS les boutons de la page changent"* - the feed's rule, one answer for every video, is right for
  the feed and was wrong where each video is its own). Its speaker, drawn once it has started, mutes
  that one video. The `chat` player is audible from the
  start (`muted = false`), neither reads nor writes the app-wide answer - so a feed that autoplays
  muted cannot open a conversation video silent - and the chat viewer and the conversation media
  panel mount `VideoPlayer soundScope="local"`: it opens audible and its bar button mutes that one
  video (`followVideoSound(video, 'local')`). The feed, its viewer and the reel review keep the
  `app` scope exactly as before. Post comments render no video, and the replied-to preview and media
  thumbnails are muted stills, so no other surface carried the button.
  **ONE MEDIA PLAYS AT A TIME, IN THE WHOLE APP - this replaces the same-day "several can play at
  once"** (user, 2026-10-02, after #1341: *"commencer une video doit en arreter une autre ... pareil
  pour l'audio, les vocaux"*). ONE module, `actions/playbackArbiter.ts`: every `<video>` and `<audio>`
  that can make sound registers on mount (`{@attach fromAction(arbitratePlayback)}`; `followVideoSound` for the viewer)
  and unregisters on destroy, and CLAIMS on its own `play` event, so a button, a native control and a
  programmatic `play()` claim alike. Every other media playing is PAUSED, not reset: it keeps its
  position, its own `pause` handler shows "play" again, no `ended`. Players: conversation video
  (`VideoPlayer` `chat`), voice note (`VoiceMessagePlayer`), audio attachment (`PostMedia`), feed
  video (`playWhileVisible`), the viewers (`VideoPlayer`, reels included). Not registered, so untouched:
  notification sounds, a call's streams, silent previews (`SharedMediaThumb`, `PickedMediaPreview`,
  the reel publish sheet's muted loop), the camera preview.
  Cases: **the feed's muted autoplay is AMBIENT** - it claims only against other ambient videos, a
  foreground media that starts pauses it, one scrolling into view does NOT start while a foreground
  media plays, and once nothing plays any more (`onPlaybackIdle`) the video on screen resumes, so the
  background never steals playback back; **a viewer opening** claims at once and, closing, hands the
  feed back (what the reader started inline stays paused); **a recorder** (`VoiceRecorder`,
  `reelRecorder`) calls `pausePlayback()` before it opens the microphone; **a refused `play()`** raises
  no `play` event, so it pauses nobody; **a page hidden** pauses nothing new (no `visibilitychange`
  listener). Calls are held off, so one starting is not wired - do it when they return. Tests:
  `playbackArbiter.test.ts` (video<->video, voice<->voice, video<->voice, feed<->conversation, viewer,
  recorder, refused play, unregister) and `VoiceMessagePlayer.svelte.test.ts`.
- **Opening a video full screen resumes where it is** (user, 2026-10-02: *"ouvrir une video en grand
  devrait reprendre la ou elle en est, pas au debut"*). The inline video and the viewer's player are
  two `<video>` elements, so the viewer started at 0. Several places open the viewer from an inline
  video (a chat bubble, a post, a post's gallery, a reel), so the position is not a prop threaded through
  each: the inline `VideoPlayer` (`feed`, `chat`) writes `currentTime` to `utils/videoResume.ts` as
  the reader opens it from the picture's tap, keyed by
  the media URL (both are handed the same decrypted blob URL), and `VideoPlayer` TAKES it when it
  mounts and seeks once on `loadedmetadata`, when there is a duration to seek in. **Taken, not read**:
  once the viewer has it, it is gone, so opening the same file later from somewhere that never played
  it (the conversation's media panel) starts at 0. **A clip that played to its end starts over** (a
  conversation's video does not loop; resuming on its last frame would end it at once). A streamed
  (MSE) `src` is minted per player, so it never matches and is not resumed. Verified in Chromium on a
  real clip: a chat video stopped at 2.6 s, the viewer opened at the same place and played on.
- **`VideoPlayer`'s bar**: play/pause, elapsed/duration, a seek bar (`role="slider"`, pointer
  capture so a finger leaving it keeps scrubbing) whose lighter fill is the range buffered under the
  playhead (`loadedSpans`, every loaded range since 2026-11-18), the app's ONE sound answer (`followVideoSound`), and full screen only
  where `document.fullscreenEnabled` - a capability, not a fallback. Every target is `ui-icon-button`.
- **The bar fades** after `CONTROLS_FADE_MS` (2.5 s) of playback without a touch, and a paused
  video keeps it. **It comes back on ANY MOUSE MOVEMENT over the player, and a tap ANYWHERE on the
  player toggles it** (user, 2026-10-02; **since 2026-11-09 the tap toggles the SOUND and only raises
  the bar** - [video-player](video-player.md#the-lightbox-on-the-kit-step-b)) - anywhere means the black around a letterboxed clip too: the
  tap listener used to be on the `<video>` alone, which a phone's landscape clip fills a third of.
  Only a mouse's `pointermove` counts; a finger's is a drag (a swipe, a seek) and shows nothing. A
  key or a pause brings it back too.
- **Keyboard**: the player is one tab stop (`role="group"`); space/k, arrows (+-5 s), Home/End, m,
  f (`videoKeyAction`). It stops the arrows from reaching `MediaLightbox`'s previous/next.
- **Inside `MediaLightbox`** the bar carries `data-video-controls`, which the viewer's swipe, pinch
  and pan treat like a `<button>` (`NOT_A_GESTURE`): a drag on the seek bar is a seek. **The `<video>`
  itself is no longer on that list** (2026-10-02): its native controls were what put it there, and they
  are gone, so a pinch, a pan and a swipe that start on the picture are the viewer's.
  The player's root carries `data-video-player`: **a TAP that starts there is the player's** - the
  viewer neither cancels its click nor toggles its own title bar - while a swipe from there is still the
  viewer's. Before, a tap on the black margins was the viewer's, so the controls never answered on most
  of the screen. Verified in Chromium on a recorded portrait clip in the open viewer: the controls fade,
  a mouse move over the side margin brings them back, a touch tap on the margin toggles them both ways;
  `MediaLightbox.videoTap.svelte.test.ts` is red on the old viewer.
- **The controls are an overlay on a zoomable, movable picture** (user, 2026-10-02: *"les controles
  devraient etre une ui par dessus l'element video zoomable et deplacable"*). The player sits INSIDE the
  viewer's transform wrapper, so zooming the wrapper scaled the control bar and carried it off the
  screen with the picture. A first answer - never zoom a video - was dropped the same day. Now the
  viewer reads whether its frame holds a `[data-video-player]` (`hostsPlayer`, a `MutationObserver`:
  the content is `{@render children}` and a gallery swipes from a photo to a clip) and, if so, **the
  wrapper keeps only the swipe and the dismiss, and the zoom and pan go to the `<video>` alone**
  through the custom property `--lightbox-zoom`, which `VideoPlayer` applies to the element
  (`transform: var(--lightbox-zoom, none)`). The bar, the play button and the poster are siblings, so
  they stay put above the picture. A photo is unchanged (the wrapper carries everything).
  **Wheel and pinch zoom a video and a drag moves it; a CLICK or a DOUBLE-TAP does not start a zoom**
  (user, same day: a tap on a player toggles its controls) - a double-click still RESETS one. The
  `zoom-in` cursor is not offered over a video. **The click that ends a mouse pan is swallowed**
  (`panMoved`), or every drag would toggle the controls. Verified in Chromium on a real clip: five wheel
  ticks take the picture from 320 to 2560 px wide while the bar stays at 1000x84 in the same place, a
  drag moves the picture 80 px, the controls do not toggle, a double-click only resets.
  **Owed: a pinch and a one-finger pan on a phone** - the touch path is read from the code and tested
  for its taps, not exercised with fingers.
- **No native poster, ever.** `poster` stays `TRANSPARENT_VIDEO_POSTER` (the WebView's grey play
  button), and `VideoPoster` - Canari's ink-to-scrim gradient and an amber play disc - covers the box
  until `loadeddata` says the first frame is in the element. The inline variants do the same, and the
  card's loading box IS that poster rather than a flat black one.
- **A streamed `src` reaches the element untouched.** `VideoPlayer` appends `#t=0.1` only for an
  inline variant on a decrypted file (`streamed` off): never on an MSE URL, never in a viewer.
  A viewer opened while the card is still STREAMING has no `blobUrl` yet (an MSE URL feeds one
  element) and shows the poster until the last segment fills it.
- **A chat video is the shared `VideoPlayer` (`chat`) now**, like the feed's, instead of a `<video controls>` in the
  bubble; the bubble's viewer is `VideoPlayer`.
- **Every video LOOPS, like Instagram's** (user, 2026-10-01): the `feed` variant loops (a conversation's does not), and
  `VideoPlayer`'s `loop` prop defaults to true. A looping element never fires `ended` and never
  pauses, so nothing in the bar can stick at the end: the time reads from 0 again on the next
  `timeupdate` and the fade keeps running. Both are pinned by tests.
- **A tap's FOCUS must not raise the controls** (Mi 9T, 2026-10-01): the player is focusable, a tap
  focuses it, and `focusin` ran before the `click` - so the controls came up on the focus and the
  click read them as up and hid them, and the first tap on a playing video did nothing visible.
  Chromium on the desktop never showed it, because the player was already focused. `focusin` now
  raises them only for keyboard focus (`:focus-visible`).

**THE SEAM CANAREELS (C7) BUILDS ON.** A reel plays in the feed and a touch opens a full-screen
vertical viewer that swipes to the next ([backlog](../../backlog.md)). `VideoPlayer` assumes no feed,
post or lightbox: it takes a `src` and the box classes, owns its bar, keyboard and fade, and reads
the app's one sound answer. The two things such a viewer brings itself are the gesture exclusion
(`data-video-controls` is the attribute to honour, as `MediaLightbox`'s `NOT_A_GESTURE` does) and
one-video-at-a-time, which `followVideoSound` already gives every element it is on. **Built
2026-10-02** ([reels](reels.md#watching-the-feed-card-and-the-full-screen-viewer-c7)), with one
correction to "one per reel": a mounted player CLAIMS playback, so the viewer mounts ONE, for the
reel on screen, and its neighbours draw the poster.

## A reply to a reply starts with a mention token (2026-11-07)

**What a mention is.** Only the stored token `@[<64-hex user id>]` (`formatMentionToken`) is a mention:
`MentionComposerInput` draws it as a chip and serialises a chip back to it, `PostMentionLink` renders it
as a profile link, and social-service resolves it (`extractMentionUserIds`, `mentionRecipientsOf`) to
notify its target. Top-level comments and replies share every one of those paths (`CommentComposer`,
`CommentItem`, the server): a mention PICKED in either works the same. A typed `@First Last` is plain
text everywhere.

**The defect.** `PostComments.initiateReply` pre-filled `@${name} ` as text when replying to a reply,
so every such reply carried a dead name. Fixed by `replyMentionPrefill` (`posts/commentAuthor.ts`),
which pre-fills the token instead; `cancelReply` undoes it only while untouched.

**Anonymous and association parents (decision, 2026-11-07).** Nothing is pre-filled: an anonymous
author is never named or mentioned, even for the writer or a moderator who is served the account, and
an association has no person to mention. A reply to a top-level comment pre-fills nothing either (the
"in reply to" line names it). Pinned by `PostComments.thread.svelte.test.ts`.

### The caret after the prefill, and ONE token grammar (2026-11-30)

**The defect.** Seen on production: `Super film@[<64 hex>]`. `CommentComposer.focus()` only focused the
`contenteditable`, whose caret starts at offset 0, so the reader's typing landed BEFORE the pre-filled
token and was stored glued to it (`text@[id] `). The renderer then refused it: `mentionTokenInTextRegex`
carried a lookbehind `(?<![[\w@./&#(])` copied from the hashtag pattern, so a token glued to a word
showed as raw hex, while the server's `MENTION_TOKEN_RE` (no lookbehind) notified the person anyway.

**The fix, two halves.** `focus()` now places the caret at the end of what the box holds
(`setSelectionRange(value.length)`), pinned by `CommentComposer.svelte.test.ts`. And
`mentionTokenInTextRegex` is the same grammar as `MENTION_UUID_TOKEN_RE` and the server's
`MENTION_TOKEN_RE`, so a token that is drawn is a token that notifies, in post markdown, comments, chat
(`splitTextWithMentions` never had the guard), notification rows and previews. Stored comments are fixed
by the renderer alone, no data repair.

**Why dropping the word-character guard is safe, and what stays guarded.** It protected the HASHTAG
pattern (`a#b`, `&#169;`, URL fragments) and an e-mail's `@`; the hashtag pattern keeps its own. A token is
`@[` plus exactly 64 hex plus `]`: no e-mail, URL or entity. What still matters for a token is kept, in ONE
source (`MENTION_TOKEN_IN_TEXT_SOURCE`, `utils/mentions.ts`): not directly after a backslash (`@[id]`,
escaped) or `[` (a link label holding the token, which would nest a link), and `preprocessPostMarkdown` leaves code spans and
fences literal. `@@[id]` draws the token after a literal `@`. Pinned by `mentions.test.ts`.

**One grammar, asserted.** The renderers (post markdown, chat `splitTextWithMentions`, the notification row,
`extractMentionUserIds`) all build from that source. The server's `MENTION_TOKEN_RE` (`push-content.ts`) cannot
import it, so `mentionGrammar.test.ts` reads it and asserts the same source. The one deliberate
difference: the account-erasure SQL (`account-erasure.ts`) redacts a specific id wherever the literal
`@[id]` appears, guard or not (erasing more is the safe side), asserted there too. Residual: the server
does not know markdown, so a token typed inside a code span notifies though it is not drawn; the picker
never writes one there.

**The caret.** `locatePlainTextOffset` treated a mention chip as an atom but always returned the index BEFORE
it, so a value ENDING in a chip (`hi @[id]`, a kept draft) put the caret in front of it and brought the bug
back; it now mirrors the emoji branch (`remaining === len ? index + 1 : index`). Every caller of
`setPlainTextSelection` (ChatComposer's caret restore and end-of-text, MarkdownComposerField's snapshot)
wanted exactly that position, and a caret in front of a chip they had just finished was wrong for them too.

## Comment media (image + GIF)

A comment can carry one image or GIF (encrypted and uploaded by the publish queue since 2026-12-06,
[the other composers](#the-other-composers-on-the-same-queue); the composer only prepares it),
stored as a `PostImageRef`). Three entry points, all funnelled through one `stageMediaFile` helper:
paste, the in-app GIF picker (`GifPickerModal`/KLIPY - fetches the chosen `.gif` bytes), and the
Android keyboard's GIF button (the `canari-keyboard-media` event; only the focused comment box
handles it). GIFs are uploaded as-is - never canvas-compressed, which would flatten the animation.

**The picker's path reads the bytes through Canari since 2026-10-18.** A picked GIF's bytes are
read (`fetchGifFile`, `gifMediaProxy.ts`) so they can be encrypted before upload - unlike a GIF in
**chat**, which is sent as its URL. They come through chat-delivery's GIF relay
(`/api/mls/gifs/media`), so KLIPY's CDN no longer sees the person attaching it
([chat](chat-gif.md)). Before that the
bytes were fetched from `static.klipy.com` directly, so `connect-src` had to list that host, and
listing only the search API (`api.klipy.com`) once blocked every picked GIF while leaving the grid
visible: the failure and the one-definition policy that replaced three copies are on
[cloudflare-edge](../../infrastructure/cloudflare-edge.md#the-origin-policy-is-stated-once),
guarded by `frontend/src/lib/security/csp.test.ts` (the host stays listed for a tab on an older
bundle). The keyboard path is unaffected - it is handed the bytes directly.

**All three paths report their failure.** Each one ends in a toast (`post_comment_gif_fetch_error`
for the CDN fetch, `post_comment_media_error` for the encrypt/upload and the keyboard decode), and
the console line separates the causes the shared message cannot: a refused connection throws a
`TypeError`, a served error throws `HTTP <status>`. Before that, a failed attachment was a
`console.error` and nothing else, which is why a blocked host read as a dead button for weeks.

## Reply with an imported image (2026-11-09)

Owner, 2026-11-09: *"Est-ce qu'on pourrait repondre a un post avec une image ? Comme un gif, mais importe."* The comment already carried one image or GIF (above), so the lead's decisions (reversible) were small:

- **One image per comment, optional text, no video.** An image button (`ImagePlus`, 44 px, label `post_comment_add_image_label`) sits beside "GIF" in `CommentComposer`. On the iOS app it opens the native library (`pickNatively('library')`, as the post composer does); elsewhere a hidden `<input accept="image/*">`. Both feed the SAME `stageMediaFile` as paste, the GIF picker and the keyboard: `IMAGE_COMPRESS_PRESETS.comment`, client-side CEK, class `archive`, shown in the thread exactly where a GIF shows (`CommentMedia`, same media viewer).
- **Not published before its picture is up** (since 2026-12-06 the queue sends the comment AFTER the picture, under a client id): the send button waits on `preparingMedia` (the compression). A picture that could not be prepared keeps its file and shows a row with "Retry" (`comment-media-failed`), no second pick.
- **No camera button** in this step: the in-app `CameraOverlay` is bound to the post destinations; a photo is taken in the OS camera app and picked from the library.
- **Server**: `AddCommentDto.media` was `@IsObject()` alone, so any shape was stored. It is now `CommentMediaDto` (`dto/post.dto.ts`): optional `type` that must be `image`, `mimeType` matching `image/*`, `size` 1..16 MiB (`COMMENT_MEDIA_MAX_BYTES`), bounded `mediaId`/`key`/`iv`/`fileName`, integer dimensions, base64 `placeholder`; `encoding` is not declared so `whitelist` drops it. Pinned by `comment-media-dto.spec.ts`. The uploader is NOT checked at write, as for a post's media (only a reel's blob is claimed); the media service deletes only an object whose recorded uploader matches (`commentMediaOwners`), so a cited foreign blob cannot be deleted through a comment.
- **Deletion and moderation need nothing new**: a deleted comment, its tombstone and its subtree release their media (`commentMediaIds` in `deleteComment`), the idle sweep and erasure already count a comment's media, and a reported comment is served with its `media` like any other. No migration.
- **The picture must be the writer's own upload** (review, 2026-11-09): ids are not secrets, and deleting a row that cites a blob releases it to the idle sweep, so a comment or a post citing SOMEBODY ELSE'S id could get that blob deleted under its owner. `PostMediaRetentionService.assertOwnMedia` asks the media service (`POST media/internal/owned`, read-only, `MediaService.ownedBy`: unknown, purged, public, form-file and pre-ownership objects are refused like a reel claim) before `addComment` and the non-reel branch of `createPost`: `400` when refused, `503` when the media service cannot say. `updatePost` checks the same way, for the editor (the post's author alone may edit) and only the media ids the edit adds (ones already on the post are not asked again).

## Routes

| Route | Description |
|---|---|
| `/posts` | Main feed |
| `/post/[postId]` | Single post page |
| `/posts/new` | Create post form |
| `/notifications/requests` | The author's inbox of republication requests (D38b): accept or refuse an association's request to carry a personal post |

## One catch said seven things

A member reported on 2026-09-21 that a post would not publish from their phone. The app had told
them "Impossible de publier le post", and that was everything anyone had.

**The server could add nothing**, and settling that took two log reads: no `POST /api/posts` reached
nginx in the hour read, and `social-service` logged no error - so nothing server-side refused a post
in that window, and the trail was structurally empty.

**AND THE WINDOW IS THE LIMIT OF WHAT THAT PROVES.** Prod's containers restarted 2026-09-20 21:46
UTC, `docker logs` keeps nothing from before a restart, and the report did not carry a time. So the
hour read is the hour the report arrived in, not necessarily the hour the attempt was made in: the
reading rules out a server refusal DURING IT and says nothing whatever about an attempt outside it.
Stating it as "the request never left the device" is one step further than the evidence goes - the
same class of claim as one that names a mechanism without showing it gone. What is actually
established is narrower and still decides the work: **no post creation has ever been refused by this
server in any window anyone has read** - 7 days of prod logs hold exactly one `POST /api/posts`, a
`201`, and it was the rig's own.

A rights hypothesis was tested directly on 2026-09-21, because the first report came from an account
that could post when tried again as an admin. It is REFUTED: `posts.controller.ts` computes
`anonymous = !!body.anonymous && !body.associationId` and never consults `isGlobalAdmin`, the
composer offers "Anonyme" to everyone with no capability check, and a non-admin account driving the
real composer on the local prod copy published anonymously with a `201`. Neither half of the stack
gates it.

**AND IT WAS RE-RUN ON THE REPORTED SURFACE, WHICH IS THE HALF THAT MAKES IT EVIDENCE.** A browser
on a workstation is not what failed; an Android phone was. So the same drive was repeated on A1 -
`versionName=0.18.17`, the exact build of the report, a non-admin account, reversed onto a full copy
of production - and the row landed with `anonymous = t`. Identical on both surfaces.

So the class is NOT "anonymous posting is broken in 0.18.17", and no fix to the publish path is owed
or would have anywhere to go. What remains is one member, one attempt, and seven candidate stages -
which is exactly the shape the typed errors above were written for. **The composer now names its own
stage, so the next occurrence arrives with the answer attached instead of costing a day of log
reads that the retention window may no longer cover.**

`publishPost` can fail seven ways, and **five of them already carried a translated sentence at the
throw**:

| stage | cause | the sentence that existed |
| --- | --- | --- |
| `moderation` | the account is restricted | `post_action_not_allowed` (via the caller) |
| `content` | no text and no media | `post_create_content_required` |
| `mediaToken` | no upload token | `post_create_image_token_error` |
| `mediaUpload` | compression or upload threw | none - dev prose |
| `poll` | a poll with no question or under two options | `post_create_poll_requires_options` |
| `form` | the form attachment with nothing selected | `post_create_form_required` |
| `createPost` | the API refused | none - dev prose |

One `catch` replaced all five with the blanket line, and logged the cause at `Log.d` - debug - in a
file that already used `console.error` for a dropdown that would not load. **The one failure a
reader reports was the quietest line in it.**

The repair is the rule that governs every other seam here: **classify at the THROW, as a type**. The
five sentences are `LocalizedError`, which `utils/localizedError.ts` already existed for and which
`muteCheck.ts`'s own docblock had already named as the answer. Moderation is a `MutedError`, because
its message is dev prose and each screen picks its own line. `posts/publishFailure.ts` maps them,
and the composer records a `PublishStage` so the console names WHERE - a value, not a stack, because
the line has to be readable in an in-app log export from a phone.

**A transport failure is not a refusal, and one screen was saying it was.**
`PostCard.handleReaction` wraps `assertNotMuted()` - which ASKS the server - and showed
`post_action_not_allowed` for anything it threw. A reader whose radio dropped was told they are
restricted by moderation: not merely vague, but false and about them. That third call site is why
the mapping is a shared module rather than three inline ladders, and why its fallback is a required
parameter: "could not publish", "could not comment" and "action not allowed" are three screens and
no default is right on all three.

What deliberately keeps the fallback is a refusal from the write itself and anything the media
pipeline throws - English dev prose, for the console, and no distinction a reader can act on.

`publishFailure.test.ts` pins the mapping, including the two sentences that are ABOUT THE READER and
must not be said when they are not true.

### What the next report actually named, and the two defects under it (2026-09-23)

The reporter retried twice and **the edge log settled it without a phone, a database or the rig.**
`docker logs infrastructure-frontend-1` - nginx runs in the frontend container, there is no `nginx`
one - holds **four** `GET /api/moderation/me/mute-status` for the whole day, and `assertNotMuted`
has exactly three callers, so **every one of them is a write about to be attempted.** Two were
followed by a `201`. The other two are one device on `0.18.14` at 19:12:32 and 20:03:07 UTC, and
that device sent **no `POST /api/posts` all day.** Each is 15 s to 2 min after the composer mounted,
which its two loads make visible (`GET /api/forms` **and** `GET /api/associations/me/list`).

That collapses the seven stages to two without any client instrumentation at all:

| stage | how it died, from the wire alone |
| --- | --- |
| `moderation` | `200` and **51 bytes**, which is exactly `{"isMuted":false,"mutedReason":null,"mutedAt":null}` - the muted shape carries a date and is longer |
| `content` | unreachable: the Publier button is disabled on the identical predicate |
| `mediaToken` | `getToken()` is read per upload (it was a mount-time copy until 2026-10-05, which expired after 15 min and showed as a session error), so the branch is skipped |
| `mediaUpload` | no `/api/media` write from that device, and `compressImage` cannot throw - every failure it has is a typed passthrough, so an upload would have been attempted and logged |
| `createPost` | never sent |

**The reporter then named it himself: he was making a poll.** So the cause is `poll`, and the two
things wrong here were never the publish path - they are the two below.

**FIRST: THE COMPOSER PAID A ROUND TRIP TO LEARN A FACT IT HELD.** `publishPost` opened with
`await assertNotMuted()` and only afterwards checked content, poll and form - three preconditions
sitting in its own `$state`. That is the rule this repository states everywhere else: **never learn
by failing what a fact could have told you.** `posts/composerReadiness.ts` answers all three first,
and it is the ONE spelling of the button's rule (`hasContent`); the poll's own rules moved to
`posts/pollDraft.ts` with the editor rewrite below, so the payload builder stopped re-deriving the
option count a second time.

**SECOND, AND IT IS WHY THE REPORT CARRIED NO SENTENCE: THE ERROR BANNER ERASED ITSELF AFTER FIVE
SECONDS.** A timer decided when the reader had finished reading, and on a phone the keyboard can
still be covering the banner when it goes - leaving a composer that does not publish and says
nothing, which is the whole of what a member is then able to report. It is now cleared by the reader
(a dismiss button) or by the next attempt, never by a clock.

**AN ABANDONED TOGGLE NO LONGER COMES BACK (2026-10-01).** `includeForm` is still the one attachment
an account can be unable to satisfy - this reporter's `GET /api/forms` answered `[]`, and the card
then says so and offers "create a form" - but it used to be PERSISTED: both toggles were restored from
the draft, so a card opened and left empty returned silently at the next composer open and, for the
form on an account with none, refused every publish. `withoutAbandonedAttachments`
(`posts/postComposerDraft.ts`) keeps a toggle only when the reader put something in it - a poll with a
question or an option, a form with a choice - and `isPostComposerDraftWorthKeeping` is the ONE rule
for the auto-save and the restore alike, so a draft that held only empty toggles is neither saved nor
restored. Pinned by `postComposerDraft.test.ts`.

**THE DRAFT IS OWNED BY THE ACCOUNT (2026-10-06, iPhone reading of `alpha.4`).** `canari_post_composer_draft` was ONE value per device and never cleared on sign-out, so account B opening "Nouvelle publication" landed on "Brouillon restaure" holding account A's text. It is now `canari_post_composer_draft:<userId>` (`postComposerDraftKey`): a switch hides the other account's draft rather than erasing it, and the author finds it again - no sign-out hook, no timer. The two old unkeyed keys (`canari_post_composer_draft`, `canari_post_draft`) have no provable author, so every draft access DROPS them and logs `[POST_COMPOSER] dropping unowned ...`; they are never adopted. With nobody signed in the draft is neither read nor written. Same class, enumerated and left alone on purpose: `canari_recent_emojis` and the skin tone (a device preference, no authored text), `canari.keyboardHeight.v1` (a measurement of the device), `canari_post_new_form_id` and `canari_pending_contact` (`sessionStorage`, one tab, consumed on the next page). Not `canari_pending_direct_peer`: it STARTS a conversation, so it carries the account that asked and is dropped for any other ([chat](chat-channels-and-membership.md)). Pinned by `postComposerDraft.test.ts`.

## The blocks preflight erases

A reader reported on 0.18.17 that a post read nothing like what had been written: "the dashes do not
appear and the line breaks do not exist". **The markdown pipeline was measured and is not the
culprit** - `preprocessPostMarkdown` plus marked turn that post into exactly the `<p>`, `<ul><li>`
and `<hr>` the author meant, hard breaks included. Two lines of Tailwind preflight then erase it:

| preflight | what the reader loses |
| --- | --- |
| `ol, ul, menu { list-style: none }` | the dash typed in front of every item, and its indent |
| `*, ::before, ::after { margin: 0 }` | every gap between blocks - a list after a sentence, a rule after a list |

`[&_p+p]:mt-3` was the only gap anyone had ever restored, and it matches a paragraph after a
PARAGRAPH. Nothing else had one.

**`ProfileBioMarkdown` was correct by accident**, because it happened to spell `[&_ul]:list-disc
[&_ul]:pl-5` in its own class string - so the profile bio rendered a list while the post, the
most-read surface in the app, did not, and neither did a comment. That is the shape worth naming: a
rule written into one class attribute is a rule the other surfaces cannot inherit, and nothing tells
the author of the next renderer that it was ever needed.

The rules are now stated ONCE, on `.post-markdown` in `app.css`, and all three renderers
(`PostContent`, `PostComments`, `ProfileBioMarkdown`) wear it. What a component still owns is what
legitimately differs: heading sizes, font size, and the comment's `[&_p]:inline`.

`postMarkdownBlocks.test.ts` asserts the half a stylesheet cannot assert about itself. It sweeps
every `.svelte` under `src` for `<SvelteMarkdown`, requires the class on each, and refuses a
component that re-spells a block rule inline - so the fourth renderer cannot be born without it.
Verified red against the pre-fix comment renderer, green after.

An `hr` is the one case where preflight is not the whole story: it keeps `border-top-width: 1px`, so
the line was always visible. It was the zeroed margin that welded it to the sentences on both sides,
and `color: inherit` that made it as heavy as body text - hence `var(--cn-border)` rather than
`currentcolor`.

## One row per option, an identity on each, and a cap the server applies (2026-09-23)

The composer above named its stage; this is what the stage was ABOUT. The post surface asked for a
poll's options in ONE textarea, newline separated, labelled "Options (une par ligne)" - so the
structure of the data lived in the label. A reader who typed `Oui, Non` wrote one option and was
refused, and **the app already contained the answer**: `PollComposerModal`, the channel composer,
has had one input per option with a `+` and a bin since it was written.

`PollOptionsEditor.svelte` is now that editor, mounted by both surfaces, and `posts/pollDraft.ts`
holds the rules it is judged by. Two settings the server had always accepted arrive with it: a
CLOSING TIME, which `PostPolls` has been able to render and count down for as long as it has
existed and which nothing on a post could set, and a CAP on how many options one voter may pick.

### An option is an id and a label, and that is what a vote is cast against

The rows were `string[]` for about an hour of this work, with the editor holding a parallel array of
row ids so `{#each}` could key on something stable. That is two arrays that must stay the same
length, resynced by an `$effect` - and it made the real defect underneath impossible to fix:

**EDITING A POST EMPTIED ITS POLL.** `EditPostForm` sends the poll's id back under a comment reading
"preserved to maintain vote history". It preserved the id and nothing else. The tallies live in
`option.votes` and `votesByUser`; `updatePost` rebuilt each poll from the payload alone; `whitelist:
true` strips any tally a client tries to send back; and `PollOptionInputDto` had no `id` field, so
every save minted fresh option ids that could not have matched anything anyway. Correcting one word
of a question reset the poll to zero, with the id intact to suggest nothing had been lost.

So identity lives on the option (`PollDraftOption`), the DTO accepts it, and
`PostsService.normalizePolls` - ONE function, where the create and the update path each carried the
same map - carries votes across an edit BY OPTION ID. A renamed option keeps its votes, a deleted
one takes them with it, and `votesByUser` is DERIVED from what survived rather than copied beside
it, because two stored copies of one tally is how they come to disagree.

### Three places state the cap, and only one of them is not advisory

| where | what it decides | what happens if it is wrong |
| --- | --- | --- |
| `pollDraft.ts` | what may be COMPOSED | the author writes a poll that contradicts itself |
| `pollVote.ts` (`nextPollSelection`) | what may be SELECTED on the device | a tap does something the poll does not allow |
| `post-interactions.service.ts` | what may be RECORDED | anyone with `curl` decides |

`votePoll` enforced NOTHING until this day. `multipleChoice: false` was a rendering convention -
radio inputs send one id, so one id is what arrived - and a request that sent five recorded five
votes on a single-choice poll. A closed poll only ever had its buttons hidden. And an option id
belonging to no option of that poll cast no vote but WAS written into `votesByUser`, so it came back
to every reader as part of somebody's answer. All three are refusals now
(`post-interactions.vote-poll.spec.ts`), and the card stops offering a tap it knows will be refused
rather than learning by the 400.

### One selection array, several polls

`selectedOptions` on `PostCard` is flat across every poll on the card, which was invisible while a
post could only carry one: a tap on a single-choice poll replaced the whole array - clearing the
reader's answer to the poll beside it - and `submitVote` then sent that other poll's ids to THIS
poll's endpoint. `selectionIn(poll)` splits it once, on both sides of the write, which is also what
makes "two answers max" count the right answers.

## A deadline that arrives while the card is on screen (2026-09-24)

`PostPolls` takes `isOver` as a PROP and does not own a clock - the two callers' deadlines come
from different clocks and only the caller knows whose (COMM-15). What neither caller did was notice
the deadline ARRIVING. `PostCard` spelt it `new Date(poll.endsAt).getTime() <= Date.now()`, read
during render: `Date.now()` is not reactive, so the answer was true of the instant the card
happened to be drawn and nothing re-ran it. `ChannelPoll` read the server's `closed`, which is
stamped at hand-out and likewise never re-read. Either way the vote form stayed live after the poll
had ended, and the reader learnt by being refused with a 403 - **learning by failing what a fact
could have told us**, when `endsAt` was sitting in the payload the whole time.

Three pieces, and the split is what makes it testable:

| Piece | Where | What it is |
| --- | --- | --- |
| `pollDeadlinePassed(endsAt, at)` | `posts/pollVote.ts` | pure; the instant is a PARAMETER, never `Date.now()` |
| `msUntilPollDeadline(polls, at)` | `posts/pollVote.ts` | pure; the wait to the EARLIEST deadline still ahead, or `undefined` |
| `pollDeadlineClock(polls)` | `posts/pollDeadline.svelte.ts` | the rune wrapper: one `setTimeout`, cleaned up on unmount |

**ONE TIMER PER CARD, NOT ONE PER POLL**, because the feed scrolls and a card can carry several:
only the earliest deadline ahead is interesting, and when it lands the effect runs again and finds
the next. A card with no deadline schedules nothing at all, and an unparseable date yields
`undefined` rather than a `NaN` delay, which `setTimeout` would treat as zero and spin on.

**Whose clock, and which direction it may be wrong in.** The delay is computed from the deadline the
SERVER sent, against this browser's clock. That is safe here in a way the old comparison was not,
and the difference is not one of degree: a skewed comparison produced a permanent "still open", while
a skewed delay moves the closing moment by a few hundred milliseconds once. The flip is one-way - it
only ever adds closure - and the server stays the authority on whether a vote is taken.

Every instant in `pollVote.test.ts` is a literal, which is the campaign's standing rule for tests
and also the defect itself restated: the old code took its instant from a wall clock at render time.

## A poll option is free text, so it can only wrap (2026-09-23)

`PostPolls.svelte` is the ONE presentation for both surfaces that carry a poll: a post's poll card
and, through `ChannelPoll.svelte`, a community poll. Its option row carried `truncate` on the label,
which is `white-space: nowrap` - one line, ellipsis, whatever the text is.

That holds only if the label is short, and nothing makes it short. An option is free text typed by
the author (`PollSection`'s textarea, one row per option since later the same day), and the real
poll that surfaced this asked
which charity to give to: eight association names, seven of them longer than the box. Measured on
the component at a 360px-wide container, the label gets what the row leaves it - the 20px selection
icon, its 12px gap, then the percentage (`min-w-[2.5rem]`) and the count badge on the right - which
is under 200px. Every entry became `Confedera...`, `Gustave R...`, `Action con...`: the options were
not merely ugly, they were **indistinguishable from each other**, which is the one thing a ballot
may not be.

The label now wraps (`wrap-break-word`, `leading-snug`) and the row grows to two lines when it must;
`items-center` already kept the icon and the counters centred against a taller label. Verified by
mounting the component at 360px: eight labels, four of them on two lines, `scrollWidth` equal to
`clientWidth` on all eight - nothing clipped. The percentage moved from `text-text-main/60` to the
measured `--text-muted` token in the same pass, since a dimmed main colour was the darker of the two.

**The rule this leaves**: `truncate` is a promise that the container is authoritative and the text is
expendable. That is true of a filename in a chip or a voter name in a fixed-width tooltip; it is
never true of content the user wrote for other users to READ AND CHOOSE BETWEEN.

## "Share" confirmed inside a menu that had already closed (2026-09-27)

`PostActionsMenu`'s "Partager" row copied the post's public link, then flipped itself to a
checkmark and "Lien copié" for 2 seconds - a pattern copied from the forms list's inline share
button. But every row in this menu is wired through `pick()`, which sets `open = false` in the
same synchronous handler that runs the row's own action. The checkmark change and the menu's close
land in the SAME reactive flush, so the row only ever painted its confirmed state for the 150ms
`transition:slide` outro before the whole menu unmounted - not the 2 seconds the timeout intended.
User-reported: the row visibly flashed "Lien copié" (confirmed on `A1`, Chrome, web) but vanished
too fast to register as a confirmation - reported as "ça sert à rien" ("it's useless").

The fix moves the confirmation OUT of the menu: `sharePost` now shows a `showToast(...,'info')`
after the copy resolves, the same mechanism `chat_message_forwarded` and `common_download_saved`
already use, so it survives the menu closing. The in-menu `copiedLink` state and its `Check` icon
are dead code once the menu that hosted them closes before the timeout can matter, and are removed.

**The rule this leaves**: a confirmation that depends on the thing which triggered it staying
mounted is not a confirmation once that thing tears itself down as a matter of course - closing on
every pick, here. Feedback for a one-shot action needs a home independent of the control that fired
it. `copyPublicShareLink`'s rejection path was also a swallowed `void` with no log; it now logs
through `Log.d`, same as `copyId`'s own clipboard refusal.

## The "who reacted" list: a tap reacts, a hold shows who - Discord's gesture (2026-10-01)

**Decided by the user on 2026-10-01**, for messages and posts alike: *"appui simple pour reagir sur
une reaction existante, et maintenu pour voir qui a reagi"*, and *"la liste des gens ayant reagi doit
disparaitre des la prochaine action (scroll etc.)"*.

**What it replaced.** The 2026-09-30 version opened the list on HOVER for a mouse and on a 450 ms
hold for a finger. Hover meant a mouse opened the list on its way to every click, so reacting and
asking "who" were still the same gesture - *"on reagit et on regarde qui a reagi avec la meme action,
ca cree des problemes"*.

- **`actions/reactorsTrigger.ts` is the one gesture, for every pointer, a mouse included**: a tap
  toggles the reaction; a 450 ms hold (`LONG_PRESS_MS`, main button only for a mouse, cancelled past
  10 px of travel or when the pointer leaves) opens the list, and the click that ends the hold is
  swallowed in capture, so a hold never reacts. **A mouse hovers again since 2026-10-05** (user, on
  desktop): `HOVER_INTENT_MS` (400 ms) of resting opens the list, leaving or blurring closes it
  (`close` in the action's params), keyboard `:focus-visible` rests the same way, and the badge
  carries `aria-describedby` to the panel while it is open. What made the 2026-10-01 hover wrong - a
  list opened on the way to every click - is what the delay and the press (which cancels the rest)
  prevent; a touch never hovers and keeps the hold alone.
- **`ReactorsPanel` (now only the hover preview, see "Who reacted: a dialog" below) lives until the reader's next action.** One effect listens, in capture, for
  `pointerdown`, `scroll`, `wheel`, `keydown` and `resize` on the window, and any of them closes it -
  a press anywhere, the badge and the list included. The press that opened it is already down when
  it starts listening, so its own release does not close it. That one rule replaces four dismissals
  (a tap outside, `Escape`, a scroll, a mouse leaving after a 120 ms grace period).
- **In a conversation the reactions sit ON the bubble** (user, same day, pointing at Messenger:
  *"reaction apposee au message plutot qu'en dessous"*). `MessageReactions` pulls its row up over the
  bubble's bottom edge (`-mt-1.5`: 6px; the first 10px crowded the last line of text, so the user asked
  for it lower the same day), on the side the bubble is aligned to, and each chip is opaque
  with a ring in the thread's ground (`--chat-thread-ground`), which is what makes it read as laid on
  the bubble. The posts' badges stay in the action bar.

**Verified:** both suites (`ReactionsDisplay.placement`, `MessageReactions.reactors`) on the gesture
and every way out; in Chromium on a stand-in thread, light and dark: hovering opens nothing, a held
mouse opens the list, the release leaves it open, the wheel and a click elsewhere close it. **Owed:**
the hold under a finger on a phone.

## Who reacted: a dialog, with a short hover preview (owner, 2026-12-06)

**A comment like has the same list** (`CommentLikeButton`): hold or rest on the heart, from the `likes` ids the thread already carries (no server field was needed); a tap still only likes.

**Asked by the owner on 2026-12-06:** hovering a reaction count opened a dark tooltip with the names in
two unordered columns - no avatars, no per-emoji tabs, no action on a name, unusable on touch. He
suggested a modal "inspired by Instagram or others". Charter: principle 5 (community) and 7
(simplicity) - a person can see who reacted and reach them; nothing is hidden behind a gesture that a
phone cannot make.

**What it is now (supersedes the tooltip described in the 2026-10-01 section below, and the columns
of the 2026-10-09 measurement in [design-reference](../design-reference.md)).**

- **`ReactorsDialog`** (`components/shared`) is the list: `Modal` (so a bottom sheet on a phone, a
  centred dialog on a larger screen, with the focus trap, Escape, the back gesture and the portal),
  a tablist "Tous" plus one tab per reaction with its count, rows of avatar + name (+ the reaction's
  emoji on the "Tous" tab) linking to `/profile/<id>`, and the quiet `FollowChip` (`variant="soft"`),
  which already hides itself for the reader, a blocked account, and anyone followed or requested.
  The reader's own row leads every tab, marked "Vous", with "Retirer" (the same toggle the badge
  taps). First page of 30 rows, then "Voir plus".
- **`ReactorsPanel`** is now only the desktop hover preview: three names and "et N autres", no control
  inside. **`ReactorsHost`** wires both to one set of groups for a post (`ReactionsDisplay`) and a chat
  message (`MessageReactions`); `utils/reactors.ts` is the pure ordering, counting and block rule.
- **The gesture is unchanged where it was decided** (a tap reacts, a hold asks): a hold, on any
  pointer, now opens the DIALOG; a mouse resting 400 ms or keyboard focus opens the preview, and a
  click on the preview opens the dialog. **Shift+Enter on a badge opens the dialog** (`aria-keyshortcuts`):
  the preview is a pointer convenience and never the only way to the list.
- **WCAG 1.4.13 on the preview:** dismissible (Escape or any other action, with no pointer move),
  hoverable (`PREVIEW_GRACE_MS`, 200 ms, lets the pointer cross onto it, which cancels the close) and
  persistent (it stays until the pointer leaves it or the reader acts).
- **What the server already filters:** the post's `reactions` map reaches the client only when the
  post shows its reactors to the reader (`showReactors={canSeeComments}`, false only on a reader's own moderation-hidden post since the grant switch was retired, 2026-12-23; the audience rule
  of [engagement](../../engagement.md) is the server's). The list adds ONE client rule: an account the
  reader blocked is never listed, in the dialog or the preview, and a tab it empties disappears; until
  the reader's blocks are read NOBODY is listed (`blocksKnown`), so a blocked person never flashes.
  The reader's own row is kept even if their id were in the set.
  A FAILED read of the blocks is its own state (`blocksReadFailed`): the dialog says it could not
  load and offers "Réessayer", a tap that reads the blocks again (`retryBlocksRead`, never a timer);
  nobody is listed meanwhile. Closing the dialog puts the focus back on the badge that asked,
  including after a click on the preview, and a pending preview close dies with the host.
- **No API change, so no server pagination:** a post and a message already carry every reactor id, so
  the 30-row page only bounds the DOM. A server-paged list is a separate decision if a post ever
  carries thousands.
- **Comments are not covered:** a comment like (`CommentLikeButton`) is a heart and a count with no
  list of likers on the client, so there is nothing to show yet; it needs a server field first.

### The benchmark, and how far its sources go

The owner asked for decisions motivated by evidence. **The apps' own help centres mostly could not be
read from here** (404, 403, an empty stub, or a page that says nothing of the list's shape), so most
rows below are third-party descriptions (3P) and every unsourced cell says so. Nothing is filled from
memory. The accessibility rows rest on official W3C and MDN pages and are what the design rests on.

| App | What is sourced | Source |
| --- | --- | --- |
| Instagram | tap the like count or "Liked by" (3P snippet, page not read); a Follow button in the list is claimed by one 3P page, unconfirmed. Phone surface, desktop surface, tabs, own-first, pagination: **unsourced** | https://www.computerhope.com/issues/ch002026.htm (3P), https://www.mojo-app.com/how-to-see-liked-posts-on-instagram/ (3P) |
| Facebook | click the reaction icons under a post, then pick an icon at the top to filter by reaction (3P). "All/Like/Love" labels, counts, avatars, row actions: **unsourced** | https://www.lilachbullock.com/facebook-reactions/ (3P); the official help page 1624830187774138 was fetched empty |
| Messenger | tap the emojis in the message's lower corner to see which members reacted how; the corner shows how many reacted (official, 2017). Sheet or tabs, own-first: **unsourced** | https://about.fb.com/news/2017/03/introducing-message-reactions-and-mentions-for-messenger/ |
| WhatsApp | tap the emoji under the message: an "All" section plus one per emoji (3P); your own reaction is removed by pressing the emoji again (3P). Counts, sheet vs tabs, avatars: **unsourced** | https://www.alphr.com/how-to-know-who-liked-your-message-on-whatsapp/ (3P); the official FAQ 1104203210377686 returned "not found" |
| Slack | hover a reaction (desktop) or press and hold it (mobile) to see who added it; your own reactions are highlighted and a click or tap on one removes it (official). Tabs, avatars: **unsourced** | https://slack.com/help/articles/202931348 |
| Discord | hover a reaction on desktop to see its users; on iPhone a long press opens "a new page" listing people and reactions (3P). A modal with counts is only a 3P search snippet | https://www.alphr.com/view-who-reacted-discord/ (3P); the official support article 12102061808663 returned 403 |
| Telegram | the API returns users per reaction, supports a per-reaction filter, a `my` flag, `offset`/`next_offset` paging and a per-message `can_see_list`. The UI's shape: **unsourced** | https://core.telegram.org/method/messages.getMessageReactionsList, https://core.telegram.org/api/reactions |
| LinkedIn | click the reaction count under a post to see the full list (3P). Tabs, avatars, actions: **unsourced** | https://www.hyperclapper.com/blog-posts/how-to-see-posts-youve-liked-on-linkedin (3P) |

| Accessibility source | Takeaway used |
| --- | --- |
| https://www.w3.org/WAI/WCAG22/Understanding/content-on-hover-or-focus.html (SC 1.4.13, AA) | Extra content shown on hover or focus must be dismissible without moving the pointer, hoverable, and persistent: the preview's three rules above |
| https://www.w3.org/WAI/ARIA/apg/patterns/tooltip/ | A tooltip never takes focus and Escape dismisses it; "a hover that contains focusable elements can be made using a non-modal dialog" |
| https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Roles/tooltip_role | A tooltip cannot contain interactive elements such as links, inputs or buttons: so no row, tab or "Retirer" in the preview |
| https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/ | `role="dialog"` + `aria-modal`, focus moves in and wraps, Escape closes and returns focus to the opener: `Modal` already is this |

**Reading of the evidence.** What the sources support is thin on shapes and firm on the principle: a
list a person must read and act on (open a profile, remove their own reaction) is not tooltip content,
and a hover affordance needs a keyboard and touch path. What carries the shape - tabs "All + one per
emoji" with counts, a reaction removed by pressing it again from the list - is from the 3P rows for
Facebook and WhatsApp and from Slack's official page for the removal; the avatar-and-follow row is the
house's own (feed rule: the feed follows Instagram, and the Follow chip is the feed's own). A row
claimed by no source is a design choice here, not a measured one.

**Verified:** `utils/reactors.test.ts`, `ReactorsDialog.svelte.test.ts`, `ReactorsHost.svelte.test.ts`,
`MessageReactions.reactors.svelte.test.ts`, `ReactionsDisplay.placement.svelte.test.ts` (tabs and
counts, own first, a blocked person absent from dialog and preview, arrows on the tabs, the focus
trap and Escape, Shift+Enter, the preview's click, grace and Escape), each pinned by a mutation.
**Owed:** a phone reading of the sheet (hold on a badge, tab swipe, "Retirer", the sheet's height with
many reactors) and a desktop look at the dialog and the preview; no screenshot was taken for this
change.

## A double tap likes the post, and never unlikes it (2026-10-19)

**Asked by the user on 2026-10-19:** *"J'aimerais qu'on puisse liker un CanaReel en double cliquant
dessus (et qu'on puisse faire pareil pour tous les posts d'ailleurs)."* One Svelte action,
`actions/doubleTapLike.ts`, on every post card (`PostCard`, so the feed and `/posts/[id]` alike,
whatever the post carries) and on the reel on screen in the full-screen viewer (`ReelSlide`, see
[reels](reels.md#a-double-tap-on-a-reel-likes-it-2026-10-19)). A mouse double click is the same
gesture.

**What it does - Instagram's rule.**

- A post the reader has NOT reacted to gets "J'aime" (the heart, `DOUBLE_TAP_REACTION` in
  `posts/postReaction.ts`), through the reaction picker's OWN path: the card's `handleReaction`, so
  the tally moves on the tap, a mute already known refuses with the same line and sends nothing, the
  request goes behind `assertNotMuted`, and a failure rolls back with the same sentence. There is no
  second gate to keep in step: the button has none beyond the mute, and the server's refusal is
  answered the same way for both.
- A post the reader has ALREADY reacted to, with ANY reaction, gets the heart drawn again and NO
  request: a double tap never removes a reaction, and never replaces one the reader chose (a 😂 stays
  a 😂). The picker remains the one way to change or take back a reaction - and the keyboard's and
  the screen reader's way to like at all: the gesture adds no tab stop and no name, and a click with
  no pointer behind it (`detail === 0`: Enter, Space, an assistive activation) is never counted.
- A signed-out reader, or a card being edited, has no double tap.
- `DoubleTapHeart` draws the reaction's own picture (Noto's heart, `EmojiText`) where the second tap
  landed, springs it up and fades it (`.double-tap-heart` in `app.css`, 800 ms), and removes it on
  `animationend` - never a timer. Under reduced motion it is a still heart fading over 500 ms: the
  global reduced-motion rule would shorten it to 0.01 ms and remove it before a frame, so the class
  outranks it on purpose; an opacity change is not motion. One `navigator.vibrate(12)` through
  `utils/haptics.ts`, when the member has vibrations on - Android only, iOS WebKit has no vibration
  API and no plugin was added.

**How a double tap is told from a single one.** The taps are the engine's `click`s, read in the
CAPTURE phase on the card: a click is what the engine already decided was a tap (a press that
scrolled, panned or pinched makes none), and capture sees it before any child - `VideoPlayer` stops
its own click's propagation. Two clicks within `GESTURE.DOUBLE_TAP_MS` (250) and
`GESTURE.DOUBLE_TAP_SLOP_PX` (50) are a double, decided by `isDoubleTap` through
`createTapDisambiguator` - the arithmetic the media viewer's zoom and the message bubble's heart
already share, not a third copy. A third quick tap belongs to the same gesture (`quietAfterDouble`).
**The gap is measured between the events' `timeStamp`s - when each tap HAPPENED - never with a
clock read in the handler** (2026-10-22): on a busy phone the second click waits in the queue behind
the first one's handling and render, and a handler-time read counted that work into the 250 ms, so a
real double tap read as two singles. The message bubble had the same read (`Date.now()`) and takes
the same fix; the media viewer already used `timeStamp`. `doubleTapLike.test.ts` and
`MessageBubble.doubleTap.svelte.test.ts` queue the second click behind a 300 ms first handler.

- **On text, the header, a poll's question, a reel in the viewer: no single tap is held.** The first
  click goes on to its target at once. On text it does nothing; on a reel it toggles the player's
  controls, and the second toggles them back - the pair cancels itself, so nothing needs to wait.
- **On a media that OPENS A VIEWER the single tap IS held**, because no second tap can take back a
  full-screen viewer: a picture (`PostMedia`'s image button) and the gallery's "+N" cell carry
  `data-double-tap-defers`. A feed video and a reel card no longer do (2026-11-09): their picture's
  tap is the sound, which waits for the window itself (`videoGestures`, `data-double-tap-likes`), and
  the viewer was an expand chip's, a button that acted at once (SUPERSEDED 2026-11-10 and 2026-11-15: the
  tap opens the viewer and there is no chip). Their click
  is stopped in capture and replayed (`element.click()`) once the window has passed with no second
  tap; a double spends it on the like. **That wait is `createTapDisambiguator`'s one timer and its
  stated reason: whether a second tap will come is not a fact any event carries before it comes.**
  If the value were wrong, a slow double tap would open the viewer, or a single tap would open it
  late - a feel, never a correctness or a traffic question. It is paid on those targets only.
  Enter or a screen reader opens them at once (`detail === 0`). A drag, a second finger or a
  `pointercancel` after the tap drops the held open, and an opener the feed removed meanwhile is not
  replayed. **Reasoned, not measured:** the replayed open now runs ~250 ms after the gesture; Chrome
  keeps a user activation for seconds, WebKit forwards one through a timer under 1 s, and the viewer
  starts its player after an asynchronous decrypt anyway - whether a reel still opens WITH SOUND
  for a member who turned it on is owed on the iPhone.
- **Never a tap of this gesture:** anything `tapBelongsToInnerControl` names (a link, a mention, a
  button, a poll option, a field, `role="button"`), anything under `[data-no-double-tap]` - the
  action bar and the comment section of the card - and the click ending a drag-selection of text
  (`hasActiveTextSelection`). A tap on any of these also ENDS a sequence, so text-option-text is no
  like.
- **The region is asked FIRST, before the media marker** (`classify` in the action). A comment's
  picture or GIF is a `PostMedia` button carrying `data-double-tap-defers`, inside the comments'
  `data-no-double-tap`; asked the other way round, a double tap on it liked the POST and its
  lightbox never opened (review of #2113). It now opens at once, with no hold, and never likes.
- **Link previews are OUTSIDE the gesture.** A `LinkPreviewCard` is an `<a>` around a `PostMedia`
  picture: a media opener nested inside another control belongs to that control, so the preview's
  picture opens at once as before and two taps on any part of a preview never like - the preview
  is another post's or another site's, not the one being liked.
- **A mouse double click does not select the word under it** on the card: its second `mousedown`
  (`detail === 2`) is prevented, outside controls. A drag still selects, and a long press on a phone
  still selects (it is never a click).
- **Every overlay a card opens is portalled out of it** (`FullScreenViewer`, `Modal`, the reel
  viewer), so a double tap inside a lightbox - its own zoom - never reaches the card.

**What `touch-action` was NOT changed, and why.** A double tap on a phone could also be the engine's
double-tap ZOOM. The feed and the post page scroll in `.page-scroll-wrap`, whose `touch-action:
pan-y pinch-zoom` (design-reference sections 28 and 38) already removes it - any value but `auto`
does - and the reel viewer's frame is `touch-none`. Whether WebKit honours that for a double tap on a
card is part of the owed reading. Adding `manipulation` to the card would intersect to the same
`pan-y pinch-zoom` and change nothing, so the #1223 tab-swipe rules are untouched: a double tap has no
travel, so it never engages the tab swipe, the reel viewer's swipe or the reply swipe.

**What it logs (2026-10-21).** One `[doubleTapLike]` line per decision and none per move or per
scroll: `press ended (<pointerType>)` for a press that stayed a tap, `click (detail N, <kind>)` for
each click, `sequence ended: <why>` when a sequence under way ends, `double tap` on the like. A WebView
nobody can inspect (TestFlight) thus shows whether the presses, the clicks, or neither reached the
card. It was added after DT-IOS: a native XCUITest double tap never liked on the iPhone 12 while real
W3C two-tap sequences did, so the detector was NOT changed - a pointer-driven detector waits for a
finger that reproduces two presses with no click after them.

**Pinned:** `doubleTapLike.test.ts` (window, slop, a third tap, a control's taps, a control between
two taps, no pointer, a second finger, a drag, a press inside the slop, a selection, a held media
tap opened once / spent on a double / dropped by a drag / not replayed once removed / dropped on
teardown, the word-selection guard), `PostCard.doubleTap.svelte.test.ts` (one request when not
reacted, none when liked or reacted otherwise, the heart's lifetime, a poll option and the action
bar keep their taps, the mute and failure lines, signed out, a viewer like reaching the card),
`postReaction.test.ts`, and on the reel side `ReelSlide.doubleTap` and `ReelViewer.like`. **Owed on
the Mi 9T and the iPhone 12:** [device-verification](../../device-checks-ui.md#check-dt---a-double-tap-likes-a-post).

## Scheduled posts: where they show, and the event picker order (2026-10-06)

**Owner, 2026-11-13: a scheduled post no longer just disappears until its time.** It is drawn as a REAL
`PostCard` at the very top of `/posts`, above the first post, **on EVERY feed tab (Associations,
Pour toi, Campus) - never filtered by tab** - and hidden only while a search replaces the feed. It is
shown ONLY to those who may edit it; nobody else sees the post before its time, and the feed's audience
predicate is unchanged (`landingFeed.ts`, `postVisibleToViewerSql`).

- **Who.** `GET /api/posts/scheduled-to-edit` (`PostsService.getScheduledPostsIMayEdit`) narrows in SQL
  to candidates (`posts/scheduled-edit.ts`: the caller's own personal posts and every association post)
  and lets `isPublisherOf` decide - the very predicate `assertMayEdit`/`updatePost` applies: the author
  of a personal post, or whoever holds `POST_AS_ASSO` in the association a post speaks for (authorship
  grants an officer nothing there, so a co-editor gets the post it did not write and a former officer
  loses the one it did). One implementation of the right, asked once per association; at most 20,
  soonest first, each served as the whole feed card (`serveToReader`). The old
  `GET /api/posts/my-scheduled` answers the same list for older builds
  ([legacy-compatibility](../../legacy-compatibility.md)). Proven by `scheduled-edit.spec.ts` and
  `scheduled-edit.integration.spec.ts` (a non-editor gets nothing, a co-editor gets the post).
- **The card** (`PostCard` with `scheduled`): the agenda's "not final" vocabulary - a dashed ring from
  `pendingRingStyle()` (`calendar/feedEvents.ts`) and a dimmed card, the one spelling shared with the
  agenda lists for proposed events ([calendar](calendar.md)) - and a "Publication prévue le <date>" line.
  **Hidden, not disabled** (nobody can react to, read or share a post before it exists): the reaction
  bar, the double-tap like, the comment button and preview, poll voting, and the menu's pin, report,
  republish and repost entries. The menu keeps "Modifier" (`EditPostForm`, which can change or remove the
  schedule) and "Supprimer" (the existing confirm).
- **The list follows the edits.** `PostCard.onEdited` hands the saved post to `applyScheduledEdit`
  (`posts/scheduledDue.ts`): a post moved to another future date takes its new place at once; one the
  edit published now (or un-scheduled) leaves the strip and the feed is re-read. A deleted card leaves
  by its own `onDelete`. `ScheduledPostsPanel` (a preview with a delete button only) is gone.
- **The strip draws its cards with `{@render guardedCard(...)}`.** It shipped in 1.6.12 as a bare
  `{guardedCard(sp, ...)}`: a snippet takes the DOM anchor as its first argument, so the post became the
  anchor and `post.before(...)` threw `e.before is not a function`, which crashed the whole `/posts` page
  for every editor of a scheduled post until it was due (production, 2026-11-17, the first scheduled
  association post). The compiler and svelte-check accept the bare call; `styles/snippetRenderCalls.test.ts`
  refuses it in every `.svelte` file.

The "link to an event" picker (`linkableEventPickerOptions`, `utils/time.ts`, used by the composer
and the editor) lists the furthest future event first and the furthest past last; the server answers
ascending, so the sort lives in that one function.

**The strip leaves at the scheduled time (2026-10-08).** It used to stay stale until the tab was left
`/posts` arms ONE `setTimeout` on the earliest `scheduledAt` the strip holds
(`msUntilNextDue`, `posts/scheduledDue.ts`; nothing polls). When it fires the due posts leave the
strip (`stillScheduled`) and the feed is re-read so they appear where the server now publishes them;
the effect re-arms on the next one. A wait beyond the timer limit wakes early, finds nothing due and
re-arms. Server-clock skew is not corrected: a client a second fast re-reads the feed a second early.

## One notion of "when it became visible": `publishedAt` (2026-10-06)

Cause of the report "scheduled at noon for 18:00, published at 18:00 but shown as 12:00, behind newer
posts": nothing publishes a scheduled post (there is no flip job). Visibility is the predicate
`scheduledAt IS NULL OR scheduledAt <= NOW()`, while every feed query ordered by, and every card
displayed, `createdAt` - the moment the author pressed the button.

`posts."publishedAt"` (migration 077, NOT NULL) is `scheduledAt` for a scheduled post and the
creation time otherwise. `PostsService.createPost` and `updatePost` set it through
`publicationTime()` (`posts/publication-time.ts`), the only writer: rescheduling moves it, publishing
a pending post now sets it to now, un-scheduling an already-visible post keeps it. Feeds
(offset pagination, so no cursor), search, the promo cutoff, the announce sweeper order, the share
preview and republication cards read it; the client shows `post.publishedAt` (`PostHeader`,
`PostContent`, the `isNew` badge). `createdAt` keeps its meaning. Backfill is
`COALESCE(scheduledAt, createdAt)`, so an immediate post's order is unchanged. Reels cannot be
scheduled and keep `createdAt`. Notifications carry their own `createdAt` (written at announce time,
which is already publication time).

## A write or a notification follows the read's predicate (2026-11-02)

**The rule: whatever acts on a post, or tells someone about it, asks the gate the read by id asks.**
That gate is ONE function, `readPostOpenVerdict` (`apps/social-service/src/posts/post-openable.ts`),
and its terms are the read's, in the read's order: an expired reel; the audience
(`postVisibleToViewerSql`); hidden by moderation (the only `403`, and only after the audience term
passed, so it confirms nothing to an outsider); scheduled later, unless the reader wrote it; a block
either way with the author of a personal, non-anonymous post (an association or anonymous post is
exempt, [moderation-and-blocking](../../moderation-and-blocking.md#hiding-a-post-must-not-become-a-way-to-ask-who-wrote-it)).
Every other refusal is a `404`, typed at the throw.

Before 2026-11-02 the write paths asked the audience term alone, so they honoured less than the read:

- **React, comment, like a comment, the comment page, the calendar link** go through
  `PostsService.assertVisible`, which is now `getById`'s gate (`assertOpenable`) and not a second
  copy of part of it. A reaction on a post its author's block hides, or a comment on a hidden post,
  was accepted until then. The route hands the row it loaded to the write, so a reaction reads the
  post once.
- **`allowHidden` is the moderation read, on the read by id and the comment page only**, derived
  from `AssociationsService.mayReadToModeratePost` by `getById` and `listComments` (owner, 2026-11-15,
  *"Oui, dans ses espaces"*: a platform admin, a BDE `MODERATE` holder within its scope). Its holder
  reads a hidden post and its comments, and never reacts, comments or likes a comment on it: no
  write route passes the flag, by intent - a hidden post is held for review, not for conversation
  ([moderation-and-blocking](../../moderation-and-blocking.md#the-moderation-read-of-a-post-its-comments-and-its-replay-owner-2026-11-15)).
- **A mention** (a post's, or a comment's) is told only to a recipient who may open the post, and
  with no block either way with whoever wrote the mentioning text
  (`PostNotificationsService.mentionRecipientsOf`). It reached anyone but the review cohort - a reader
  outside the audience, someone who blocked the author - and pushed them the text. A dropped mention
  is counted at debug (`[MENTION] ... N of M mention(s) dropped`), never named.
- **A post's mentions have ONE teller: `PostAnnounceScheduler`**, under its conditional
  `feedNotifiedAt` claim (never reset), when it first publishes the post - within a sweep (a minute
  at most) for a post published at once, at its date for a scheduled one. The write paths only STORE
  `mentions`. A first version had two tellers (the write for an immediate post, the sweep for a
  scheduled one), and their overlap was a defect both ways: toggling the schedule pushed the
  mentions again each time, and un-scheduling a post after its date but before its sweep lost them
  (review of #2947). A post hidden before its sweep is not swept until it is unhidden - its mentions
  are told then - and never while it stays hidden. An edit of the text after the sweep tells nobody.
  The claim (`CLAIM_POST_ANNOUNCEMENT_SQL`) carries the publication predicate itself - unstamped,
  not hidden, `scheduledAt` null or past - and what is told is the row it locked, never the sweep's
  earlier `find`: a post hidden or re-scheduled between the two is not claimed (re-review of #2947,
  proven in `post-announce.integration.spec.ts`).
- **A comment's mentions are asked when it is written**, through the same gate. On a post not yet
  published only its author may comment, nobody else may open it, so such a comment's mentions are
  DROPPED, not deferred - deferring them would need a second teller for comments, the overlap above.
- **A report** on a post or a comment
  ([moderation-and-blocking](../../moderation-and-blocking.md#a-report-follows-the-reads-predicate-2026-11-02)).
  The client says `404 CONTENT_NOT_FOUND` as "Cette publication n'est plus disponible" and closes
  the dialog (`ModerationApiError.isContentNotFound`, `posts/reportComment.ts`: `reportPost`,
  `reportComment`).

Proven against PostgreSQL in `post-openable.integration.spec.ts` (a reader who may open it, one
outside the audience, a block both ways, a hidden post, a scheduled one, an anonymous one; the
follower, member-repost and read-grant readers are the shared audience code's, proven in their own
integration specs); the routes in `posts.controller.write-gate.spec.ts`; the wiring in
`posts.service.visibility.spec.ts`, `post-notifications.mention-gate.spec.ts`,
`post-announce.scheduler.spec.ts`, `posts.service.anonymous-mention.spec.ts` and
`moderation.service.spec.ts`; the client in `reportComment.test.ts`.

## A navigation never waits on data: the post page and the root layout (WP-NAV-1, 2026-10-10)

Audit in [offline-and-weak-network](../offline-and-weak-network.md) (section 13.2, on the upload PR): in this
SPA (`ssr = false`) a `load` that awaits holds the navigation, and two did. **`routes/posts/[postId]/+page.ts`
awaited the post**, so a tap on a post in the feed did nothing visible until the GET answered (up to the 20 s
read deadline on a weak link). It now returns the post as a PROMISE (`data.post`), the page resolves it in an
effect and draws the header, the back link and a skeleton (`role="status"`) at once; `undefined` = on its way,
`null` = absent or refused (the existing "not found" state). The title and path of the page's SEO are
static: the description used to be cut from the post's text, and this route is behind sign-in and never
server-rendered, so no crawler read it. The audience gate is still awaited, but only when no verdict is
remembered (the first ever visit): a remembered one answers from memory.

**`routes/+layout.ts` awaited `fetchUserProfile` on every navigation while the MLS session was not unlocked**
(boot, a resume, the whole unlock window): a profile round trip in front of every page, to decide one thing,
"redirect to login on a confirmed 404". It is now `checkSessionUserInBackground` (`utils/sessionProfileCheck.ts`),
launched beside the navigation: only a typed 404 redirects, a status or transport failure is survived and
logged, exactly as before. What stays awaited on purpose: `refresh()` when NO user id is known (the layout
cannot tell who this is, nor whether to send them to login). Pinned by `routes/navigationNeverWaits.test.ts`
(each `load` resolves while its network call is pending) and `sessionProfileCheck.test.ts`. Reaches users with
the next pre-release.

## Deleting a post asks first, through one path (2026-10-13)

`deletePostAfterConfirm` (`lib/posts/postDeletion.ts`) is the only way a MEMBER's control deletes a post
(the admin moderation queue, `routes/admin/moderation`, calls `deletePost` with its own moderation wording):
the post
menu's "Supprimer" (`PostCard`) and the scheduled-posts panel (`routes/posts`) both called the API on the
tap, so a slip of the finger destroyed a post while the reel editor and the review ask before discarding far
less (Mi 9T reading of `v1.2.4-alpha.2`). It asks with the app's `showConfirm` (`danger`, "Supprimer"),
returns `'declined'` without a request, and rejects on a failed request so each caller shows its own error
(the post card its error line, the scheduled panel a line under the strip).
Pinned by `postDeletion.test.ts`.

## The feed is drawn from the device first, then the server page merges over it (2026-10-15)

**The decision (user, 2026-10-15).** The feed is LOCAL-FIRST like the Communities tab (F1 and F4 of
[community-open-budget](../community-open-budget.md)). Offline, the feed used to say "Impossible de
charger les posts" for content the device had shown an hour earlier. The target: the feed draws in
under 0.2 s from a stored copy, even on a slow network or a weak phone, and the server's page then
merges over it.

### What is stored

- **The first page of each bare tab** (`associations`, `followed`, `all`, `custom`), as the server
  last answered it: the `FEED_FIRST_PAGE_SIZE` (20) rows of a first page, whether the route's first
  request or a refresh asked it (`posts/feedPageSize.ts`, the one copy). A refresh used to ask the
  scroll size (10), so a reconnect drew 10 cards and stored them for the next offline start (Mi 9T,
  v1.2.9-alpha.3). Later pages of
  the infinite scroll are not stored. A tab opened with `promo` or `formation` (a shared link) is
  not stored either, so the store holds at most four pages, bounded by construction rather than by
  an eviction rule.
- **In the account's own database, sealed under the device key**, like a salon's page (F4): a
  `feedPages` object store on IndexedDB, a `feed_pages` table on SQLite (`IStorage.saveFeedPage`,
  `getFeedPage`, `deleteFeedPages`). The payload repeats its owner, and a page naming another
  account is deleted, never drawn. `IStorage.clear()` empties it with the rest; a backup export does
  not carry it. One further slot, `peer-names`, holds the sealed peer-name directory
  ([offline-and-weak-network](../offline-and-weak-network.md#the-connection-ring-owner-2026-11-11));
  the four-page bound is the feed pages'.
- **Without any of the reader's served rights.** Every `can*` field (`canManage`, `canPin`,
  `canReport`, `canUnmaskAnonymous`, `canRepublish`, `canProposeRepublication`,
  `canUnrepublishAs`, `canRequestRepublication`) is removed before the page is sealed, and so is
  `republicationRequests` (D38b: what the reader's associations asked an author, perhaps answered
  since); `canVote` is stored as `false`. A
  card drawn from the device therefore offers no edit, no delete, no pin, no vote and no
  republication until the server's own answer says who this reader is. A reader holding a nominative
  read grant (#1606) can never be offered a vote from the copy. The reason is the same as F1's for
  `viewerCanManage`: a copy would grant controls on the strength of a right the reader may have lost.

### When it is drawn

- **At mount, when this page instance holds nothing for the tab** (the in-memory `feedCache` of a tab
  switch still wins: it is younger), **and the server's answer has not arrived yet.** An answer that
  lands before the read finishes wins, and the read draws nothing.
- **Only while no unlock is pending for this account**: the session is up, or this account's unlock
  prompts nobody (`unlockUnattendedFor() === currentUserId()`, the F1 fact), and the session holds
  the device key for the account on screen. A device that owes a PIN or a fingerprint is locked, and
  nothing is drawn under the gate, before it, or after it is left for another page. The key itself
  enforces most of this: nothing sealed can be read before the PIN path has derived it.
- **The infinite scroll waits for the server.** While the stored copy is on screen, no next page is
  asked (an offset counted on a copy is an offset into a list nobody confirmed), and "Tout est
  charge" is not said.

### What the server's answer does to it

**THE SERVER PAGE IS AUTHORITATIVE FOR EVERYTHING IT COULD HAVE RETURNED, AND A FIRST PAGE COULD
HAVE RETURNED EVERY ROW OF THE COPY.** The copy is itself a first page, so the answer REPLACES every
row drawn from the device, wherever it sits, including when the answer is empty:

- a post deleted, hidden, moderated or unpublished since, and a post the reader can no longer read
  (an association left, an audience narrowed, a nominative grant revoked), disappears at the first
  answer that does not name it, on screen and in the store;
- a post pushed below the first page by newer ones is withdrawn too, exactly like F4's rows older
  than a full page: it comes back through the infinite scroll, from the server;
- reaction counts, poll tallies, comment counts and the pinned order are the answer's.

The store is then rewritten from that answer, so the next launch draws what the server last said.

**The stored copy has no age limit of its own (taken by the lead under the owner's absence rule,
2026-11-15, reversible).** A device that stays offline keeps drawing the page it last received,
however old, including a post withdrawn since; the first server answer replaces it. Charter,
principle 2 (the essential is never lost) decides: the copy is content the server served to this
reader, sealed under the device key, bounded to four pages and stripped of every right, and an age
limit would take offline reading away for what the next answer already does. The bell's stored
rows follow the same rule.

**A card already drawn takes the answer's row (review of #1896).** The list is keyed by post id, so
the card drawn from the copy is KEPT when the answer replaces its row, and `PostCard` used to copy
its prop once: the vote stayed refused (`canVote: false`), the owner's and moderator's menu never
appeared, and counts, tallies and text stayed as stored for the whole session. The card now ADOPTS
a row whenever its prop is a different object (`PostCardLedger.adopt`, `lib/posts/postCardSync.ts`),
which happens only when the server hands a new row: the feed's own edits (a filter on delete, the
infinite scroll's append) keep each row's proxy. Adopting on identity rather than remounting keeps
an open comment thread and a half-typed comment.

**A ROW SAYS WHAT THE SERVER HELD WHEN ITS READ WAS ISSUED, NOT WHEN IT LANDED (second review).**
The first version kept a field only while a write on it was pending, so a feed GET sent before a
heart, landing after the heart's POST answered, erased the heart (and a vote's tally, while the
selection kept the choice). Both sides now sit on ONE order, a counter of the tab: a read takes
its point when it is ISSUED (`listPosts`, `searchPosts` and `getPost` stamp their rows through
`stampServed`, a non-enumerable symbol that `JSON`, `structuredClone` and a spread all drop, so a
stored or cached copy is unstamped, the oldest point); a write takes its point when it ANSWERS. A
row speaks for a field only when its read was issued after the field's last write answered and no
write on it is pending. No clock: the order is the program's own. EVERY write of the card goes
through the ledger: reactions, votes, new comments and comment likes (optimistic: `begin`/`end`),
and comment edit and delete, pin, unmask and a post edit (applied on the answer: `answered`). A
failed reaction or vote restores ONLY its field, and to the newest served value if a row was
adopted while it was out, not to the pre-tap one. A failed COMMENT write is narrower still: the
comment list carries several writes of the reader at once (a heart on one comment while another
comment is sending), so a failed comment removes only its own pending row and a failed heart puts
back only that comment (third review). A post edit's answer is taken for every field EXCEPT the
comments: an edit changes none, and its answer's list could collapse an expanded thread. **The expanded thread is HELD**: a feed row carries the first
comments only, so once the reader loaded the whole thread a feed row no longer replaces it, and a
new row asks for the thread again (`getPost`, merged through the same rule). The poll selection is
read from the card's polls, never from the prop, so it says what the tally says.

**A refused answer ends the copy.** A `401` or a `403` from the feed is an answer about this reader:
the copy leaves the screen (the existing no-audience or error state takes over) and every stored
page of the account is made unreadable. So does an audience verdict of `false`
(`revalidateFeedAudience`, `isOutsideFeedAudience`). The page's decisions are pure functions in
`feedStore.ts` so they are tested without rendering: `storedCopyMayDraw` (nothing is drawn once the
answer or a refusal is in, or while something is on screen), `firstPageFailure` (a refusal
withdraws and ends the copy, a transport failure keeps it unconfirmed), `feedMayLoadMore` (no
infinite scroll while the copy shows) and `feedRefetchOnReconnect` (see below).

**A failed refresh is not an answer.** A transport failure or a 5xx keeps the copy on screen,
marked unconfirmed: a line above the feed with a spinner says it is being refreshed, then that it
could not be refreshed, with a retry. It is logged once per tab load. The error screen is shown only
when there is nothing to draw, as before. Nothing signs out on a transport failure.

### How a sign-out and a change of account end it: an epoch, not an asynchronous delete

Every stored page carries an EPOCH, a random id kept per account in `localStorage`
(`canari_feed_store_epoch:v1:<userId>`). A page is drawn only when its epoch is the account's
current one. `clearUserLocally` (every sign-out, "Rester connecte" or not) and a change of account in
`saveUserLocally` erase every epoch SYNCHRONOUSLY, in the same call that erases the F1 community
list. From that instant nothing stored is drawable, whatever happens to the database afterwards.
The bytes themselves are deleted the next time the account's store is read or written: a read that
meets a dead epoch deletes every page, and the first write after a sign-in starts a new epoch and
deletes the old pages first. A write is refused when the device's sign-in record
(`canari_saved_user`) names another account or nobody, so a tab signed out elsewhere does not write
its feed back.

**The write decides its epoch BEFORE it awaits the storage** (`feedWriteEpoch`, synchronous), and
re-checks it after: a refusal or a sign-out that erases the epochs while the write waits on
`getStorage` used to let the write start a NEW epoch and seal a page drawable after the refusal.
Now the write finds its epoch gone and seals nothing.

**A page the read cannot open is deleted by that read.** `getFeedPage` rejects with a typed
`FeedPageUnreadableError` (another device key, damaged bytes) on both backends, and
`readStoredFeedPage` deletes every page of the store on it, logged at debug: a page left under an
old key costs one delete, not a warning on every launch.

**The main IndexedDB connection lets go of an upgrade.** A tab still running the previous bundle
holds a v9 connection; without an `onversionchange` handler the v10 open of a newer tab is BLOCKED
(`StorageOpenError(blocked)`). `IndexedDbStorage` now closes its connection on a version change
(logged), and reloads the page so that tab runs the new bundle rather than a closed store. A
`deleteDatabase` from another tab (`newVersion === null`) is left as before: reopening would
recreate a database being wiped.

**THE RELOAD DROPS WHAT THE OLD TAB HELD ONLY IN MEMORY, AND THAT IS DECIDED, NOT GUARDED (second
review of #1896).** It happens on the WEB only, and only when a newer bundle opens the same account's
database in another tab of the same browser: the phone and desktop apps have one WebView and use
SQLite. What the old tab loses is a chat composer's unsent text and a PIN prompt in progress; the
post composer's draft is in `localStorage` (`postComposerDraft.ts`) and the messages already handed
to the outbox are rows of this very database, so both survive. The two other
choices were worse. Keeping the connection blocks the NEW tab's open (`StorageOpenError(blocked)`)
until the old one is closed by hand, so the tab the reader just opened cannot start at all. Closing
without reloading (what `outboxBlob.ts` and `appLog.ts` do for their own small stores) leaves the
old bundle running against a closed store whose schema it does not know, so every later save fails
in it. A guard that waits for the tab to be hidden would keep exactly that broken tab on screen,
where the text it protects could not be sent anyway.

### Rejected options

- **`localStorage`, like F1's community list.** A synchronous read at module load is what made F1
  fast, but a feed page is the reader's whole first screen of posts (text, poll voters, comment
  bodies): kept in clear text, outside the database the device key seals, it would be the one copy
  of a reader's content readable without the key. The device key is in hand at the same instant the
  unlock gate opens (the vault path sets both together), so the sealed store costs one store read
  and one decryption, not a wait.
- **Deleting the pages at sign-out with an asynchronous `deleteFeedPages`.** It would open the
  account's database at the moment a revoked-device wipe may be closing and deleting it (an open
  handle blocks `indexedDB.deleteDatabase`), and a write still in flight could land after the
  delete. The epoch makes the sign-out a synchronous fact and leaves the physical delete to a
  moment when the store is known to be open for this account.
- **Merging the answer row by row (keep stored rows the answer did not mention).** That is what F4's
  first version did, and review found deleted messages coming back. A first page has no rows "the
  server could not have returned", so there is nothing to keep.
- **Keeping the served rights in the copy.** Rejected for the reason above: a revoked grant would
  keep its controls offline.
- **A freshness clock ("draw only if younger than N hours").** A clock says nothing about whether a
  post still exists or is still readable; only the server's answer does, and it replaces the copy
  whatever its age. An age limit would also empty the feed offline, exactly when it is needed.
- **Detecting a grant change on the device before drawing.** The device cannot learn that a grant
  was revoked elsewhere without asking the server. What the device does know (a refused answer, an
  audience verdict of `false`) ends the copy. What it cannot know is bounded by the first answer:
  until then the reader sees again what the server last served them, never anything new.

**A PIN change or a PIN recovery drops the stored pages** (`dropStoredFeedPages`, `pinChange.ts`)
instead of re-sealing them: they are a copy the next answer rewrites, and a page left under the old
key would fail to open on every later read.

### Measured (2026-10-15), and what is still owed

`tools/cold-start` is Android-only and the Mi 9T was taken by another measurement, so the DATA path
was measured on the desktop: a bench page (scratch, not committed) replaying exactly the read
`loadStoredFeed` makes - a fresh IndexedDB connection, one `get`, AES-256-GCM decryption, `JSON.parse`
and the rights strip - on a synthetic page shaped like a real one (a 600-character body, five
comments, thirty reactions, a media ref, a poll on every fourth post). Chrome on the workstation, 7 reads,
median (max):

| page | sealed size | CPU 1x | CPU 6x |
| --- | --- | --- | --- |
| 20 posts (what `load` stores) | 82 kB | 0.8 ms | 3.8 ms (4.2) |
| 60 posts | 245 kB | - | 7.2 ms (9.4) |

So the stored copy costs under 10 ms of the 200 ms budget even at 6x, and the rest is the first
mount of three cards (`progressiveCount`), which is unchanged by this work. **OWED ON THE PHONE**:
`tap -> Fil, first card` cold and warm, Wi-Fi and airplane, on the Mi 9T and on SQLite (whose read
goes over the Tauri bridge, which this bench does not cross), with the APK of this branch.

### The stored copy stayed on screen for the plugin's body read (2026-10-15)

**The reading.** Mi 9T, `v1.2.9-alpha.1`, online cold start: `<- 200 GET /api/posts` was logged, and
the "Fil enregistre sur l'appareil, mise a jour..." line still showed 3.1-3.5 s later, with nothing
in the console naming the wait. The `[API] <-` line is logged at the response HEAD; the copy leaves
the screen when `data.posts` resolves, which is after `res.json()`.

**The cause, measured** (CDP on the Mi 9T, the running app reloaded on `/posts` with an
instrumentation script installed before any app code: the `/api/posts` call, its head, the end of
its `json()`, the status line's frames and the long tasks; 3 runs each way, alternated):

| | head after the call | body (`json()` done) after the call | status line on screen |
| --- | --- | --- | --- |
| through the HTTP plugin (`v1.2.9-alpha.1`) | 246-779 ms | **4325-4605 ms** | 3.6-3.9 s |
| through the WebView's `fetch` | 189-256 ms | **214-276 ms** | never: the answer wins, first card at 650-736 ms from the server page |

At rest the same 52 kB body took 422-649 ms through the plugin and 3-13 ms through the WebView. The
main thread was idle for the last ~2 s of the plugin's wait (no long task), so nothing in the feed
was waiting: the body was. `plugin-http` reads a response body one `fetch_read_body` `invoke` per
chunk, queued behind every other `invoke` of a cold start (MLS, SQLite, the other API calls). The
feed's decisions (the epoch, the ledger, the adoption) cost nothing measurable here.

**The fix is the transport, not the feed**: a READ (`GET`/`HEAD`) to one of Canari's API origins goes
to the WebView's `fetch` (`shouldUseNativeFetch`, `utils/fetchRouting.ts`), like a binary upload
already did. Every service answers the preflight from the WebView origins, and social-service now
exposes `Content-Disposition`, the one non-safelisted response header a read consumes (the XLSX
exports). Writes with a JSON body, third-party hosts and the MLS delivery client
(`TauriMlsService`'s own plugin `fetch`) are unchanged. The design and the history of that rule are
in [mobile](../mobile.md#fetch-is-not-fetch-inside-the-webview); it is item F7 of
[community-open-budget](../community-open-budget.md).

**Back online, the feed asks again by itself.** After an offline start the copy said "pas de reponse
du serveur" 40 s after `[CONNECTIVITY] server reachable again`, until "Reessayer". The page now
subscribes to `connectivity.onReconnect` and runs the retry's own path (`refreshPosts`, whose rows
the cards adopt through `PostCardLedger`) when `feedRefetchOnReconnect` says so: the tab's last
request got NO answer (`firstPage === 'failed'`), no refresh is out, and the server is reachable -
the store also announces the browser's `online` event, which proves nothing, and announces again
once a request has reached the server, so one confirmed reconnect asks once. `refreshPosts` now
records its outcome in `firstPage`.

**A refresh answers for the tab it was issued for (review of #1922).** `refreshPosts` and the
infinite scroll read `data.feedParams` AFTER their await, so a refresh of one tab landing after a
switch was drawn over the next tab and written into its cache and stored page - a race the reconnect
made ordinary. Both now take the tab's params and a tab-load count BEFORE the await
(`refreshFirstPage` in `feedStore.ts`); an answer whose count is no longer current is dropped
(logged at debug), and the tab switch resets `loading`/`loadingMore`, which belonged to the old tab. The cards no longer hold a token (2026-12-07): media asks `getToken` at the download, so there is nothing to read again on reconnect.

**Noise of the offline cold start, the feed's share.** `[Posts] Failed to get token` (an error with a
raw `TypeError`) is now one `[POSTS]` line saying the media wait for the link, and an error only for
a failure that is not the transport. `[postNotifStore] load failed` warned on every minute's poll
while offline; a load with no answer is now said once per spell, and any other failure still warns
each time. Not the feed's and left to their owners: `[API] getToken failed ... proceeding without
auth` (`apiFetch`), the halving `[PENDING] page did not arrive ... retrying with limit=` (the MLS
pending fetch, `mlsDeliveryApi.ts`), `[DISPLAYNAME]`, `[A] refresh-transport`.

**Not verified:** the APK of this change on the Mi 9T (the "after" row is the same predicate injected
into `v1.2.9-alpha.1`), the reconnect refresh on a device, and the iPhone, whose WKWebView sends
`Origin: tauri://localhost` (already allowed, and the refresh POST already goes native there).

### What is unchanged

Reactions, votes and comments act on the server as before. *(The words "no offline queue is added" of 2026-10-15 are SUPERSEDED by the owner's offline rule of 2026-11-30: reactions, votes and comments are to be queued durably, planned in [offline](../../offline.md), decision 12 of [owner-decisions-of-2026-11-30](../../decisions/owner-decisions-of-2026-11-30.md).)* Search is
not stored. The scheduled-posts strip is not stored. The in-memory tab cache (`feedCache.ts`) keeps
its role for a tab switch.

`lib/posts/feedStore.ts` (the sealed page, its owner, its epoch, the rights it drops, the gate),
`lib/posts/feedStoreEpoch.ts` (the synchronous erase) and `routes/posts/+page.svelte` (the draw and
the merge). Pinned by `feedStore.test.ts`, `db/feedPages.test.ts` (the v9 -> v10 upgrade with data
in place, and the version-change release), `postCardSync.test.ts` and
`components/posts/PostCard.served.svelte.test.ts` (the same id redrawn with rights opens the vote; a
row read before a reaction or a vote answered, or landing while it is out, does not erase it; a
failed reaction rolls back its field only, to the row adopted meanwhile). `feedStore.test.ts` calls
the real `saveStoredFeed` for the two write races.

## A post with two forms took the whole feed down: asked and answered are two records (2026-10-18)

**Production, client 1.2.9.** `/posts?feed=followed` showed the layout's error boundary
(*"Une erreur est survenue sur cette page."*) on `each_key_duplicate`. The feed list was not the
duplicate: its rows come from one `SELECT` over `posts` with a `LEFT JOIN` on the association's
primary key, which cannot return a post twice, and the reader's console held exactly one
`GET /api/posts`. The duplicate was INSIDE one card. A post carried two forms, and the console showed
each form's `GET /api/forms/<id>` and its `/check` issued TWICE, the crash landing right after the
last answer.

**The mechanism.** `PostCard`'s effect skipped a form only once its answer was IN `formInfos`, and
appended each answer to that array. The effect read the array it wrote, so the FIRST form's answer
re-ran it while the second was still in flight - the second was asked again and appended twice. A new
copy of the post handed to the card (the server's page replacing the painted one) did the same to
both. Two entries with one id reached `PostForms`' `{#each formInfos as fi (fi.id)}`.

**The fix** (`$lib/posts/attachedForms.svelte.ts`): whether a form has been ASKED is a record of its
own, non-reactive, so recording an ask re-runs nothing; the answers are held in a map KEYED BY FORM;
what is drawn is DERIVED from the post's own list of forms, so its order is the post's and it cannot
name a form twice. A post whose `forms` names one form twice is a server defect, logged as a warning
with the post id and drawn once. `attachedForms.svelte.test.ts` reproduces the interleaving with
hand-settled promises (the old algorithm drew `B, A, A`).

**One card can no longer take the feed with it.** Every card on `/posts` (feed and search) sits in its
own `<svelte:boundary>`: a card that throws is replaced by a one-line notice with a retry, and the
console line names the post - `[POSTS] card <id> failed to draw` - which the layout's line could not,
since a production Svelte error carries only its code. That boundary is a containment, not the fix;
the line it writes is an error and must be explained when it appears.

Every feed arm orders by `pinned DESC, "publishedAt" DESC` and then `posts.id`, a unique
tie-breaker, so a page boundary never swaps two posts. The next page's merge (`loadMorePosts`) still
drops an id it holds.

## The attached form's reminder bell was decided once, at mount (2026-11-14)

**Owner's report, production.** A post with an attached form that opens later showed no "Me prevenir"
bell.

**The cause.** `PostForms` decided its bells in an `onMount` that looped over `formInfos` ONCE.
`PostForms` is always mounted and `formInfos` is filled afterwards by `attachedFormsLoader` (each form
is read after the post is drawn), so the loop ran on an empty list and a form arriving later never got
its reminder state, so never its bell. Under it sat a second gap: the post's `forms` entry carries a
title but no `opensAt`, and the loader read the form only when it lacked the title, so a titled form
could never say when it opens. The loader now reads every form (the post's title stays the one shown).

**The fix.** `FormCard.svelte` (one card per attached form, drawn by `PostForms` then, by
`PostContent`'s card zone since 2026-11-15): the bell is an
`$effect` on the form and on "not open yet and not answered" - no mount-time read, no timer - drawn at
once, its subscribed state filled in when `checkFormReminder` answers; a failed read is LOGGED
(`FORM_CARD`) and drawn as not subscribed, the old `.catch(() => {})` having said nothing. Pinned by
`FormCard.svelte.test.ts` (the bell appears when `opensAt` arrives after mount - the old `PostForms`
fails it) and `attachedForms.svelte.test.ts`. A form LINK and an attached form are now the same card
family, and one form is drawn once ([the card zone](#the-card-zone-one-family-a-fixed-order-owner-2026-11-15)).

## Comment sheet rework (2026-10-21)

Plan: a full-screen sheet from the comment icon, the composer pinned above the keyboard, replies folded, a draft per post, and posting as an association or anonymously. It ships in four pull requests; **this section records what is on `main`**.

**PR 1 - server paging and the client data layer (done).**

- `COMMENT_MAX_LENGTH = 2000` on `AddCommentDto.text` and `EditCommentDto.text` (`comment-page.ts` server side, `posts/api.ts` client side - a refused text is a 400).
- `editComment` writes `editedAt` (ISO, inside the comments JSONB, no migration); `PostComment.editedAt` carries it.
- `GET /api/posts/:postId/comments?cursor=<position>&limit=20&order=recent|oldest` serves WHOLE THREADS (`pageComments`): a head and all its descendants, never a split thread. The cursor is the array position of the last head returned, exclusive (`recent` walks down, `oldest` up). It is named `cursor`, not the plan's `before`, because one name has to serve both orders. Visibility is `assertVisible`'s and blocked accounts are dropped (a blocked head drops its thread). The "liked" order is applied by the client on what it has loaded.
- `commentCount` already counted replies and `PostCard` already read it through `commentCountOf` - the plan's "Charger tout hidden" item was stale.
- `postCommentDraft.ts`: one draft per account AND post, keyed like `postComposerDraft`.

**PR 2 - the identity of a comment (server; the client does not offer it yet).**

- `AddCommentDto` gains `associationId` (needs `POST_AS_ASSO`, `canPostAs`, else 403 BEFORE any write) and `anonymous` (any member). Exclusive, the association wins. The real `userId` is ALWAYS stored (mute, report, erasure act on the account); an anonymous or association comment stores NO name.
- `comment-identity.ts` is the one statement: `commentRights` (who may edit/delete, used to ENFORCE and to SERVE `canEdit`/`canDelete` per reader) and `serveComment` (withholds `userId` from everyone but the writer of an anonymous comment, a content moderator and a platform admin; an association comment's writer is not special; serves `association` card; `byPostAuthor` on a personal post only - the post author has NO privilege of revelation). Fields are only added: an older client keeps working on ordinary comments.
- Edit/delete: the author alone edits (the writer; any `POST_AS_ASSO` holder for an association's comment); the author, a platform admin or a moderator of the post deletes, whatever the kind of comment (2026-11-02, [profiles-and-access](../../post-access-rules.md#moderate-is-scoped-and-only-the-author-edits)).
- Served in every path: feed windows and count (`serveRows`, BEFORE the post's own shaping since `byPostAuthor` reads `authorId`), `getById`, the paged route, and the like/edit/add responses.
- Notices are masked at the WRITE: anonymous -> actor `''` / "Anonyme", association -> its name. A reply to an association comment notifies every holder (`listFlagHolders`), to an anonymous one the real account.
- A report takes `reportedUserId` from the stored content, never from the client - a comment's from the stored comment, a post's from the post - and the reporter is answered a receipt without it ([moderation-and-blocking](../../moderation-and-blocking.md)).
- Account erasure keeps an association comment (writer detached, `userId: ''`).
- Privacy policy and register of processing say moderation can identify an anonymous author (dated 21/10/2026).

**PR 3 - the components.** `PostComments.svelte` (796 lines) is split; it stays the ONE section both hosts mount (the post card's sheet, and `ReelCommentsSheet`), so the rest of the work lands in two new files it renders:

- **`CommentItem.svelte`** - one comment and its replies. **Its controls are `canEdit` / `canDelete`, as the server served them**, never `userId === currentUserId` (an anonymous or association comment has no `userId` for most readers, `durable-rules` "a field the server strips for privacy cannot be the field a client derives a permission from"); the report shows where the reader cannot edit. Who wrote it is `posts/commentAuthor.ts` (`commentAuthorKind` / `Name` / `Href`: "Anonyme", "Anonyme - auteur du post" from `byPostAuthor`, an association's name and page, a profile link only when there is an account to link). "modifié" follows the time when `editedAt` is set. **A delete asks first** (`showConfirm`): a stray tap on the trash beside the pencil used to remove the comment and its replies. **Replies fold from two** ("Voir les N réponses"); one is shown directly, and a reply the reader just wrote (a pending id) or a notification opened the post at is never hidden. The small controls take `tap-target` (a 44 px hit box on a touch screen, drawing unchanged).
- **`CommentComposer.svelte`** - the box: several lines growing to about five (it was `singleLine`), `maxlength` = `COMMENT_MAX_LENGTH` and a counter near it, **Enter sends on a physical keyboard and is a new line on a touch one** (`isCoarsePointerDevice`, Shift+Enter always), **the caret goes to the box when "Répondre" is tapped** (`focus()`), the draft per account and post (`postCommentDraft.ts`, restored on mount - never over text already typed - and cleared when the box empties), one image or GIF (`stageMediaFile`, moved here unchanged), and **a failed send said beside the box** (`sendError`, `role="alert"`) instead of the card's bottom banner (`PostCard` and the reel sheet now route every thread failure to `commentError`).
- **The identity** is a small avatar with a chevron at the box's left: the member, "Anonyme", then the associations where the member holds `POST_AS_ASSO` (`listPostAsAssociations` now filters on that FLAG, not on "holds any permission" - the wider test offered associations the server refused; it fixes the post composer too). The list is asked once, when the box is first focused or pressed, not on mount (every card with a comment draws this composer, and a global admin's list is every association). `CommentIdentity` (`postIdentity.ts`) carries the association's CARD so the pending row is drawn under the right name before the server answers; `PostCommentThread.add(..., identity)` draws that row as anonymous (no account) or as the association and sends the matching fields. **The identity survives a FAILED send** (a retry never goes out under the writer's own name) and goes back to the member's own after a SENT one. A choice naming an association the list no longer holds is refused with a message, never sent as the member's own comment.

**What changed from the plan, and why.** The plan kept a failed row in the thread marked "Échec - Réessayer"; the shipped behaviour is the existing one (the row is removed, the text comes back, the error is beside the box, and sending again IS the retry), because a kept failed row crosses the card's ledger and its per-row rollback (`posts.md` "comment writes") for no gain a restored text does not give. **"Charger tout"** is now offered while the server's `commentCount` exceeds the rows held (it used to need 20 rows loaded) and reads "Voir les commentaires plus anciens"; real paging (`fetchComments`) is the sheet's, where the thread is its own and not a feed row's first twenty.

**The look (2026-10-21, after three prototypes compared on captures - the "A" direction).** The bubble is kept and made soft: no border, no shadow, no flat corner (`rounded-3xl`, the 18 px bubble tier), the avatar is 32 px, comments are spaced a little wider, and replies sit under their parent with no rule. **The like is ONE heart at the right end of the row under the bubble**, with its count beside it when there is one (accessible name "N J'aime", `aria-pressed`): there is no text "J'aime" button and no reaction chip on the bubble, so the count is said once (user: *"le symbole j'aime a un seul endroit, un coeur, en bas a droite mais sous la bulle, pas en mode reaction"*). The two other directions - a flat Instagram-style text with the name inline (-17 % height, but names mix into the text) and a flat hybrid with the time beside the name - were measured and not taken.

**The box is centred on its single line.** The editor, the GIF label, the send button and the identity avatar were each a different height, and the text sat 4 px low (measured: pill centre 570.6, text 574.6). They now share the send button's height - 44 px, or 38 px under `(min-width: 768px) and (pointer: fine)`, the `ui-icon-button` rule - through the editor's vertical padding (`py-3`, `py-2.25` on a mouse), a GIF label as tall as the button, and the avatar's bottom gap. Measured on a phone and with a forced fine pointer: every centre equals the pill's, and with three lines the buttons stay aligned on the last one.

**PR 4 - the sheet, and the thread read page by page.** The card no longer holds a conversation: it draws `CommentsPreview` (the newest top-level comment, "Afficher les N commentaires" when there are several, and a "write a comment" line - NOTHING for a post nobody commented on, which cost 90 px a card), and **every tap opens `PostCommentsSheet`**. The sheet is `Modal`'s `phoneFullScreen` (edge to edge on a phone, a dialog from `sm`): the title, a two-line reminder of the post, the thread scrolling in the height left, and **the box pinned under it** - `Modal`'s overlay already follows the space the keyboard leaves, so a body laid out as a scroll region plus a footer needs nothing computed (measured with the viewport cut to 480 px: the box's bottom edge at 466 px of 480, the list above it). The back gesture, Escape and the close button all close it.

- **The card hosts it, on its own write path.** `PostComments` (now only ever the thread's body: no inline mode, no show/hide, no preview slice) is given to the sheet as its content, so the ledger, the pending rows, the report dialog and the draft stay the card's. The sheet is mounted only while open, so the box takes its draft back on every opening, and what was typed survives closing it. The comment icon opens it with the caret in the box when the thread is empty, the "write" line always does, and "view the comments" opens it to READ (no keyboard over the thread).
- **A notification opens it at once.** `commentsOpen` now means "the sheet starts open", and the post page passes it only when `?comment=` named a comment (that reader came for the thread); anyone else who followed a link to the post sees the post, its newest comment and the write line - a full-screen sheet over what they came to read would be a decision made for them. The named comment is scrolled to and ringed inside the sheet. **A notification tapped while that post is the page left open (same route, a new `?comment=`) is acted on too** (read 2026-11-15, fixed 2026-11-23): `PostCard` watches `focusCommentId` after mount, opens the sheet, and - when the comment is not among those it holds, a reply that arrived after the post was read - reads the post again through the ledger's `mergeRead`; `PostComments` leaves the id unhandled while the row is absent, so it scrolls and rings the moment the row is drawn. The watcher is keyed on the id AND `focusNonce` (the post page's count of `afterNavigate` runs that reach the page while it is ALREADY mounted: the navigation that mounts it is not counted, `isRepeatNavigationToSamePage`), so the same `?comment=` pushed again after the reader closed the sheet reopens it; a re-read that still lacks the comment is one `getPost` and one logged miss. Pinned by `PostCard.sheet.svelte.test.ts`.
- **Paging.** `PostCommentThread.loadMore()` reads the next page of `GET /posts/:id/comments` (20 whole threads, newest first) and ADDS it: **a row already held is never replaced by a page's copy** (a heart tapped while the page was in flight is newer), and **a comment removed meanwhile - here, or announced by another surface (`noteRemoved`) - stays gone** though the page was read before the deletion answered. `hasMore` is the server's answer and decides the "view older comments" button; before any page, the server's count against the rows held does. A failure is SAID (`post_comment_load_older_error`), never silent. When a fresher feed row replaces the card's, **the older pages already read are kept** (`keepHeld`: the row's own copy of a comment wins, nothing is read again) - the thread does not collapse to the newest few under the reader's thumb. The whole-thread read (`loadAll`, `GET /posts/:id`) and the ledger "hold" it needed are gone.
- **The sorts.** "Récents" is the order the pages come in; "Anciens" and "Aimés" are about the WHOLE thread, so they read the remaining pages first (up to 25) or "oldest" would be the oldest of what happens to be loaded; a page that brings nothing ends the wait.
- **Shared with the reel sheet.** `ReelCommentsSheet` mounts the same `PostComments` and the same `loadMore`; `CommentAuthorAvatar` is drawn by the thread and by the preview, so they cannot disagree about who wrote a comment.
- **The preview draws the comment's picture and its like (2026-10-31).** The collapsed preview used to render only the author and `text`, so a comment that was only a GIF (empty `text`, a `media` ref) showed as a name in an empty bubble; only the thread drew `media`. Both surfaces now share `CommentMedia` (`compact` is the preview's thumbnail) and `CommentLikeButton` (the heart, `aria-pressed`, the count, the `tap-target` 44 px box). The card hands the preview `thread.like`, the SAME write path as the sheet, so the two hearts read one comment and cannot drift (pinned in `PostCard.commentSync`); a pending row's heart is withheld, as in the thread. A like never opens the sheet (`openFromComment` ignores a `button`). A comment has one text and at most one picture; a mention is a markdown link and a reply is never the preview's comment, so there is no other kind to draw.
- **Fixed on the way.** The thread's list scrolled sideways: the 44 px hit box a small control gets (`tap-target`, the heart at the row's right end) stuck out of the scroller by a few pixels. The scroller now reaches the sheet's edges (`-mx-4 px-4`), so the box stays inside it.

**Seen** at 390 px in a headless Chrome on a fixture card (the preview, the open sheet, the viewport cut to 480 px). **NOT seen on a phone**: the real keyboard (iOS resizes the visual viewport, Android the layout one - the overlay is built for the first and the layout rule serves both, but only a phone settles it), the back gesture, and the focus handed back to the comment button on close.

## The edit picker always lists the attached form (2026-10-21)

`GET /api/forms` returns only the forms its reader owns or manages (`MANAGE_FORMS`), so an editor whose post carries a form they do not manage (a moderator, an officer without that right) saw "Aucun formulaire pour l'instant" under a post that visibly had one (user report, production). `EditPostForm` now passes the list through `withAttachedForm` (`$lib/posts/editableForms.ts`), which reads the attached form by id (`GET /api/forms/:id`, open to any signed-in reader) and puts it first when the list lacks it; a failed read is logged and the list stays as it was. Saving never depended on the picker: `attachedFormId` is written from the selected id, so the form was kept all along - only the display lied. Not changed: the create picker (a new post has no attached form). Who may attach which form is decided by the server since 2026-11-14 ([a post attaches its own entity's form](#a-post-attaches-its-own-entitys-form-2026-11-14)).

## A post attaches its own entity's form (2026-11-14)

An agenda event already linked only its association's forms; a post attached ANY form id, so an
association's post could present another association's form (or a personal one) as its own, and a
personal post anyone's. The server now applies one rule, `apps/social-service/src/forms/form-ownership.ts`,
shared with the events (`assertFormOfAssociation`); the post-only refusals live in
`apps/social-service/src/posts/attached-form.ts`:

| The post | May attach |
|---|---|
| an association's, institution's or list's post (`associationId` set) | that association's forms only - the events' rule, 400 `FORM_NOT_OF_ENTITY` otherwise |
| a personal post | a form its AUTHOR manages (`managesForm`: a personal form they own, or a form of an association where they hold MANAGE_FORMS; a global admin any) - exactly what `GET /api/forms` offers the composer, 400 `FORM_NOT_OF_ENTITY` otherwise |
| an anonymous post | **no form**, 400 `FORM_NOT_ON_ANONYMOUS_POST`: the personal rule above means a form names someone who may be its author, which is what the post hides |

**Decisions.** The OWNER's, 2026-11-14 ("Oui, comme aujourd'hui"): a personal, non-anonymous post
may attach any form its author manages, association forms included. Decided by the lead, 2026-11-14,
reversible: an anonymous post carries no form; stored posts already carrying another entity's form
are left as they are (no row is rewritten).

- **When**: at create, and at an edit that CHANGES the form. An edit that resends the form the post
  carries is never judged again, so a post written before the rule stays editable (and an anonymous
  one may drop its form). A personal post's form is judged for its author, whoever edits.
- **The retired inline `forms` list is refused** (400 `POST_FORMS_RETIRED`, an empty list
  excepted): no client of this repository ever wrote it on create - the composer has sent
  `attachedFormId` since its first version (2026-03), before any store build - so there was no
  supported client to keep a shim for, and the list (titles stored as sent, never checked) was
  dead acceptance. Its input DTOs were deleted. Stored rows keep their `forms` and are still drawn.
- **The pickers follow it** (`attachableForms`, `$lib/posts/editableForms.ts`): the composer offers
  an association's post that association's forms only and an anonymous post none (no form chip; a
  form chosen before switching to anonymous becomes a note and is not sent), and drops a choice the
  identity can no longer attach (the readiness check then asks for a form again) rather than send
  one the server refuses; the edit picker lists the identity's forms plus the one the post carries.
  A refusal that still reaches the client is worded by its code (`publishFailure.ts`).
- **At read**: a post serves only the form's id (and, for the legacy list, the title its author
  stored); everything else the card shows is read through `GET /api/forms/:id` and its own gate (a
  draft, or a form of an archived association, is a 404 to a non-manager -
  [forms](forms.md#an-archived-associations-form-is-closed-by-its-link-2026-11-14)). So a stored post naming a foreign form
  serves no more than the form's own link does. Two reads close the anonymous case for stored
  posts: an anonymous post's form (`attachedFormId`, the legacy `forms`) is withheld from every
  reader its author is withheld from (`withholdFormsOfHiddenAuthor`, on the same branch that strips
  `authorId`; the author and moderators still see it), and `GET /api/forms/:id` serves `ownerId`
  to the form's managers only, asking management ONCE per read (`readVerdict` hands `get` the
  answer where it already had to ask it). **Stored posts are masked at read, never rewritten.
  Measured read-only on production on 2026-11-15** with
  `SELECT anonymous, ("attachedFormId" IS NOT NULL) AS has_form_id, (forms <> '[]'::jsonb)
  AS has_inline_forms, count(*) FROM posts GROUP BY 1, 2, 3` (recounted the same day, ~14:20): 301 posts with neither, 14
  non-anonymous posts with an attached form, 16 anonymous posts with none - ZERO anonymous posts
  carrying a form, and ZERO posts with a non-empty inline `forms` list in any group. So the read-side
  mask covers no stored post today, and the retired inline list was never stored: for stored data,
  no client outside this repository ever wrote it (the question git history could not answer).
  **Still not measured:** the posts naming a FOREIGN form - the statement does not look at whose
  form it is.
- **`POST_FORMS_RETIRED` has no client wording, deliberately**: no screen can send the list, so the
  refusal reaches only a hand-made request, which reads the typed code. A string no user can be
  shown would be dead text.
- Proof: `posts.service.attached-form.spec.ts` (each post kind, the anonymous post, the retired
  list, an edit changing, keeping, removing and a personal post's author),
  `posts.service.anonymous-list.spec.ts` (the withheld form), `forms.service.draft.spec.ts`
  (`ownerId` to managers only), `editableForms.test.ts`, `publishFailure.test.ts`,
  `CreatePostForm.anonymousForm.svelte.test.ts`.

### The thread on a phone is the CanaReels drawer, with nothing quoted above it (user, 2026-10-23, phones only)

`PostCommentsSheet` picks by `phoneViewport()` (below `md`): the shared `shared/CommentsDrawer` - the very component `ReelCommentsSheet` is built on - rising over the interface on `motion-sheet-in` over a dimmed, tappable backdrop, closed by a drag down on its grabber/title, Back (one history entry), Escape, the X or a tap above. Over the page (`scrim`) it is portalled to the body, `aria-modal`, `focusTrap`ped, and the opener (read at initialisation, BEFORE `focusTrap` moves the focus) gets the focus back. It rides the keyboard (`keyboard-aware-bottom`, capped at `--app-viewport-height`) exactly as the reels sheet does. From `md` up the dialog (`Modal`) is unchanged. **The quoted-post reminder (avatar, author, two lines of text) under the title is REMOVED everywhere**, dialog included; the sheet no longer takes a `post` prop. Tests: `PostCard.drawer.svelte.test.ts` (phone) and `PostCard.sheet.svelte.test.ts` (wide). Only a phone confirms the entrance feel and the soft-keyboard behaviour.

## The formatting row keeps the keyboard and the footer's height (2026-11-06)

The owner reported that on a phone the keyboard closed as soon as text was selected to be formatted, and
that the screen kept moving. Decided: the keyboard stays open while selecting and while tapping the
toolbar, the toolbar is pinned above the keyboard, and nothing jumps.

**Read on the benches, and NOT reproduced** (real post composer, test accounts, nothing published):
- iPhone 12, iOS 27.0.1, installed build, taps through WebDriverAgent: double tap on a word (selection
  and handles), "Aa", Bold, a handle dragged across "world", twelve line breaks so the editor scrolls,
  then Bold on a selection in the last line. The keyboard stayed up at every step, the selection
  survived Bold, the scroll position held, the toolbar stayed on the keyboard.
- Mi 9T, Tauri app, AOSP LatinIME and the ADB keyboard: long press, "Aa", Bold: `mInputShown=true`
  throughout, toolbar pinned.
- Desktop emulation: Bold fires no `focusout`; the editor is rebuilt by `renderPlainTextToMentionEditor`
  (one burst of childList mutations) and the selection is restored after it, which is why the keyboard
  survives. The rebuild is therefore NOT the cause on these engines and was left alone.

**What was real and is fixed:** "Aa" swapped the attachment chips (two rows on the Mi 9T, THREE on the
iPhone 12) for one row of icons, so the footer shrank and the text area above it grew by 148 pt in the
middle of a selection. Holding the old height under a single icon row left a blank band, so the
formatting actions are now LABELLED CHIPS of the attachment chips' own class, wrapping the same way:
`MarkdownComposerToolbar`'s `chipClass` prop draws icon + word (Paraglide `md_toolbar_*`, lucide icons,
the bar's `chipClass`/`idleChip` tokens), and "Aa" is a same-size content swap with nothing empty.
`PostComposerBar` also binds the chip row's height while it is drawn and keeps it as the slot's floor,
for the few points two wrappings can differ by. `PostComposerBar.svelte.test.ts` pins both (eight
labelled chips of the chips' class, wrapping; the floor).

**Owed:** a read on Gboard (the Mi 9T has no Gboard, only AOSP), on the iPhone with a finger rather than
WebDriverAgent's synthetic touches (a real long press and real handle drags), and on mobile web
(Chrome Android, Safari iOS), where the overlay's `top 180ms` transition follows a visual-viewport pan
and was not measured. If the keyboard still drops there, the first thing to log is `focusout` on the
editor and the `visualViewport` height around it.

## One tap likes, a hold chooses (2026-11-09)

Owner decision (design audit S2, Facebook's rule): the reaction button of a post's action bar (`PostActions`) no
longer opens the picker on a tap.

- **Tap** = `onQuickReact` -> `PostCard.handleReaction(userReaction ?? DOUBLE_TAP_REACTION)`: "J'aime" when the
  reader has no reaction, and the same call with their own reaction type takes it back (`toggledReactions`). The
  optimistic update, mute refusal and rollback are the picker's own path, as for the double tap.
- **Hold** = the picker (`longPress`, 450 ms, 10 px slop): a press that travels is a scroll and opens nothing, and the
  click ending a hold is swallowed so opening never also likes. A hold while reacted opens the picker to change it.
- **No gesture needed**: the context menu (Menu key, Shift+F10, right click), ArrowUp on the button, and a
  button named "Add reaction" (`data-post-react-picker-open`) that is a REAL 44 px target beside the react button, with a chevron (it was `sr-only`, 1 pt by 1 pt, so the iOS accessibility tree and the rig could not land on it - S17, 2026-11-20; an invisible overlay was refused because a tap on it would like the post). The button carries `aria-haspopup`; its name
  is the reader's reaction (or "React") and its `title` states the tap/hold rule. It has no `aria-pressed` on purpose
  (the poll tests and the card read `button[aria-pressed]` as poll options).
- The open picker closes on Escape (focus back on the button) or a tap elsewhere (`clickOutside`, the button
  ignored: a tap there likes and `handleReaction` closes it). The reactor list, the counts and the server API are
  untouched; the double-tap like on media posts is unchanged.
- Pinned by `PostActions.oneTap.svelte.test.ts` (fake timers) and `PostCard.doubleTap.svelte.test.ts`.
- **Owed**: a phone reading of the hold while scrolling the feed (no accidental picker, no accidental like) and of
  the picker's clearance above the bar.

## Who a reply answers (the "in reply to" line)

Replies are threaded FLAT under the thread root: `parentId` is always the root, one column. The root
alone cannot say whom a reply answers, so the "in reply to" line used to name the root's author on a
reply to a reply (Bob answers Alice's reply to Carol, and the line read "Carol"). The composer now also
sends `replyToId`, the comment actually tapped; the server keeps it only when it is another comment of
the same thread (`comment-reply-target.ts`: a comment of ANOTHER thread is a 400, one that no longer exists is a logged downgrade to a reply under the root) and stores it in the `posts.comments`
JSON beside `parentId` (no migration). The line reads `replyTargetOf` (`commentAuthor.ts`): the comment
`replyToId` names, else the root - so older comments and replies to the root are unchanged, and a
deleted answered comment draws no badge (the root would name the wrong person). A kept draft stores the answered comment's id.

## Pinch to peek on a photo (owner, 2026-12-13)

Decision: [pinch-to-peek-on-post-photos](../../decisions/2026-12-13/pinch-to-peek-on-post-photos.md). Instagram's gesture: two fingers on a PHOTO enlarge it under the fingers, it follows them, and on release it animates back. Nothing stays zoomed and no viewer opens. Videos are not concerned. The photo viewer's own zoom (`MediaLightbox`) is unchanged.

**One implementation, three files.**

- `utils/pinchPeek.ts` (pure, `pinchPeek.test.ts`): `nextPeekPhase` (`idle` / `peeking` / `releasing`, decided by the POINTER COUNT alone: two start it, a lift, a third finger or a cancel ends it, and a release is final for its sequence), and `peekTransform`, which is `zoomAboutPivot` of `utils/pinchZoom.ts` from the identity about the starting midpoint (relative to the photo's centre), plus the midpoint's travel. Scale is clamped to `[1, PEEK_MAX_SCALE]`: a peek never shrinks a photo.
- `actions/pinchPeek.ts` (DOM, `pinchPeek.test.ts`): the action. Pointer events of type `touch` or `pen` on the node; a mouse never peeks.
- `PostMedia`'s `peek` prop wires it to a picture: on the feed's picture button (a lone photo, every grid cell, a carousel cell) and on the `galleryMode` picture, which is the CanaReels pane (`ReelMediaPane`). It is opt-in so a thumbnail or a comment's picture is untouched.

**The enlarged photo is a COPY** in a `position: fixed` element on `document.body`, at the real photo's rect, `z-index` one rung under the pinned gates (above every overlay, the viewer included): the card's `overflow-hidden` would cut the real element and `.page-scroll-wrap`'s `will-change: transform` makes it the containing block of every `fixed` inside it. The real photo is `visibility: hidden` while the copy is out. A scrim (`--color-cn-scrim`) fades in with the scale.

**What it must not break, and why it does not.**

- One finger: the action never calls `preventDefault` for it (a test pins it), so scrolling the feed, the tap that opens the viewer, the double-tap like, the carousel's horizontal swipe and the reel viewer's vertical swipe are untouched. The viewer's own touch classifier already treats `touches >= 2` as `pinch` and drives nothing.
- No page zoom instead: `touch-action: pan-y` on the photo node removes `pinch-zoom` from what the engine may do for a gesture starting there (one finger still scrolls), a non-passive `touchmove` refuses the engine's pan while two fingers are down, and WebKit's `gesturestart` is cancelled on a photo. `.page-scroll-wrap` keeps `touch-action: pan-y pinch-zoom` unconditionally, as [design-reference](../design-reference.md) section 28 requires; its double-tap trade-off is not reopened. Nothing here is measured on a device yet: that is the reading below.
- The click a finished peek might make is swallowed once (a window capture listener, as the viewer does for a mouse drag), so a pinch never opens the viewer. The listeners are bound ONLY while that guard is armed (from the release to the click, or to the next pointerdown anywhere, or a click with `detail 0`, i.e. a keyboard activation), never one per photo for its whole life.
- A pointer map that a lost `pointerup` left stale cannot start a peek from one finger: a PRIMARY pointerdown is the first contact of a gesture, so it rebuilds the map. A new peek while another copy is still landing is accepted (the old copy is removed and its way back cancelled).
- The way back uses `--motion-slow` and `--motion-ease-out`, read from the document, and the copy is removed when the animation's `finished` resolves, not on a timer; under `prefers-reduced-motion` (or with no animation support) it goes at once.

**A VIDEO PEEKS TOO, IN THE CANAREELS PANE ONLY (owner, 2026-12-15, Instagram).** The same action takes a `<video>`: the copy is a `<canvas>` redrawn from the playing element at every presented frame (`requestVideoFrameCallback`, else `requestAnimationFrame`; a render loop, the gesture stays decided by the pointer count). If a PLAYING clip's `currentTime` moves and no frame callback comes for two rAF ticks in a row, that peek draws on every rAF tick (decided per frame, never by a timer). The real clip is hidden with `opacity: 0` (NOT `visibility: hidden`: an engine may stop presenting frames of a hidden video and freeze the copy while the sound runs), its previous inline value restored on release, and is never paused or moved, so sound and progress go on. A draw failure is logged once per peek; the loop logs its start (mode) and stop. `PostMedia` wraps the gallery-mode player in a `{@attach fromAction(pinchPeek)}` div (`ReelMediaPane` passes `peek`); a clip with no decoded frame yet does not peek; the feed's clip is untouched. The scale maths is the photo's (1x to `PEEK_MAX_SCALE` 4x, about the pinch midpoint, following it). **The reel viewer's swipe**: it already ignored every touch sequence that began with two fingers or more and a lone finger left after a lift; it now also gives a drag back when a second finger lands on one already taken (the page springs home with no verdict), pinned by `ReelViewer.svelte.test.ts`. The viewer is portalled out of every `swipeBack` host, so `data-swipe-back-off` is not needed; Android's own edge-back cannot be switched per pinch (its exclusion rects are read at touch start) and is part of the reading. Reading: taken 2026-12-16, result below.

**What the tests prove, and what they do not.** happy-dom proves only the WIRING: the phase decisions, the copy's creation and removal, the guard's lifetime, the absence of `preventDefault` for one finger. The real touch behaviour is NOT proven by any test here: `touch-action: pan-y` keeping the engine from zooming the page, `gesturestart` on WebKit, the click a multi-touch really ends with, and the WAAPI landing are a DEVICE reading on the Mi 9T and the iPhone.

**Reading owed on a phone** (the device procedure is in the pull request): pinch a feed photo, then a photo in the CanaReels viewer, on the Mi 9T and the iPhone: it enlarges, follows, returns; scrolling, swiping and the double-tap like still work; the page does not zoom.

**Video pinch READ (lead, bench iPhone 12, 1.11.0-alpha.3, build 101100003, 2026-12-16): PASS.** A two-finger pinch on a playing video reel enlarged it under the fingers with the overlays hidden; two frames captured 2.5 s apart during the hold differ (the enlarged copy keeps moving); on release it animated back to the SAME reel with playback continued (progress bar advanced, about 10% to 25%); a vertical one-finger drag with a second finger landed then lifted while the first kept dragging did not change reel; a one-finger swipe still changes reel; a pinch on a photo reel enlarges it too. Not taken: sound was muted on the bench so "sound goes on" was not heard; tap pause and double-tap like were not re-read. **Android:** under the owner's decision (b) of 2026-12-16 ([decisions](../../decisions/2026-12-16/canareels-video-pinch-iphone-pass-counts-for-android.md)) this iPhone pass counts for Android; the doubt stays written down: a pinch driven through uiautomator2 on the Mi 9T was inconclusive (the peek copy appeared, the text did not visibly enlarge) and the left/right edge "no Back" check was not taken.
