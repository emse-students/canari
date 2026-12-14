## P2 - Social spaces: audience, governance, community locks and moderation journal

target: 1.10.3

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### An institution reaches the staff of its campuses beyond posts: shop, partnerships, directory, lives (owner, 2026-11-19)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

**Decided by the owner on 2026-11-19** (*"Oui, par campus, comme les posts"*,
[decisions](../decisions/owner-decisions-of-2026-11-19.md)). The audience audit of 2026-11-14 found a staff account
(a campus, no cursus) sees nothing of an institution beyond its targeted posts: the shop
(`ProductsService`, `associationVisibleToViewerSql`), the partnerships (`PartnershipsService`), the
association directory and the institution's lives. They open to every staff account whose campus is
one the institution's audience rules reach - the same campus test as the posts' door
(`institutionReachStaffCampusDoorSql`), one SQL fragment shared, never a copy.

**Owed:** the association-level visibility predicate gains that staff-by-campus disjunct for
INSTITUTIONS only (an ordinary association is unchanged); integration specs per reader (staff of a
reached campus sees it, staff of another campus does not); re-read the agenda subscription and the
legacy no-reach posts and events against it; the as-built section of
[profiles-and-access](../profiles-and-access.md). Reversible: one disjunct.

### CanaReels sent to community salons (RC-8): the salon send path and the salon rows of "Envoyer à..."


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

Moved out of `1.7.0` by the owner on 2026-11-16
([decisions](../decisions/owner-decisions-of-2026-11-16.md#decided-the-evening-of-2026-11-16)): the "Envoyer à..."
list can draw salon rows (the share picker's rows,
[reels-in-chat section 22](../frontend/modules/reels-in-chat.md#22-the-two-paths-owner-2026-11-16)),
but the reel sheet lists none and a salon's camera takes photos only until this ships
([2.3](../frontend/modules/reels-in-chat.md#23-salons), [15.4](../frontend/modules/reels-in-chat.md#154-a-moderators-delete-in-one-place-erases-the-file-everywhere)).

What it is:

- **The client salon send of a reel** (RC-8): a reel `MediaMsg` into a salon, the `chat-reel` class,
  the salon declaration RC-14 already accepts on the server.
- **The `channel_messages` `mediaId` migration**, already APPROVED by the owner (15.4, 2026-10-30): the
  salon row names its media so a purge can find it.
- **A moderator's delete purges through `chat-reel-purge`** with the ownership ALLOWLIST (only a media
  the deleted message names, under the class it was uploaded as), so one salon delete erases the file
  everywhere it was sent (D-oneblob).
- **The salon media-download access check**: a salon reel is served only to a member of that salon.
- **The salon rows in the sheet** (15.8): listed where the member holds `SEND_MESSAGES`, is not muted
  in the community and the salon is not read-only for them; `reelMessages = !isChannel` lifted for a
  salon that passes; the salon readings of 21.4 (a salon target, a salon moderator's purge read as a
  tombstone in a DM).

### P2 - a community's own moderation leaves no trace its co-moderators can read


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

**Decided by the owner, 2026-12-06** ([open-questions](../open-questions.md#is-a-communitys-own-moderation-journaled---decided-owner-2026-12-06)): yes, a journal per community that its co-moderators read (decision 13 of [moderation-authority](../moderation-authority.md#the-journal-and-the-notice)).

Build: a community's nickname clears and message removals are journaled, for the community's own moderators to read, which needs a place kind the journal does not have (a community) and a fourth peer set (its moderators). Sits beside [the peers' journal](../moderation-and-blocking.md#the-moderation-journal-decision-13). A migration, so held for the owner's approval line unless the lead's delegation covers it.

### P2 - A post's pictures and videos: the layout from one to many, designed (owner, 2026-11-15)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Owner, 2026-11-26 - THE UNIFICATION, the reason being "Globalement, je veux une app homogene"** ([decisions](../decisions/owner-decisions-of-2026-11-26.md), items 1, 2, 3 and 5): the same thing looks and behaves the same everywhere. To build, in `1.9.0`:

- **BUILT (2026-12-06, PR of the `post-single-viewer` branch) - ONE viewer for every post: CanaReels (`ReelViewer`)**, whatever is tapped - a photo, a video, the "+N". `MediaLightbox` is no longer used for a post ([posts](../frontend/modules/posts.md#one-viewer-for-every-post-canareels-owner-2026-11-26-built-in-190)). The rail carries the picture's save and an information button (`MediaInfoPanel`, shared with the lightbox).
- **ONE control set** in full screen: a thin draggable scrubber, tap = play or pause, long press = pause, the time shown while dragging. The conversation viewer takes it too, and keeps its own shell ([video-player](../frontend/modules/video-player.md): it is not folded into the reel pager).
- **BUILT (2026-12-06) - Stop at the edge**: no wrap past the last or the first media; a "3/9" counter and dots showing the position, display only plus swipe (the recommended option, taken as reversible).
- **Remove the duplicate paths** the inventory found: `MediaLightbox` for posts; the `lightbox` and `conversation` `VideoPlayer` variants converging on one; `BlurredBackdrop` against `ReelBackdrop` (one backdrop); `PostHeader` against the `ReelSlide` author line (one author-and-date line); `PostActions` against `ReelActionRail` (one placement of share).

Shipped ahead of it in `1.8.3` (not part of this entry): the post page's full text, the moderation preview's single-post reel, the comment picture's titled viewer, the grid viewer's Download, one date (`publishedAt`), post audio in the voice-note player.

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

**Owner, 2026-11-19:** a post with several pictures or videos shows a CAROUSEL with a counter (as
Instagram); a single one shows at its own shape ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

The second half of the owner's decision "Une seule famille de cartes" of 2026-11-15. The first half
shipped as the card zone - one card family for every non-media attachment, the fixed order text,
media, cards, poll, action bar, a form drawn once, the hero for a lone attachment
([posts](../frontend/modules/posts.md#the-card-zone-one-family-a-fixed-order-owner-2026-11-15)). What
is left is the media block itself, which the owner asked to be thought through: *"un truc beau,
coherent et pratique"*.

What exists ([posts](../frontend/modules/posts.md#several-media-square-cells-and-a-n-past-four-2026-10-05)):
one picture at its own shape under the `--media-max-height` ceiling; two side by side; three as one
large square and two stacked; four as 2x2; more as 2x2 with a "+N" veil; every cell square, a video
cell cropped; the viewer swipes through all of them; a tap on a video opens the CanaReels viewer.

To decide and build, against Instagram for the feed and the Messenger/Facebook numbers of
[design-reference](../frontend/design-reference.md):

- one to five-plus pictures: keep the grid, or a swipeable carousel with a counter (Instagram), and
  where the "+N" belongs; the feed and the post page may differ;
- portrait, landscape and square: the first picture's shape setting the block, or a fixed 4:5;
- a video in a grid: its poster, a duration badge, muted autoplay or not;
- the after-shots owed for: a lone image, 2, 3, 4 and 6 images, a mix of image and video, at 390 and
  1080 px.

**Reading owed on both phones (the unification above):** tap a lone picture, a lone video, a grid cell and the "+N" of a 6-picture post and of a picture-plus-PDF-plus-poll post; swipe to both ends (no wrap), read the "3/9" counter and the dots on the media's bottom edge; close returns to the feed at the same place; **the rail's save on a picture (a file lands in the gallery or Downloads, named as posted) and on a video (still the gallery), and the information button on a picture, a video and a carousel media (publisher, date, name, size, pixels), closed by its X and by Back before the viewer.**

Reading owed with it, on both phones: the card zone of the first half (a lone link, a lone PDF, the
combined post of the 2026-11-15 shots), feed and post page.

### P2 - governance follows reach: an association reaching two BDEs' spaces is governed by either (proposal written 2026-11-02)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The owner chose "the BDE of origin alone" for content crossing spaces, but `holdsBdeFlagOverSql`
(`apps/social-service/src/spaces/bde.ts`) grants validation and management to the BDE of ANY space
an association's audience reaches; on a campus split between two BDEs the default whole-campus
audience puts every new association under both, and the per-campus audience bound lets each BDE
rewrite the other's audiences. `MODERATE` is still global, the moderator tier may edit others'
posts, and a BDE manages the members of an institution reaching its space. The proposal - audience
and dependencies as two independent axes with two admin panels, an association or list under at
most one BDE (two levels, enforced by triggers) and one governor per space, set by hand by the
platform admin with a journal, institution-only item narrowing, events and partnerships validated
per governor slice, a comparison of associations, lists and institutions, three quick wins that
ship before the reform (WP-Q1 partner rights, WP-Q2 an acceptance re-opens a validated event, WP-L
a list collects through a delegation its receiver accepted, built in
`feat/lists-collect-through-delegation`), the reform's WP-R0, WP-R1, WP-D1, WP-D2, WP-R4, WP-I,
WP-E and WP-R5, and the owner's decisions (no question left open) - is
[spaces-and-audiences-reform](../spaces-and-audiences-reform.md). Once it merges every WP is built;
each migration waits for the owner's hand-merge.

### P3 - Edges of the community removal lock, left by the review of #2284 (2026-10-24)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

- **A salon reorder can deadlock with a departure or a community deletion.** A departure now locks
  the community's private salons in one order (`ORDER BY id`) before the membership rows, and a grant
  and `hardDeleteWorkspace` take salon rows before membership rows (the grant-vs-deletion cycle
  #2284's review found is closed; since 2026-10-26 `hardDeleteWorkspace` also opens with the
  removal lock, so it is serialised with every departure). Left: the reorder transaction writes
  several salon rows in the order the client sent, so it can cross a departure on two salons.
  PostgreSQL aborts one side (`40P01`); an aborted departure settles `cancelled` and is retried
  inline, a reorder is answered 5xx. The fix is the same `ORDER BY id` lock (a `SELECT ... FOR
  UPDATE`) before the bulk write.
- **A group retirement runs after the commit, outside any lock.** A makes a salon public, B makes it
  private again (the idempotent mint returns the same group G), then A's retirement deletes G on
  chat-delivery and nulls `distributionGroupId`: a private salon with no group. The fix is a
  conditional retirement - `UPDATE ... WHERE "distributionGroupId" = G AND NOT "isPrivate"`, and the
  delete only when that row changed.
- **Case.** The removal bound's member map takes the LAST of two membership rows differing only by
  case; it should merge their roles. Allowlist entries written before the actor id was lowercased may
  be mixed case, which `stripFromChannels`' exact compare misses: one `GROUP BY` over production's
  `allowedUsers` for an uppercase letter settles whether any exist. A comma inside a user id would
  corrupt the comma-separated `allowedUsers` column (theoretical).
- **An invitation that reads a salon public and loses the race to a private flip** announces it
  `public` and grants nothing (pre-existing): the flip's allowlist does not name the invitee.

Re-read 2026-11-11: the four edges are unchanged in code; re-read again 2026-12-11.

([social-service](../services/social-service.md#removals-are-bounded-by-the-actor-and-so-is-hiding-a-salon-2026-10-24))

### P3 - The who-reacted dialog: the likers of a comment


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

The dialog and its hover preview are built ([who reacted](../frontend/modules/posts.md#who-reacted-a-dialog-with-a-short-hover-preview-owner-2026-12-06)).
The phone and desktop readings were dropped (owner, 2026-12-10: no reading owed before the stable). Not done: a comment like is a heart and a count with no list of likers on the client,
so "who liked this comment" needs a server field before the dialog can serve it.

### P3 - "Seen up to": one server-side date per account, for the "Nouveau" badge and a real "unseen" first in Pour toi (owner, 2026-11-10, after 1.6.9)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

**Decided by the owner on 2026-11-10 (decision B of the 1.6.9 feed tabs). To build AFTER the
`1.6.9` stable; not built.**

**What exists.** The "Nouveau" corner badge of the feed is drawn from ONE per-device instant: the
localStorage key `LAST_SEEN_KEY` (`posts_last_seen_ts`) in `frontend/src/routes/posts/+page.svelte`,
moved forward by an `IntersectionObserver` as posts scroll into view (`lastSeenTs`, `isNew`). Two
devices of one account disagree, a reinstall forgets it, and the server knows nothing of it - which
is why Pour toi's first band is "a followed post under 48 h" and not "a followed post not yet seen"
([posts](../frontend/modules/posts.md#the-owners-decisions-of-2026-11-10), decision 11).

**What is decided.** ONE date per account on the server - "seen up to" - never a per-post history:

- the client advances it (never backwards) as it does `posts_last_seen_ts` today, and reads it at
  start, so the badge agrees across the account's devices;
- Pour toi's first band then becomes "a followed post placed after the reader's seen-up-to date",
  the date read once per ranking and kept in the snapshot, like `asOf` (`for-you-feed.ts`).

**What the build owes:**

- the column or table (a migration), its write endpoint (monotone: a value below the stored one is
  ignored, so two devices cannot move it back), and its read with the feed's first page;
- **one line in the GDPR register** ([register-of-processing](../compliance/register-of-processing.md),
  row C5: the date a reader last scrolled their feed, kept until the account is erased) and the
  matching sentence of the privacy policy - both, in the same pull request;
- the badge read from it on every device, `posts_last_seen_ts` kept only as the offline copy;
- tests: the monotone write on PostgreSQL, the band computed from the date, two devices converging.
