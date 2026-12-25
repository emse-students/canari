## P2 - the audience audit of 2026-11-14: what the campus x formation model leaves open

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](owner-decisions-of-2026-11-17.md))._

A read-only audit of every surface that serves content, against the one statement of who sees what
(`apps/social-service/src/spaces/reader-spaces.ts`,
[profiles-and-access](../profiles-and-access.md), [reform](../spaces-and-audiences-reform.md)).
**Sound, traced to the query:** the feed and its tabs, the search, a post by id, comments,
reactions, polls, mentions, pins, republications, member reposts, the bell's post-bound rows, lives
(list, key, manifest, withheld chat, pushes), nominative read grants, the write of an audience
(bounds G8 / D1), the internal routes, an account switch on one device. The findings that are a
weakness are tracked privately until fixed; one shipped with this entry (a scheduled post read
through its event's card). What is left, each a defect to fix or a decision already taken:

### Decided, not built

- **D32 - two cursus pay the most favourable price - BUILT, and this bullet was stale** (checked 2026-11-30: pricing
  and every condition read `cursusViews` (`cursusViewsOf`, `form-quote.ts` `cheapestCursus`,
  [forms](../frontend/modules/forms.md)), the directory filter `cursus-filter.ts` and `GET
  forms/criteria/formations` (`FORMATIONS_SQL`) read every well-formed entry; the text below is what was true before 2026-11-14).
  **The audit's wording:** Prices, question visibility and the right to
  submit read the FIRST cursus only: `legacyColumns` (`core-service/src/users/miconnect-profile.ts`)
  feeds `PricingFactsService.fetchProfile`, and nothing in `forms/` or `pricing/` reads
  `users.cursus`. Same leftover: the directory's `formation` filter and `GET
  forms/criteria/formations` see the first cursus only.
- **Staff in the app.** A staff account (a campus, an empty cursus) has no space: the agenda shows
  it memberships and read grants only, in the app and through its subscription link alike
  ([owner, 2026-11-15](../profiles-and-access.md#a-staff-accounts-subscription-shows-its-in-app-agenda-owner-2026-11-15));
  the shop, the partnerships and the association directory are empty for it. NOT opened by campus (owner, 2026-11-14): the door is a
  nominative read grant, which now opens the directory, the shop and the partnerships of its cell
  beside the posts and the agenda
  ([as built](../profiles-and-access.md#a-grant-opens-everything-of-its-cell-owner-2026-11-14)).
- **The campus and formation admin (G5, WP-D1b)** was not built on 2026-11-14 and is now designed
  ([as designed](../spaces-and-audiences-reform.md#wp-d1b-as-designed-2026-12-24)). Before it, adding a formation or a campus today
  means changing together: `SPACE_FORMATIONS` / `SPACE_CAMPUSES`, the CHECK constraints of
  migrations 071 and 078, `FORMATIONS` / `CAMPUSES` in core-service and the frontend, the enrolment
  blueprint, the audience grid and the agenda filter.

### Dead zones and inconsistencies

- **A nickname report reaches no BDE moderator** (`reportInBdeScopeSql` has no branch for it): the
  platform admin alone sees it.
- **A profile correction does not drop the feed cache** - BUILT 2026-11-30: the corrected
  reader's pages are dropped ([profiles-and-access](../profiles-and-access.md), "Cache").

### Closed by the owner, 2026-11-14

- **The anonymous link preview of a post stays as it is**, for every post but the ones restricted
  to a public (students-only, an institution's students or staff) - the question
  `post-preview.service.ts` left open is answered.
