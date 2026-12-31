## P2 - Social spaces: audience, governance and community locks

target: 1.12.6

_Trimmed 2026-12-31: every code item of this area is built, and the sections below keep only a blocked item,
readings. The built work lives on the wiki pages below._

Built and removed: the institution staff-by-campus door ([institution-reach](../institution-reach.md)), the
`MANAGE_ASSO` comment, community autonomy ([decision](../decisions/2026-12-24/communities-are-autonomous.md)), the
platform-admin elevation ([decision](../decisions/2026-12-24/a-platform-admin-acts-in-an-association-only-once-seated.md)),
homonyms ([homonyms](../association-homonyms.md)), creation requests ([requests](../association-creation-requests.md)),
the community moderation journal ([journal](../community-moderation-journal.md)), "Seen up to", the whole of the
governance-follows-reach reform (WP-R0 to WP-R5, WP-D1, WP-D2, WP-E, WP-I, WP-L, WP-Q1, WP-Q2:
[spaces-and-audiences-reform](../spaces-and-audiences-reform.md), [event-slice-validation](../event-slice-validation.md#44-as-built-wp-e-2026-12-28)),
the CanaReels send to community salons (RC-8, [section 23](../frontend/modules/reels-in-chat.md#23-what-the-salon-package-rc-8-built-2026-12-24),
with the re-preparation of a take the app leaving the view stopped, built 2026-12-31), and the one CanaReels viewer for every
post ([posts](../frontend/modules/posts.md#one-viewer-for-every-post-canareels-owner-2026-11-26-built-in-190)).

### Blocked: stage two of the `openedAt` drop (held migration)

A held `ALTER TABLE spaces DROP COLUMN "openedAt"`, migration 268+ with its `canari:hold-for-owner` header (model: 264).
Waits until the `prod-released` tag is a release that no longer maps `openedAt` (the first is the stable cut from 1.12.5 or later; read `git tag --points-at prod-released`):
`migration-drop-column.test.mjs` reads the entity at that tag and fails any drop of a column the tagged image still maps.
Build it the day the tag names such a release.

### CanaReels sent to community salons (RC-8): the salon send path and the salon rows of "Envoyer à..."

Built ([section 23](../frontend/modules/reels-in-chat.md#23-what-the-salon-package-rc-8-built-2026-12-24)).

- **Reading owed**, on the first pre-release carrying it (Mi 9T and dev web; prose, not a stable gate): with a rig community
  of two members and a writable salon each, run the five steps of the last paragraph of section 23 and write the result in it,
  plus one step: background the app during a salon take's preparation, return, the bubble resumes without a Retry.
- One file for a salon, a DM and the feed: closed 2026-12-31, the salon's file stays its own ([decision](../frontend/modules/reels-in-chat.md#23-what-the-salon-package-rc-8-built-2026-12-24)).

### P2 - A post's pictures and videos: the layout from one to many, designed (owner, 2026-11-15)

The one viewer, the counter, the dots and the save are built ([posts](../frontend/modules/posts.md#one-viewer-for-every-post-canareels-owner-2026-11-26-built-in-190)).

- **Reading owed on both phones:** tap a lone picture, a lone video, a grid cell and the "+N" of a 6-picture post and of a
  picture-plus-PDF-plus-poll post; swipe to both ends (no wrap), read the "3/9" counter and dots; close returns to the feed at the
  same place; the rail's save (a picture lands in the gallery or Downloads, a video in the gallery) and the information button
  (publisher, date, name, size, pixels), closed by its X and by Back; plus the card zone (a lone link, a lone PDF, the combined
  post), feed and post page.
- Layout in the feed and the duplicate header/action paths: closed 2026-12-31, nothing to build ([decisions](../frontend/modules/posts.md#decisions-of-2026-12-31-taken-by-the-lead-during-the-owners-absence-reversible)).

### P2 - governance follows reach: an association reaching two BDEs' spaces is governed by either (proposal written 2026-11-02)

Built, every WP ([spaces-and-audiences-reform](../spaces-and-audiences-reform.md)). **Reading owed:** edit the audience of a
validated event reaching two governors' spaces and read the organiser's new "audience changed" row (`event_pending_spaces`).
