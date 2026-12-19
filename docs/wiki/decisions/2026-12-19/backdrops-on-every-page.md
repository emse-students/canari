# The decorated backdrops reach every signed-in page (owner, 2026-12-19)

After the nine section backdrops of [2026-12-18](../2026-12-18/section-backdrops.md) the owner asked why `/notifications`, `/dashboard`
and the other pages were still bare. Charter: **principle 6 (kindness)** and **7 (simplicity)** - one table, one notion of a page one reads.
The mechanism is in [section-backdrops](../../frontend/section-backdrops.md).

1. **Every signed-in page has a backdrop.** Plain stay: sign-in and `/auth`, `/legal`, the camera, the public guest pages (`/f`, the CanaQuiz phone page `/q`), the VSS
   reporting space (sober by principle), the SSR shell, the dev previews, `/` (a redirect) and the static `.well-known` files.
2. **Tint and motifs.** A page wears the tint of the section it belongs to: a post, a live (and the live-report reader) the Feed; an event and the personal timetable the Agenda (`/events`
   redirects there); an association, an institution and a community invite Communities; a group invite Discussions; the account's purchases the Shop.
   **A page with no parent section shares ONE new neutral tint** (a warm sand) with its own five outline patterns (a bell, a person, a magnifier, a compass, a
   book): notifications, dashboard, profile, search, help, directory, documents, lists, forms, bookings, admin. Light and dark are tuned like the others and
   `backdropContrast.test.ts` covers it.
3. **Translucent cards where one READS, opaque where one fills in or administers.** Translucent: notifications, dashboard, profile, search, help, directory,
   documents, lists, events, lives, associations, institutions, purchases, and the six pages of the 2026-12-18 decision. Opaque: Discussions, Communities, Mail
   (as before), forms, bookings, admin, the live-report reader, the group and community invite pages, and **any create / edit / launch / manage / export page, the association roster and one's own profile editors** under a
   reading prefix (one rule on the path segment, no per-page exception).

Taken as the recommended and reversible option: forms and bookings take the neutral tint (their owning section is not obvious: both serve every association), and a route directory in neither list fails
`backdropSection.test.ts`, so a new page is a decision rather than a page left bare by accident.

**Fix (1.11.2-alpha.4 reading, Mi 9T).** An Agenda pin sat behind the page heading "Agenda des associations": the header-band rule only covered the desktop slots, while
the three phone slots were at 4, 11 and 17 % of the screen. The phone slots now start at 25 % (`PHONE_MIN_Y`), tested for every section like the desktop band.

**Review round 1.** The split inside "profile": the owner listed the profile among the pages one reads, but `/profile/me/<section>` (bio, birthday, associations) are editors, so they are opaque; another member's profile and one's own profile page stay translucent. `/calendar/export` is an options screen: opaque. The association and list sections were inspected: `posts`, `calendar` and `shop` are read (the calendar's event form is a modal, already opaque); `members` shows permission toggles to a manager, so it is opaque (the `members` and `export` segments join the create/edit words, one rule). The rule assumes a dynamic segment is a UUID, a number or a slug, never a bare `new` or `edit`; a match fails safe (opaque).
