## P2 - Social spaces: audience, governance and community locks

target: 1.12.6

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

**Narrowed 2026-12-27.** Built and removed from this entry: the institution staff-by-campus door of the
association-level surfaces ([institution-reach](../institution-reach.md#an-institution-as-a-whole-opens-to-the-staff-of-its-campuses-owner-2026-11-19-built-2026-12-25)),
the `MANAGE_ASSO` comment (E3), the community-autonomy wording
([decision](../decisions/2026-12-24/communities-are-autonomous.md)), the platform-admin elevation
([decision](../decisions/2026-12-24/a-platform-admin-acts-in-an-association-only-once-seated.md)), the homonym rule and
label ([homonyms](../association-homonyms.md)), association creation requests
([requests](../association-creation-requests.md)) and the community moderation journal, migration 257
([journal](../community-moderation-journal.md)). The campus and formation settings are in flight in #5330 (WP-D1b).
**Built 2026-12-27 and removed:** "Seen up to", one server-side date per account (migration 258, [posts](../frontend/modules/posts.md), register C5).
**Built 2026-12-28 (draft, migration 261 held):** WP-E, events validated per space slice ([reform 4.4](../event-slice-validation.md#44-as-built-wp-e-2026-12-28)); **the web view of one line per slice built 2026-12-29**. **Built 2026-12-28:** WP-R5's `openedAt` stage one (the column is unmapped from the entity, the admin view and the
client type; every pair has existed since D17, and the "OPEN spaces" wording left the comments), and the audit of the
owner's decisions of 2026-12-24 against the tree: campuses and formations are platform settings (#5330), communities
have no link with associations (the wording is gone, [decision](../decisions/2026-12-24/communities-are-autonomous.md)),
the homonym rule and label, the elevation rule with the Lydia exception, and BDE rights bounded to the spaces it governs
(WP-D2, WP-R4) are all built and pinned by tests.
**Built 2026-12-31:** the party notices of the causes beyond a date move and a partner joining (one key, `event_pending_spaces`, floor 1.12.6, [event-slice-validation](../event-slice-validation.md#44-as-built-wp-e-2026-12-28)); **WP-I is built** (two columns per item, migrations 162 and 165, [institution-reach](../institution-reach.md#an-institutions-reach-per-calendar-event)), not the two tables the reform first drew.
**Left, blocked:** the **stage two of the `openedAt` drop** (a held `ALTER TABLE spaces DROP COLUMN "openedAt"`). Blocked until the stable carrying stage one (1.12.5) is in production: `migration-drop-column.test.mjs` reads the entity at the `prod-released` tag (still `v1.12.4`, which maps the column) and fails any drop of a column that image still maps, so the file cannot go green before the tag moves. Then build it as migration 268+ with its `canari:hold-for-owner` header (model: 264). **Reading owed, prose, on the first pre-release carrying it:** edit the audience of a validated event reaching two governors' spaces and read the organiser's new "audience changed" row (`event_pending_spaces`) on the Mi 9T; plus the readings of the sections below.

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
which the reel sheet did not list and a salon's camera could not film until the build below
([2.3](../frontend/modules/reels-in-chat.md#23-salons), [15.4](../frontend/modules/reels-in-chat.md#154-a-moderators-delete-in-one-place-erases-the-file-everywhere)).

**Built since (RC-14, #2898):** migration `122_channel_message_reel_media_id.sql` (the salon row declares `reelMediaId`) and the moderator's delete purging through `chat-reel-purge` with the ownership allowlist.

**Built (2026-12-24, [section 23](../frontend/modules/reels-in-chat.md#23-what-the-salon-package-rc-8-built-2026-12-24)):** the client salon send of a reel (a salon attachment, its raw take encoded once, uploaded as `chat-reel`, the file declared on the post), the salon rows of the sheet where the member may post, the salon's own camera, and the download question settled (any signed-in account may fetch the opaque blob, accepted and pinned by a spec).

**Reading owed, on the first pre-release carrying it (Mi 9T and dev web; prose, not a stable gate):** a salon target, and a salon moderator's purge - the steps are the last paragraph of section 23. Left after it: one file shared between the salons, the DMs and the feed of a single press (a salon uploads its own today).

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
