# Admin module

**Routes**: `src/routes/admin/`  
**Components**: `src/lib/components/moderation/`

## Responsibilities

- Platform configuration (maintenance mode, minimum client version).
- Content moderation (post reports).
- User management (global admin only).

## Access control

**`/admin` is not one permission, it is four tiers sharing a shell.** The layout decides who gets in
and which items appear; every page repeats its own check, because a route is reachable by URL.

| Tier | How the client knows | Source |
| --- | --- | --- |
| Platform administrator | `isGlobalAdmin()` | `X-Global-Admin`, injected by nginx from `auth_request` |
| BDE super-admin | `isAssociationSuperAdmin()` | `MANAGE_ASSO` in a BDE association |
| Content moderator | `isContentModerator()` | `MODERATE` in a BDE association |

These are "in the BDE of at least one space": they decide which ADMIN PAGES open. A control on ONE
association or ONE event is scoped (WP6c step 2) and reads elsewhere: the per-association BDE
powers from `getMyBdeReach()` (`GET /api/associations/me/bde-reach`), and each pending event's
validate / reject buttons from its own server-computed `canValidate` on `/admin/agenda`
([association-permissions](../../association-permissions.md#wp6c-step-2-a-bde-governs-the-associations-its-spaces-reach-2026-10-04)).

The BDE-derived capabilities all come from **one** membership request, `ensureMyAssociations()`,
which publishes their flags as a side effect. It is awaited rather than probed in the background
wherever it decides a REDIRECT: a background probe bounces the very user it was meant to admit
whenever it loses the race.

**WHO MAY OPEN `/admin` IS ONE PREDICATE, `ensureMayOpenAdmin()` in `lib/admin/access.ts`.** It
admits only accounts with at least one actionable admin panel: platform admin, BDE super-admin,
content moderator, or event validator. A plain association admin no longer gets a read-only pending
agenda route, so the shell refuses that account as well. `access.test.ts` pins these cases.

## Routes, and who reaches them

| Route | Section | Who |
| --- | --- | --- |
| `/admin` | Home (cards) | Any BDE super-admin, content moderator, event validator, or platform admin |
| `/admin/agenda` | Pending agenda events | BDE event validator (`VALIDATE_EVENTS`) or platform admin; a BDE sees and decides the events of the associations its spaces reach (`canValidate` per row) |
| `/admin/moderation` | Reports, hidden posts, mutes | Content moderator or platform admin |
| `/admin/read-access` | Two tabs: named readers (platform admin only) and public-document reviewers ([below](#read-access-adminread-access)) | BDE super-admin (reviewers tab only) or platform admin |
| `/admin/carte` | Carte de la Vie Asso | BDE super-admin or platform admin |
| `/admin/spaces` | Every association, list and institution (searched, filtered, paged), its spaces, the BDE star, and the create form ([below](#the-catalogue-and-the-create-form-adminspaces-owner-2026-11-02)) | Platform admin |
| `/admin/platform` | A hub of sections (`/admin/platform/<section>`, [below](#platform-configuration-adminplatform)): maintenance and minimum version, payments (provider, Lydia contract), app features, data and retention, the announcement, the reporting schemes, the settings journal | Platform admin |
| `/admin/people` | People list (searched, "administrators only" filter), profile edit, the admin flag behind a confirmation, the journal of flag changes ([below](#user-management)); each row opens the person page ([decisions](../../decisions/owner-decisions-of-2026-12-06-admin-people.md)). `/admin/users` only redirects here (client `goto` with replace, query kept; `REDIRECT_ONLY_PATHS` in `adminSections.ts`) | Platform admin |
| `/admin/people/[id]` | Person page v1 (S4): the profile header, a link to the public profile, the edit form, and "Roles et acces" (the admin flag behind the same confirmation). Reads `GET /api/users/:id`, the people list asked for this one id, and the profile change history (S5: which fields changed and by whom, never the values; register C1); draws no message, block, follow, session, address or sign-in time (charter principle 1; register C31, C2). The profile page links to it, "Ouvrir dans l'admin", for a platform administrator only. Server guards asserted in `admin-person-page.guards.spec.ts` | Platform admin |
| `/admin/status` | Presence and connections (the hub row `observatory`, a placeholder until the observatory page lands) | Platform admin |
| `/admin/cercle` | Cercle top-up product | Platform admin |
| `/admin/storage` | Storage observatory ([below](#the-observatory-adminstorage-owner-2026-12-06)) | Platform admin |

**The way in is the dashboard's Administration row** (`lib/navigation/dashboardSections.ts`), shown on exactly the predicate the layout admits on, plus a
direct link to `/admin/agenda` from the calendar for users who can validate events. Nothing else
links into this tree.

**AND IT IS NOT CALLED "ADMINISTRATION" FOR EVERYONE.** For anyone who is not a platform admin,
`/admin` contains only panels the current account can act on. The pending listing and its calendar
entry are limited to BDE event validators or platform admins; ordinary association admins are not
given a read-only queue whose validation actions they cannot execute.

`adminScopeLabels(isGlobalAdmin())` returns the heading **and** the sentence under it, together,
from one predicate - a heading and its subtitle that branch separately are two places to change and
one to forget. **The description names no single queue** (2026-11-27, read on dev as a space
moderator): the dashboard row it sits on carries a badge that is the SUM of every queue the reader may
act on (`adminQueueCounts.total` - reports, agenda, corrections, duplicates), and "Moderation de
l'agenda de vos associations" over a count of reports said the wrong thing. It now reads "Ce qui attend
votre action dans vos associations." (global: "Outils globaux et files de modération."), held by
`access.test.ts`. The same pair
titles the dashboard row and its group, which is why `dashboard_admin_heading`, `dashboard_admin_generic_label`
and `dashboard_admin_generic_desc` are gone: three keys saying "Administration" where two already
said the truth.

For a BDE super-admin the non-global wording **under-promises** - they also hold the reviewer grants
and the cartography, both named by the "Communaute" group in the nav. That is deliberate:
under-promising is not the defect being fixed, and splitting a third tier is a question the user has
not been asked.

**A tier without its screen is a right nobody can exercise.** `/admin/moderation` was gated on
`isGlobalAdmin()` in three places at once - the nav item, the home card and the page's own redirect -
while the server had `MODERATE` accepted on the reports, mutes and comment endpoints. A BDE holding
the flag could reach none of it, and the whole tier was reachable only by someone who already knew
the URL. Whenever a permission is added to a server-side check, the matching screen is part of the
same change.

## Pending counts and the admin notices (owner, 2026-11-18)

The owner: *"Quelqu'un a demande une correction de profil, mais je n'ai vu aucun
indicateur/notification."* A request landed in `/admin/profile-corrections` and nothing said so.
Decided: a count on every queue, and a notice to every global admin when an item arrives, cleared for
all of them once one handles it. Principle 3 ("your attention is not for sale",
[principes](../../../principes.md)) bounds both: a badge counts only work the reader can do, a notice
names nobody and is sent once per item, and no queue that already tells its handlers is told twice.

**The queues, enumerated from the code** (every `/admin` page that lists items waiting for an
admin; the others - spaces, read access, cartography, platform, users, status, Cercle, storage,
database, legacy cotisations - configure or inspect, nothing waits there):

| Queue (`adminSections` key) | Pending means | Counted for | Scope primitive |
| --- | --- | --- | --- |
| `profile-corrections` | `profile_correction_requests.status = 'pending'` (an `applying` claim is in an admin's hands) | a global admin only | - |
| `moderation` | `content_reports.status = 'pending'` (not reviewed, not dismissed) | a global admin (all) or a content moderator (`isContentModerator`) | `reportInBdeScopeSql` - what the queue page lists for that moderator |
| `agenda` | `association_calendar_events.status = 'pending'` | a global admin ONLY for an event no active manager holds (`eventHasManagerSql`, owner 2026-12-16, [decision](../../decisions/2026-12-16/global-admin-agenda-badge-only-without-a-manager.md); the page lists all), or an event validator (`isUserBdeAdmin`) | `holdsBdeAgendaRightOverSql` - each event's own `canValidate` |
| `alumni-duplicates` | core's `alumni_duplicate_flags` row not `resolvedAt`, with NO live `alumni_merges` row that is MARKED or completed (`alumniDuplicatePendingSql`: a merge only requested - the editor write interrupted - removes nothing; a cancelled mark brings it back) | a global admin only | - |

The predicates are one fragment each (`apps/social-service/src/admin-queues/admin-queue-sql.ts`),
read by the counts, the bell gates and the announcement alike.

**The counts: `GET /api/moderation/admin-queues`** (`AdminQueuesController`) answers
`{ counts: { agenda?, moderation?, 'profile-corrections'?, 'alumni-duplicates'? } }` from the queues' own rows in ONE
statement, at every read - no counter is kept, so a count is right after a reload, on another device,
and the moment another admin handles an item. Open to every signed-in caller; a queue the caller
cannot act on is ABSENT (a member with no tier gets `{}`), never zero, so the route tells nobody the
size of a queue they cannot open. `X-Global-Admin` is nginx's header, as on every admin route.
Proved against PostgreSQL in `bde-moderation.integration.spec.ts` (a BDE moderator counts its own
spaces' reports, a validator its governed events, a member nothing).

**The notices** (`AdminQueuesService.announce*`): to every global admin (`users.admin`) but the
person who filed the item, actor = the platform, no text, one bell row each and one push each - and,
for a report only, to the moderators whose scope covers it (below).

- `admin_profile_correction`: when core-service files a request (`ProfileCorrectionService.create` ->
  `POST /internal/notifications/profile-correction-filed`). Opens `/admin/profile-corrections`.
- `admin_report`: when a report is filed, to each regulator whose bell holds no notice about its
  subject that is still owed (`reportAlreadyToldSql`, below): five reports on one post are one notice.
  Decided from what was WRITTEN - a row naming another report of the subject - never from "an older
  report waits": a subject that already waited when this shipped, or whose announcement failed, is
  announced by its next report (review of 2026-11-18). The read and the write run under the subject's
  transaction-scoped advisory lock (`LOCK_REPORT_SUBJECT_SQL`), so two reports filed at once write
  one notice. Opens `/admin/moderation`. **Who is told** (owner, 2026-12-01,
  [decisions](../../decisions/owner-decisions-of-2026-12-01.md)), read from ONE statement,
  `REPORT_REGULATORS_SQL` (`admin-queue-signal.service.ts`), which answers each regulator with its
  role, never the reporter:
  - any report but a nickname: every global admin (`admin`, *"Oui, toujours"*) AND every staff member
    the queue's `reportInBdeScopeSql` admits (`scope`: a BDE's or an institution's `MODERATE` holders,
    *"Oui, ceux du périmètre"*);
  - a reported community NICKNAME: that community's moderators who may judge it (`community`,
    `communityModeratesNicknameReportSql`: their roles grant moderation - `memberCanModerateSql`, the
    SQL twin of `memberCanModerate`, legacy role keys included - and it is not their own case,
    `notOwnNicknameCaseSql`, the rule their list and their dismissal apply), by their OWN type,
    `community_nickname_report` (floor `1.8.5`, push key `social_community_nickname_report`): its push
    opens the notifications list (`NOTIFICATIONS_TARGET`) and the row names the "Modifier les pseudos"
    button by its own label, since no route opens a community's panel. The global admins ONLY when
    there is none (*"Modérateurs, admins en recours"*), by their ordinary `admin_report`. A reporter
    who is the community's only able moderator tells nobody (they can act).

  **ONE NOTICE PER READER AND PER TYPE**: a regulator is not told again while their bell still holds
  a notice of the same type about the same subject that is still owed (`reportAlreadyToldSql`, under
  the subject's lock) - so five reports on one post are one row on each bell, while a regulator who
  holds none (named since, whose notice failed, the admins once a community has nobody left to judge)
  IS told. A notice of one type never stands for the other.

  **The gates** (review of #4347). `admin_report` is served while the notice is owed AND its reader is
  a global admin or still holds `MODERATE` in some association row - ONE scalar on the `userId` index.
  The scope is NOT re-asked: the row exists only because the announce chose its reader through the
  scope, and `/admin/moderation` applies it itself. So a moderator who loses `MODERATE` everywhere
  loses the row; one whose scope merely shrinks keeps it until the report is handled - accepted, the
  row carries no content. (Re-asking `reportInBdeScopeSql` per row was a correlated scan of posts and
  comments on every bell read, and +40 ms of planning for every reader.) `community_nickname_report`
  IS re-asked exactly: still a moderator of that community, not their own case. An ARCHIVED
  association's `MODERATE` holders are chosen and kept like any other's: neither the door
  (`MODERATES_SOMEWHERE_SQL`) nor the scope reads `archived`, so the notice does not either. The
  badge's frame (`AdminQueueSignal`) reads `REPORT_REGULATORS_SQL` minus the `community` role: a
  community moderator does not open `/admin/moderation`, so they are never pinged to recount it, and
  the count route answers them no `moderation` key. Proved against PostgreSQL in
  `bde-moderation.integration.spec.ts`. Until 2026-12-01 a BDE moderator saw a new report only as a
  badge, and a community moderator not at all.
- `admin_alumni_duplicate` (owner, 2026-11-26: "quand il y a une fusion d'alumni, je devrais recevoir
  une notif, comme toutes les autres fonctionnalités de la console admin"; what a duplicate IS: the
  lead's reading of D55, [decisions of 2026-11-27](../../decisions/owner-decisions-of-2026-11-27.md)):
  an Alumni-created account holding only the Alumni link AND for which a search by its name finds at
  least one eligible CAS account (homonyms included, `AlumniMergeService.eligibleAmong`, at most 25
  candidates read); an alumnus nobody matches is LISTED on the page (to attach by hand, or "Pas un
  doublon") but never flagged, announced, pushed or counted. EVERY global admin
  is told (nobody asked for it, so nobody is excluded), ONCE per duplicate: core-service's
  `AlumniDuplicateQueue.flag` writes the `alumni_duplicate_flags` row and tells social-service through
  ONE door, `POST /internal/notifications/alumni-duplicates-found` (1 to 200 uuids): ONE push and ONE
  bell row for the whole batch, keyed on its first duplicate and listing every one in `meta.duplicateUuids`
  (it stays while ANY of them waits; `BELL_ROW_GATE`), ONCE PER DUPLICATE through a per-duplicate ledger, `alumni_duplicate_announcements` (claimed in the SAME transaction as
  the bell rows, keyed on the flag's incarnation, only the newly claimed told, the push after the
  commit, swept once the flag is gone): a lost answer replayed, a grown set or two flushes at once ring nothing twice - a backlog found by a first reading is a
  push and a badge, never one row per duplicate in every admin's bell. A row that exists is never
  announced again, however often the page is read or a mark is cancelled (charter principle 3, "your
  attention is not for sale"); the notice is DURABLE: `announcedAt` is written only after social
  accepted it, so a refused or failed call (a 400, a 5xx) leaves it null and the next EVENT tells
  it, batch by batch (one failing batch never drops the others): the next MiConnect account-created
  push or the next sign-in (each flushes one batch at most). A page reading never tells (owner,
  2026-12-10). The push is content-free as the
  other two (`social_admin_alumni_duplicate`, "Doublon Alumni à rattacher", no name) and opens
  `/admin/alumni-duplicates`; floor `1.8.3` (`ALUMNI_DUPLICATE_NOTICE_MIN_CLIENT_VERSION`). Its text
  ("looks like an existing one") is true of EVERY flagged item, since a flag needs a candidate.
  A duplicate lives at MiConnect and is TOLD WHEN MICONNECT CREATES IT (owner, 2026-12-09): the enrolment
  flow's login stage records an Event `custom_alumni_account_created` and a webhook calls
  `POST /api/hooks/miconnect/alumni-account-created` (`85-alumni-merge-push.yaml`, the merge push's secret), which runs
  `AlumniMergeService.flagNewAccount(uuid, 'push')` - so a person who signs in through Alumni on a
  sibling site, and never in Canari, still reaches the admins at once. The Canari sign-in that creates
  its account runs the SAME method (production only, fire-and-forget), and the admin page's reading
  is only the witness of a lost push: a duplicate it alone flags is logged at warning
  (`found by the page reading, not flagged at creation`) and is flagged WITHOUT a notice - a page read
  NEVER sends the push (owner, 2026-12-09); the notice stays owed (`announcedAt` null) until an event
  (a replayed push, a sign-in) flushes it. The hook answers `503` when the flag failed (a transient
  database, MiConnect or social failure), never `200`, so the sender retries. [decision](../../decisions/2026-12-09/an-alumni-duplicate-is-told-when-miconnect-creates-it.md). The page is read
  (`AlumniDuplicateQueue.reconcile`, which also converges the table on what the page lists: a flag no
  longer listed is resolved, but only if it is older than the reading's start - read from the
  DATABASE's clock, not the application's; one that matches again waits again with NO new notice). A
  push that never lands leaves the duplicate to the next reading, which flags it and says so, without telling the admins.
  **"Pas un doublon"** (`POST /users/admin/alumni-duplicates/:uuid/dismiss`) is the admin's TERMINAL
  answer: `dismissedAt` is durable and never cleared, so no later reading or sign-in flags the account
  again, and it leaves every admin's list and count; it is refused for an account a non-cancelled merge names or that is not duplicate-shaped, and survives the erasure of either account. **It clears for every admin when one marks it for
  a merge** (the marked `alumni_merges` row is the state; no write to the flag), and the badges are
  told by `POST /internal/notifications/alumni-duplicates-changed` (mark, cancel, dismiss,
  resolution) with NO push. **What the badge counts** (`alumniQueueCountSql`, [decision](../../decisions/2026-12-09/alumni-admin-page-shows-only-duplicates.md))
  is the waiting flags (exactly what the page lists as duplicates) PLUS EVERY OPEN MERGE, requested or
  marked, with no age threshold: a marked merge waits for the duplicate's next Alumni sign-in and used
  to leave the count at the mark, unseen for 1-2 weeks. A flag and its open merge are one item; the
  flag's single push stays as it was, and a merge closing (completion or cancel) recounts the badges,
  no push. The flag is DELETED at completion - on the main path by the erasure of the duplicate's Canari
  account (`erasure-policy.ts`, requested just before), and by `DROP_DUPLICATE_FLAG_SQL` in the closing
  transaction of `AlumniMergeService.complete` for the rest (a duplicate with no Canari account, an
  erasure still queued, a duplicate deleted at MiConnect that was never merged): the one place every
  completion path - reconciler, push, a "Rattacher" resumed over a vanished duplicate - closes a row.
  An Alumni account that matches nobody is no duplicate (owner, 2026-12-09): the page does not list it
  (the section "Comptes Alumni sans correspondance" is gone), it is never flagged, and the page lists
  exactly what the queue holds. Proved in `alumni-duplicate-queue.service.spec.ts` (once,
  never again, durable retry, batches, dismissal), `alumni-merge-queue.spec.ts` (the sign-in, the
  candidate rule, the page's list), `alumni-merge.service.spec.ts` (every completion path drops the
  flag), `alumni-duplicates-page.spec.ts` (the database clock, the dismissal),
  `admin-queues.service.spec.ts` and `internal-alumni-duplicates.controller.spec.ts` (one row and one
  push per batch), `bell-target-rows.integration.spec.ts` and `bde-moderation.integration.spec.ts`
  (the predicate against PostgreSQL: marked, requested, cancelled, completed, resolved), and
  `alumni-duplicate-queue.wiring.spec.ts` (the dependencies are required).
- **The agenda is not announced here**: its validators are already told by `event_proposed` (and the
  global admins when no BDE governs the event), so a second notice would say the same thing twice.

**They clear for every admin at once, from state**: the bell gate (`BELL_ROW_GATE`,
[posts](posts.md#the-bell-re-checks-what-a-row-points-at-audit-of-2026-11-14)) serves a row only
while its reader is a global admin (for a report, also a moderator anywhere; for a nickname's
community notice, its community's moderator) AND the item still waits; nothing deletes it, the 90-day sweep
does. A notice that reached somebody who is not (or no longer) an admin is served to nobody. A
report notice is owed while a report of its subject waits that is the announced one, older, or newer
but filed before the subject's NEXT notice (`reportNoticeOwedSql`): each notice answers for its own
stretch of reports, so a subject reported again after everything was handled gets a new notice and
the old one never comes back. Rows written and only the push failed is logged as exactly that
(`NotificationPushFailedError`, caught by type) - never as "not announced".
**Not recalled**: a push already on a lock screen stays there; tapped, it opens the queue, which no
longer lists the item.

**The badges are told, never polled** (lead, 2026-11-18; `AdminQueueSignal`,
`apps/social-service/src/admin-queues/admin-queue-signal.service.ts`): when an item enters or leaves
a queue, the accounts that may act on it get ONE frame, `admin.queues.changed`, with an EMPTY `data`,
over the socket the app already holds (`RedisService.publishChannelEvent` -> `chat:channel_events` ->
the chat gateway's fan-out by user id). The client refetches the counts on it, and the count endpoint
filters as always, so the frame names no queue, item or person. The recipients are read with the
queue's own scope primitive: every global admin, plus - for a report - each staff member
(`association_members.permissions <> 0`) for whom `reportInBdeScopeSql` holds, and - for an agenda
item - each one for whom `holdsBdeAgendaRightOverSql` holds over the event's association; the
corrections ping the global admins alone. A reported COMMENT is resolved to its post once per signal
and each candidate tested against that one row: the queue's own comment branch is a set computed per
moderator - a hash probe when the moderator is a parameter, a scan of every post per candidate when
it is a column, as here. The integration spec checks, report by report, that the recipients are
EXACTLY the global admins plus the staff `BDE_MODERATES_REPORT_SQL` admits. Like every social-service
statement it runs with JIT off (`PG_SESSION_OPTIONS`): with JIT on it compiles for ~2 s whatever it
reads (measured 2026-11-18). Sent AFTER the write committed, never awaited by the HTTP answer of the
person who acted (they refetch by themselves), never throws, a failure said at ERROR. The paths that
send it:

| Queue | Enters | Leaves |
| --- | --- | --- |
| `moderation` | a report filed (`ModerationController.createReport`, through `announceReport`) | a review or dismissal (`PATCH /moderation/reports/:id`); a live cut closing the live's reports (`LivesService`, `RETURNING id`) |
| `profile-corrections` | core files a request (`/internal/notifications/profile-correction-filed`) | core answers it (`/internal/notifications/profile-correction`, applied or refused) |
| `agenda` | an event starts waiting - a proposal or a reopening (`notifyEventValidatorsOfProposal`, the one choke point) | validated, rejected, or deleted while pending (`AssociationsService`) |

Not sent, and caught by the next refetch (app return, socket reopen, hub or dashboard open): an
`applying` claim and its release (core does not tell social; net zero), an account erasure deleting
reports about the erased account or a requester's pending correction, a report whose CONTENT is
deleted (it leaves every scoped moderator's count, and its scope can no longer be read to name them),
and a change of who governs what (an audience edit, a permission bit granted or revoked).

**Every build above the floor routes it** (the `admin-queues-1` capability gate, which kept a build older than 1.7.1 from a frame it could not route, was removed once the floor read `1.8.3`, 2026-11-29): the frame goes to every session of the account, like any `chat:channel_events` frame.

**Content-free**: the push carries the key only (`social_admin_profile_correction`,
`social_admin_report`, `social_admin_alumni_duplicate`), composed on the device from fixed sentences; the `full` mode's legacy title
and body name nobody either, and the `wake` mode (`push_mode`) applies as to every push. No switch
silences them (category `null`, never counted by the daily cap). Floor `1.7.1`
(`ADMIN_QUEUE_NOTICE_MIN_CLIENT_VERSION`): no older build is served or pushed either type.

**The badges** (`frontend/src/lib/admin/adminQueueCounts.svelte.ts`, ONE store): the server's counts,
never a count the client makes. Each queue's row on the hub carries its own count (`adminHubGroups`'s
`pending`); the dashboard's Administration row (`DashboardFacts.adminPending`) carries the SUM of
the queues the reader can act on, and the dashboard place of the bottom bar, the iOS tab bar and the
sidebar (`placeBadge`) carries only what is NEW in it (`adminQueueCounts.news`, [below](#a-seen-item-the-dot-means-new-not-pending-owner-2026-12-01)). The hub's old agenda count is gone: it counted every pending event of the
reader's associations, including those they cannot validate. Asked:

- **on the server's word, never on a timer** (lead, 2026-11-18): for the session's account, from the
  root layout, while it holds one of the four tiers `/admin` admits on - read from the REACTIVE tier
  stores, so a tier published late (a membership probe retried after a failure) starts following and
  a member is asked nothing. The layout warms the membership probe once per account
  (`ensureMyAssociations`, memoized and shared by every page that needs it) so a BDE moderator's
  tiers are published without visiting a page. Asked at once, then through ONE entry,
  `adminQueuesChanged`, on every `admin.queues.changed` frame (above; routed by
  `isChannelEventFrame`'s `admin.` family to `handleChannelEvent`) and on every socket (re)open (`syncConnectionAfterWsOpen`: a frame
  sent while the socket was down is never replayed - the gateway restarting, an idle socket killed).
  On the web only the leader tab holds the socket (`tabLeader.ts`), so that entry passes the word
  on over a `BroadcastChannel` (`canari-admin-queues`, content-free) and every other tab that
  follows asks for its own counts. A frame heard while the app is HIDDEN asks nothing at once and is owed to the return
  to the foreground (`askedWhileHidden`, durable state): the `visibilitychange` edge asks ONLY then, never on a
  bare focus (owner web log `1.8.3`: 141 asks in two days, one per focus, none answering differently; the
  socket, the link edge below and the frames already tell a tab everything). The link coming back asks too
  (`connectivity.onReconnect`). Nothing is asked for a reader who follows no badge. A reload or
  another device is right from the server's answer, since nothing is kept;
- afresh when the hub or the dashboard opens;
- right after an item leaves a queue through this client: `reviewReport`, `deleteReportedComment`,
  `validateAssociationCalendarEvent`, `rejectAssociationCalendarEvent`, `refuseCorrection`, and
  `saveProfile` answering a request.

A call made while one is on the wire sends ONE more after it (the first may have left before the
caller's change committed), never a second in parallel. An answer for an account that has ended
(sign-out, switch) is dropped. No answer or a refusal keeps the counts drawn (a wrong zero would hide
waiting items); a sign-out empties them. The bottom bar's dot is spoken per place (the dashboard's as
"N en attente"). Pinned by `adminQueueCounts.svelte.test.ts`, `adminSections.test.ts`,
`dashboardSections.test.ts`, `placeBadge.svelte.test.ts`, `channelEventTypes.test.ts` and
`channelEventHandler.adminQueues.test.ts`.

### A seen item: the dot means NEW, not pending (owner, 2026-12-01)

The owner, on the agenda queue and the reported posts: *"pas besoin de laisser le petit rond rouge
dans la barre du tableau de bord une fois que c'est vu, rien n'est neuf"*. The dot of the dashboard
place (`placeBadge`, the sidebar) therefore carries `adminQueueCounts.news`, not `total`: for the
agenda and the reports, only the pending items the reader has **never had listed**; the corrections
and the Alumni duplicates still count everything that waits (nothing there is read as a list of items
one can "see" and leave waiting, and the owner named only these two). The queue itself is untouched:
the count on each row of the hub and the dashboard's Administration row stay the whole queue.

- **Seen = the page that lists the items was opened** (`/admin/agenda`, the reports tab of
  `/admin/moderation`), not the hub. The hub row shows a number, never the items, so showing it
  proves nothing was looked at; the page draws each pending item, which is what "vu" means. The
  pages call `markQueueSeen(queue, ids)` with the ids they DREW - never "everything pending now", so
  an item filed between the page's read and the call stays new.
- **Durable, per account, on the server** (migration `192_admin_queue_seen.sql`, table
  `admin_queue_seen(userId, queue, itemId)`, and `193_admin_queue_seen_triggers.sql` for the
  triggers, kept apart so a local stack that replays only schema-only migrations still gets the table): no clock, and the same answer after a reload and on
  every device of the account. `GET /api/moderation/admin-queues` answers `unseen` next to `counts`
  from ONE scan per queue (`AdminQueuesService.queueStatus`: `count(*)` and `count(*) FILTER (WHERE NOT
  seen)` over the same pending-in-scope rows); `POST /api/moderation/admin-queues/:queue/seen`
  `{ ids }` records the ids that are pending AND in the caller's scope (a forged or out-of-scope id
  records nothing; the item rows are read `FOR SHARE`, so a handling running at the same moment makes
  the marking wait and re-check `pending` - `FOR KEY SHARE` would not conflict with a status UPDATE; 403 for a queue the caller cannot act on) and answers `{ marked, counts, unseen }`
  - the status AFTER the write, drawn directly by the client with no second request. Only when
  something was NEWLY marked does it send the caller's own sessions the `admin.queues.changed` frame
  (`AdminQueueSignal.changedFor`: nobody else is told), so a second phone drops its dot without being
  opened, and a page re-marking what it already marked changes and tells nothing.
- **A marker never outlives its item's wait, whichever code moved the item**: database triggers of
  migration 193 delete it in the SAME transaction as any status change of the report or the event
  (validation, rejection, review, dismissal - and a REOPENING, the date move of
  `AssociationsService` or the co-organiser acceptance of `CoorganisationService`) and as its deletion.
  There is no code to forget: a new path can only leave the dot lit, never dark. A report enters the
  queue once; an event that waits AGAIN has lost every marker, so it is news again.
- **What the page draws is what gets marked**: `listAllReports` now lists the PENDING reports first,
  then the newest (it took the 50 newest of any status, so a pending report could be crowded off the
  page and never marked). Past 50 pending reports the rest are not drawn and so stay unseen, which
  keeps the dot lit - the honest answer for work nobody has looked at. The page runs the marking
  UNTRACKED, once per drawn set (an effect that followed the store's unseen counts re-sent at every
  answer, forever, for a report filed while the page was open: pinned by `page.seenMarker.svelte.test.ts`
  with the real store). The agenda page and the store send nothing when the server sent no `unseen` for
  the queue (an association admin who is no validator opens the page: no 403 at every load), nor when
  it counts none unseen; before the first answer the store awaits the counts.
- **Answers are drawn in the order the server was asked** (`sentSeq` / `drawnSeq`): a marking's answer
  that lands after a newer load carries the state from before the marking and is dropped, so it cannot
  roll `unseen` back (the frame the marking sent, or the next ask, draws the truth).
- **A wrong "seen" would hide news, so every failure keeps the dot lit**: a refusal, a lost answer or
  an ended session sends nothing more and the next listing tries again. An answer with a count and no
  `unseen` (a server older than the markers) counts the whole queue, as before, and is accused at
  error level once per account ([legacy-compatibility](../../legacy-compatibility.md), removal
  2026-12-15 at the latest).
- Pinned by `adminQueueCounts.svelte.test.ts`, `placeBadge.svelte.test.ts`,
  `page.muteGating.svelte.test.ts` and `page.seenMarker.svelte.test.ts` (the pending reports drawn are
  marked, once), `admin-queues.service.spec.ts` and, against PostgreSQL,
  `bde-moderation.integration.spec.ts` (new, seen, per account, a real out-of-scope report, the
  triggers on handling, reopening and deletion). Erased with the account (`account-erasure.ts`); register
  [C36](../../compliance/register-of-processing.md).

## Read access (`/admin/read-access`)

Two unrelated access lists, one tab each (`SegmentedControl`, `?tab=readers|reviewers`). A BDE
super-admin sees the reviewers alone, with no tab bar: the named readers are a platform admin's (D24,
[profiles-and-access](../../profiles-and-access.md#nominative-read-grants-as-built-wp-c-2026-10-08)).

**ONE TEMPLATE FOR BOTH (user, 2026-10-16: "uniformiser, rendre plus clair").** `components/admin/access/AccessSection.svelte`
draws each tab in the same order: a one-line summary with the full explanation behind "En savoir
plus", a person search with ONE primary `Button` (never drawn disabled - with nothing picked it focuses
the field), the list as cards or the shared `EmptyState`, and the journal folded under the list as a
`<details>` whose summary carries the count (`Journal (n)`). `ReadAccessPanel` and
`DocumentReviewersPanel` own the data; `lib/admin/readAccess.ts` holds the pure part (cell keys, the
grouping of a person's cells, the reviewers' journal).

The decisions, taken by the user on 2026-10-16:

- **Named readers are cards, not a grid.** The person x (2 campuses x 6 scopes) table could not fit a
  phone. A card lists what the person reads as chips grouped by campus (`ReadGrantCard`), and
  "Modifier" opens a sheet (`ReadGrantSheet`, the shared `Modal`: bottom sheet on a phone, focus
  trap, Escape, Back) with one checkbox group per campus. "Ajouter" opens the same sheet for the
  picked person; they get a card once they hold a cell.
- **Every change saves at once and offers "Annuler" in a toast** (`showUndoToast`, 6 s; the toast
  store gained an optional action button). There is no undo endpoint: undo is the INVERSE call.
  For a reader cell that is `PUT /read-grants` with the opposite state, journalled by the server like
  any change. For a reviewer it is `POST`/`DELETE /document-reviewers`, so **a removal undone is a
  new grant, dated now and authored by whoever undid it**. The undo itself offers no undo.
- **Removing a reviewer asks first** (`showConfirm`, danger) and the button carries its word
  ("Révoquer"), not a bare trash icon.
- **The reviewers' fold is labelled for what it is, "Accès en cours (n)"**: the server keeps no
  history for that capability, only the grants in force (who authorized whom, when), so a removal
  leaves no trace and a line says so. The readers' "Journal (n)" is the server's append-only
  `read_grant_journal`, of which `GET /read-grants` returns the latest `JOURNAL_PAGE` (200) lines:
  a full page reads "200+" (`journalCountLabel`; a test reads the server constant).

**What the review of #1957 fixed (2026-10-16).**

- **RE-READS ANSWER IN ANY ORDER.** Tick A then B: A's re-read, sent before B was written, could
  land after B's and draw B unticked while the server held it - and the next click REVOKED it.
  `loadGrants` numbers each re-read when SENT and drops an answer older than the one on screen; a
  write's optimistic overlay goes once its own re-read returns, by which point the screen shows that
  answer or a newer one.
- **Inside the sheet's focus trap a keyboard cannot reach the toast**, so the last change and its
  "Annuler" are also a row in the sheet; a failed save is said in the sheet, not on the dimmed page.
  That row goes only into the sheet of the person changed: a write landing after its sheet closed
  (another person's may be open) keeps its toast and draws nothing in the sheet on screen.
- **A box being saved is `aria-disabled` + `aria-busy`, dimmed with a spinner - never `disabled`**,
  which drops focus to the page body behind the sheet; a click on it is put back. An undo that meets
  a write still in flight for that cell or person says so in a toast instead of doing nothing; the
  reviewers' writes are tracked per person, so an undo for one never waits on an add for another.
- **A failed add keeps the person in the search field** (`onAdd` answers whether it succeeded).

**"Voit les commentaires", one switch per person (owner, 2026-11-04: "un truc clair et propre, le
plus user-friendly possible").** At the foot of the same sheet, under the campuses: the shared
`Toggle`, labelled "Voit les commentaires", with ONE line under it saying what the reader will and
will not see in its current state (OFF: reads the posts, watches the lives and reacts, without the
comments, the chat of lives or who reacted or voted; ON: reads and writes the comments and the chat
of lives, sees who reacted or voted - the lives' chat joined the same switch on 2026-11-04). OFF is the default,
for every named reader already there too. It saves at once and offers "Annuler" like a box
(`PUT /read-grants/comments`, the inverse write as undo, journalled `cmt_show`/`cmt_hide` and drawn
in the journal in words); while it saves it is `busy` (the `Toggle`'s new prop: `aria-busy` +
`aria-disabled`, a click does nothing - never `disabled`, for the focus-trap reason above). The card
says the state in one muted line under the chips. Unticking a reader's LAST box also turns their
switch back OFF on the server (journalled `cmt_hide`), so a reader granted again starts OFF. What it changes for the reader, and why:
[profiles-and-access](../../profiles-and-access.md#nominative-read-grants-as-built-wp-c-2026-10-08).

Tests: `readAccess.test.ts` (grouping, "200+", the server's page size), `ReadGrantCard.svelte.test.ts`
(chips), `ReadAccessPanel.svelte.test.ts` (save at once, undo = inverse write, the re-read race -
checked to FAIL with the sequence guard removed - busy box, undo in the sheet, failed save inside
the sheet, the folded journal and its cap), `DocumentReviewersPanel.svelte.test.ts` (confirmation,
undo re-grants, the in-force label, a failed add keeps the person picked and the field clears only
on success - checked to FAIL when the field clears unconditionally; the readers' "Ajouter" opens
the sheet, then clears; `src/test/pickUser.ts` picks through the real search), `routes/admin/read-access/page.tabs.svelte.test.ts` (two tabs
for a global admin, the reviewers alone and no read-grants request for a BDE super-admin, the hub
for anyone else). The comments switch: `ReadGrantCard.svelte.test.ts` (the state line),
`ReadAccessPanel.svelte.test.ts` (OFF by default with its line, saves at once, undo = inverse
write, a click while busy is put back and sends nothing, a switch line of the journal in words).

## The catalogue and the create form (`/admin/spaces`, owner 2026-11-02)

**The platform admin reaches EVERY entity here, member or not.** The page reads
`GET /api/associations/admin/catalogue?type=&q=&after=&limit=` (`AdminAssociationsController`, guarded
`NginxAuthGuard` + `GlobalAdminGuard` + a per-user throttle), never the reader's directory. A BDE is
refused here: its `MANAGE_ASSO` creates through `POST /associations`, in its own campus
([association-permissions](../../association-permissions.md#creating-an-entity-two-routes-two-tiers)).

- **The grid offers the `everyone` box to institutions only** (taken by the lead under the owner's
  absence rule, 2026-11-15, reversible): the server refuses that rule on an association or a list for
  a platform admin too (decision 6), so the box was a control that could only fail. `offersEveryone`
  (`audienceRules.ts`) decides; the cell stays in the row, empty, so the columns keep their place.
  **And once a pair of one campus is reached, the other campus's boxes are not offered** to an
  association or a list (`offersCampus`, same file; decision 3: one campus, refused by the server on
  two): they are disabled, with the refusal's own sentence as their title. A box already ticked
  stays its own to untick, so an entity found on two campuses can be brought back to one.
- **Every row has two links**: the public page and the management hub, both under the base of its kind
  (`entityBase`: `/lists` for a list, `/associations` otherwise). The management page admits a non-member
  platform admin (`canEdit = isGlobalAdmin() || ...`, then `editRights`, which reads `isGlobalAdmin`
  first). The zero-member audit of 2026-11-02 read every tab and found no tab that needs a membership.
  Every row also shows its member count, so an empty entity reads "0 membre".
- **Search, type filter, keyset pages.** One request per visible kind, ordered `(name, id)` and paged on
  that pair (`(a.name, a.id) > cursor`). A page costs the same at any depth, and a row created meanwhile
  never shifts the next page. The search runs on the server, over the name or slug, ignoring case
  AND accents ("ecole" finds the name with its acute accent). The fold is `foldSql` in
  `search-fold.ts`, a `translate` table. It is not `unaccent`: no social-service migration installs that
  extension, only core-service creates it at boot. Search answers are numbered when sent, so an
  answer older than the one on screen is dropped. "Afficher plus" asks with the cursor the last page
  gave AND the query that cursor was read for. A cursor is a position in one result set, so a click
  during the search pause never mixes the old cursor with the new query. A cursor the server did not
  write is the typed `ADMIN_ASSOCIATION_BAD_CURSOR`, never a 500: a malformed shape, an id that is not
  a UUID, and a NUL are all refused this way. Each row carries its audience rules, which
  replaced the whole-table `GET /api/associations/spaces/audiences` read (kept for old builds until
  floor `1.6.6` retired it, [legacy-compatibility](../../legacy-compatibility.md#entries-166-retires-or-unblocks-the-owners-raise-of-2026-11-08)).
  Measured 2026-11-02, read-only: production holds 97 entities (49 associations, 44 lists, 4
  institutions; 49 of them already have no member), dev holds 10. The paging is there so that the
  count does not matter.
- **The governor star and the reach box are two axes** (reform 2.5, WP-D1). The star designates a
  space's governor - an association, or an institution (D3), never a list - and since WP-D1 writes no
  audience rule; the reach box beside it is a box like any other, a governor's included. A refused
  designation is worded by its typed code (`dependencyRefusalMessage`).
- **The Dependencies panel** (`AdminDependenciesPanel.svelte`, `GET`/`PUT
  /api/associations/spaces/dependencies[/:id]`, reform 2.7): each BDE with the entities that depend on
  it, then the entities attached to a non-BDE (orphaned), those with no BDE, and the institutions,
  apart; each mismatch of 2.5 beside its entity. **Layout (2026-11-07):** one line per entity (name,
  type chip, quiet "shown under X" hint, `archived` tag when the name is greyed, action); a mismatch
  is a small labelled warning icon (`aria-label` and `title` carry the sentence), and a BDE whose
  children have `reaches_outside_parent` heads its list with one summary and a toggle narrowing the
  family to them (a view filter only, no server call); children are split into Associations and
  Lists. WP-D2 (#3115) changes governance to read the parent, not this mismatch's meaning: the
  sentence stays a statement about the audience, no longer one about who governs. A platform admin changes a parent, and a list's
  display label (G3), here; the server journals it and refuses what the two-level rule forbids. The
  panel reads the axis again after every governor designation (`revision`). The arrangement is
  `groupDependencies` (`$lib/associations/dependencies.ts`), which puts every entity in exactly one
  group.
- **The create form** (`AdminEntityCreateForm.svelte`, `POST /api/associations/admin`) asks for exactly
  four things:
  - a name;
  - a kind;
  - its spaces (`CellPicker`, written as `toRules(cells)`);
  - an OPTIONAL first admin, picked from the accounts and given `adminPresetFor(kind)`. It carries
    NO role: the row takes the column's default, like any member added without a title. A label
    typed by this code would be a locale string stored as data. This is
    the kind's admin preset, an institution's included: since 2026-12-02 an institution's members
    are managed by its own `MANAGE_MEMBERS` holders, so its first admin is its first member manager
    ([association-permissions](../../association-permissions.md#an-institution-manages-its-own-members-owner-2026-12-02)).
    The write is judged in `insertMembership`, the one member writer. `MANAGE_MEMBERS` also gates the profile, the logo
    and the tags (`PATCH :id`), so the platform admin keeps those as well.

  **The default is no member at all, and the creating admin never becomes one.** Logo, description and
  cotisations stay on the management page. The server writes the row, its rules and the first admin in
  ONE transaction, through `AssociationsService.create` with a placement: no second creation path
  exists. A first admin that names no account is the typed `ADMIN_ASSOCIATION_FIRST_ADMIN_UNKNOWN` and
  leaves no row behind. An `everyone` rule on an association or a list is refused with
  `AUDIENCE_EVERYONE_INSTITUTION_ONLY`, as on every audience write. The explicit spaces replace the
  creator-campus default, so a platform admin with no campus on their profile can still create.
- **The slug preview is the server's answer** (`GET /api/associations/admin/slug-preview?name=`,
  `previewDerivedSlug`). It walks the same `slugCandidates`, skipping a taken slug or a cotisation-stem
  collision, so `-2` and `-3` appear as the create would take them. It reads every stem ONCE
  (`stemCollidesElsewhere`, where a slug is its own base stem) and ASKS the same predicate the create's
  `assertCotisationStemFree` applies. It never catches that refusal, which would WARN on every
  keystroke for a collision nobody committed. A test asserts that a preview logs no warning, and a
  control that catches the refusal again fails it. It is asked once the name has
  rested for 300 ms and is numbered like the search. The create stays the authority: a concurrent
  create may move the slug on by one suffix, and the link follows what the create answered.

Tests:
- `admin-create.integration.spec.ts` (PostgreSQL): no member; a first admin; an unknown admin rolls the
  row back; `-2`, with the preview naming it first; the stem walk; explicit spaces; the `everyone`
  refusal; a BDE `MANAGE_ASSO` holder refused; keyset paging over tied names, search and counts; a forged
  cursor. A control removing the platform-admin check and loosening the keyset to `>=` fails two cases.
- `admin-associations.controller.spec.ts`: the guards, and the one creation call.
- `AdminEntityCreateForm.svelte.test.ts`: the preview and the stale answer it drops, which a control
  without the guard fails; the default with no member; the spaces and the first admin's preset; a typed
  refusal; a blank name. `editSections.test.ts`: `adminPresetFor` (`MANAGE_MEMBERS` on an
  institution too) and `entityBase`. The integration file seats an institution's first admin with the
  full preset and has it add a colleague, and refuses it a flag it lacks.
- `page.catalogue.svelte.test.ts`: both links per row and the member count; "show more"; the server
  search; the type filter; opening the form.
  - A search answer older than the one on screen is dropped.
  - "Show more" during the search pause asks with its cursor's own query.
  - A control without each guard fails its test.

## Cercle top-ups (`/admin/cercle`)

The Cercle recharge is configured here, not in an association's boutique. The page is a
beneficiary-association selector (Le Cercle preselected by slug) over **one** `balance_topup`
product: amount bounds, webhook URL, webhook secret. It is not a product catalogue - a recharge
exists once per beneficiary, so the shape is imposed rather than offered: the buyer picks the
amount (`allowCustomAmount`, no fixed price) and the server forces `allowRepeatPurchase` with both
purchase caps cleared, a top-up being repeatable by nature and impossible to exhaust. Failed
webhook deliveries are listed below, each retryable **or deletable** - deletion is for a top-up
already settled by hand on the Cercle side, where a retry would credit it twice. Creating or
updating a `balance_topup` product requires a **global admin** - enforced server-side in
`products.service.ts` (D7), not merely by this route's `isGlobalAdmin()` guard. See
[Cotisations](../../cotisations.md) for the product model.

**This page has no test button, and that is deliberate.** It used to carry one that credited 5 EUR
to the pressing admin's own Cercle account through the production path on a synthetic
`pi_canari_test_` intent. It was removed on 2026-08-28: it moved a real balance on another system
and left a real accounting row, so it was a credit wearing a test's name. The link is exercised by a
real purchase, and read back from the delivery list below.

## Platform configuration (`/admin/platform`)

**A hub of sections, not one form** (owner, 2026-12-23, [design](../admin-platform-redesign.md), [decision](../../decisions/2026-12-23/admin-platform-redesign.md)).
`lib/admin/platformSections.ts` is the ONE table feeding the hub rows, the route guard (`[...section]`: an unknown
name goes back to the hub) and the breadcrumb (`adminTrail` asks it through `subtrail`). One `GET/PATCH /api/users/admin/platform`
serves every section; **a section sends only the fields it owns (`PLATFORM_OWNED_FIELDS`) and only those that differ from the
server's last answer** (the snapshot is the config the draft was seeded from; a reload never overwrites typed edits), so a form left open cannot reopen what another admin closed. The load and the save are `platformConfig.svelte.ts`.

| Section (route) | Holds | Server routes |
|---|---|---|
| `maintenance` | `maintenanceEnabled`, `maintenanceMessage`, `minClientVersion` | `PATCH` |
| `payments` (a small hub), then `payments/provider` and `payments/contract` | `paymentProvider` and the release of withheld products; the Lydia contract terms ([lydia-contract-flux](../../lydia-contract-flux.md)) | `PATCH`, `POST .../release-withheld-products`, `GET/PUT .../lydia-contract` |
| `features` | calls, group calls, group-call relay, lives, live replays, mail, checkpoint skip, answer-without-lock | `PATCH` |
| `data` | push mode, the largest upload, the four retention durations and their applied notice | `PATCH`, `GET .../retention-applied` |
| `announcement` | the live announcement | `GET/PUT/DELETE .../announcement` |
| `schemes` | the reporting schemes (VSS) | the VSS admin routes |
| `journal` | the settings journal (each section shows its last three lines) | `GET .../journal` |

**Eight changes ask one sentence of consequence first** (`platformConfirmations.ts`): maintenance on, raising (or setting an unreadable) minimum version, payments off, calls, group calls, lives, live replays or mail off, a shorter retention. The rest saves at once.

> **`minClientVersion` is now the only thing that interrupts a user.** Since the store release there
> is no optional update prompt at all - a client merely behind the deployed version is told nothing,
> because the store updates people by itself and a modal on every launch was pure friction. The
> version is available passively in the "A propos" block of `/settings`. Raising this field is
> therefore the whole escalation ladder in one step: it blocks the app outright
> (`PlatformGateOverlay`, `shouldBlockSessionUnlock`) and offers the store as the only way forward.
>
> **Raise it only once the store rollout has actually reached devices.** The gate is enforced the
> instant it is saved, while a Google Play review plus rollout takes days and an App Store review
> longer - set it to a version nobody can install yet and every mobile user is locked out with a
> button that leads to a store still serving the old build. The safe sequence is: ship, wait for the
> new version to be live on both stores, then raise the minimum.

### Settings history

Every change to a setting above leaves a durable row (migration 045, `platform_config_changes`: actor,
field, old value, new value, time), one per field whose value really changed, written in the SAME
transaction as the `platform_config` UPDATE (`PlatformService.updateConfig`); the "from" is read
under a row lock inside it, and a PATCH that changes nothing writes nothing. The WARN lines stay, but
they are lost at a deploy and this is not: it is how a flip such as `push_mode` `wake` -> `full` is
dated and attributed afterwards. `GET /api/users/admin/platform/journal` (global admin) serves it
newest first in keyset pages on `(at, id)` (`{ rows, next }`, the cursor of the admin-flag journal),
and `/admin/platform` lists it at the bottom ("Historique des réglages": who, field, from, to, when;
names resolved like the administrator-rights journal, an erased account reads "un compte supprimé").
**One write is exempt: the Lydia contract terms** (`PUT .../lydia-contract`, `LydiaContractService`) are
saved without a journal row. They are fee and band structures, already logged at WARN with the actor,
and stringifying them into from/to rows would be noise, not evidence.
An account erasure blanks `actorId` to `[deleted]` and keeps the row
([register C39](../../compliance/register-of-processing.md)).

The destination of that block is resolved at runtime, not from configuration - see
[mobile](../mobile.md#where-an-update-comes-from) for why a sideloaded Android install must never be
sent to Google Play.

## Moderation

Three tabs (plus the withdrawn broadcasters, the journal and, for the platform admin, the pinned posts - below), open to a content moderator (BDE `MODERATE`) or a platform admin - the same tier every
endpoint behind them accepts:

| Tab | Reads | Acts |
| --- | --- | --- |
| Reports | `GET /api/moderation/reports` | review/dismiss, hide the post, delete it, delete a reported comment, mute the author |
| Hidden posts | `GET /api/posts/hidden` | unhide, delete, mute; the row names the publishing association first (`associationId`, `associationName`, `associationLogoUrl`, all from the `associations` table via a LEFT JOIN, never rebuilt from a slug) and the author second |
| Muted users | `GET /api/moderation/muted` | unmute |

**Pinned tab (owner, 2026-12-23), platform admin only.** `ModerationPinsList`: a space picker (`listSpaces`, which only
the platform admin may call, so the tab is drawn for that tier and a `?tab=pins` of anyone else lands on Reports),
then `GET /api/posts/space-pins/:spaceId` (`listSpacePins`) as rows - "Affiche en tete" for the 3 shown, "En attente"
for the rest - with the post's text from one `getPostsByIds` (a post the reader may not see reads "Post indisponible")
and a "Desepingler" button on each, the same `unpinPost` as the post card's menu; the list is read again after an unpin
(the server promotes a pending pin). A BDE `MODERATE` holder of a space may pin there but has no way to list spaces yet:
[backlog entry](../../backlog.d/space-pins-bde-moderator-spaces.md).

**There is ONE report store.** `content_reports`, written by `POST /api/moderation/reports` and read
by this queue. A second one existed until 2026-08-27 - a `reports` JSONB column on `posts`, written
by `POST /api/posts/:postId/report` and read by `GET /api/posts/reported` - and **neither end had a
caller**, so no report ever went there: 112 posts on production, 0 with a row in it. Both routes and
the column are gone. The queue also takes reports on a PERSON (`contentType: 'user'`), previewed by
display name. [Reporting and blocking](../../moderation-and-blocking.md)

## User management

Global admins list users one server page at a time (`GET /api/users/admin/people`: search on submit, "administrators only" and the counts all answered by the server, "show more" following the cursor; journals resolve their names by id through `POST /api/users/admin/people/names`, so nothing loads every account) and toggle admin status (`PATCH /api/users/:id/admin`). Nobody changes their own flag, either way: the server answers 403 (`ADMIN_SELF_DEMOTE` / `ADMIN_SELF_CHANGE`) and the page draws the own row's switch disabled.

**The admin flag asks first and is journaled (owner decision 3, 2026-12-06,
[decisions](../../decisions/owner-decisions-of-2026-12-06-admin-people.md)).** The client side is
`lib/admin/adminFlag.ts` (`changeAdminFlag`, shared by every surface that flips the flag): a
confirmation that names the consequence (a removal ends every session of the person), buttons labelled
by outcome ("Retirer les droits" / "Ne rien changer"), nothing sent before a yes, the switch put back
when declined or failed, and a toast - never a timer - to tell it. The server writes the `users`
column and one row of `admin_flag_changes` (migration 043: actor, target, `granted`/`removed`, time)
in ONE transaction (`UsersService.setAdmin`), so a row exists exactly when the flag changed; the
actor is the authenticated caller, never a body field. `GET /api/users/admin/flag-journal` (global
admin) serves it newest first, ids only, in keyset pages on `(at, id)` (`{ rows, next }`, 50 a page, the time kept at microsecond precision; a cursor the server did not write is a 400), and the page lists it under the people with "Afficher plus"; an erased or unlisted person reads "un compte supprimé", never an id. The rows are covered
by the erasure rule of `profile_changes`: rows about an erased person go, the erased admin's id is
blanked on the rest ([account-erasure](../../account-erasure.md)).

**The hub rows are homogeneous (owner, 2026-12-06).** `adminSections.ts` carries a REQUIRED
`summary` per row (one infinitive sentence saying what the admin can do there, no final period,
plain words) and the groups read: A traiter (agenda, moderation, profile corrections, Alumni
duplicates, the queues with badges), Personnes, Communaute, Observatoire, Configuration, Raccourcis.
`adminSections.test.ts` asserts every title and subtitle exists and reads as a sentence in both
locales.

**One resume asks once on a native shell (2026-11-26 log, 1.8.4).** The pause releases the socket, so
the foreground always reopens it and `adminQueuesChanged('socket-open')` asks; the visibility edge,
firing a moment earlier, asked a second time. On a native shell that edge now asks nothing (a failed
reopen is the link-back ask's); the web keeps it, its socket is not paused.

## People views and the person tabs (S6, S7, 2026-12-17)

`/admin/people` is ONE hub ([decisions](../../decisions/owner-decisions-of-2026-12-06-admin-people.md)):
the page is a shell (header, a `SegmentedControl`, the admin check) over three views chosen by
`?view=`, parsed and written by ONE module, `lib/admin/peopleViews.ts`:

| `?view=` | Component | What it reads |
| --- | --- | --- |
| (none) | `components/admin/people/PeopleDirectory.svelte` | the server-paged directory, the admin switch, its journal |
| `corrections` | `CorrectionsQueue.svelte` | `GET /api/users/admin/profile-corrections`, apply (the edit form) or refuse with a note |
| `duplicates` | `AlumniDuplicatesQueue.svelte` | the Alumni duplicates, the open and the closed merges |

Only the view on screen reads its data (each component loads on mount). A view is an address and
picking one REPLACES the history entry. The old routes `/admin/profile-corrections` and
`/admin/alumni-duplicates` are two-line pages that forward with `goto(..., { replaceState: true })`
in `onMount`, logged, the query kept (`peopleViewQuery(view, search)`), so the push notice
`admin_profile_correction`, the native links `admin-profile-corrections` and `admin-alumni-duplicates`
and saved addresses still land on the right view; the hub rows and the deep-link tables keep the old
paths on purpose (a redirect is one hop, and the layout guard and breadcrumb read those prefixes).
A merge names its target by Canari account: the open and closed merge listings carry `targetUserId`
(`null` for a target that never signed in to Canari, drawn as such) and the view resolves the names
by id through `POST /api/users/admin/people/names`, never printing a uuid.

**The person page** (`/admin/people/[id]`) has five tabs, `?tab=` (`parsePersonTab`): Profil (the
history of edits, which fields and who, never values), Acces (the admin switch of S2), Corrections
(`CorrectionsQueue` scoped by `userId`), Alumni (`AlumniDuplicatesQueue` scoped to the duplicates
where this account is the duplicate or a candidate: the Alumni e-mail and last sign-in are shown
there and in the duplicates view, nowhere else) and Moderation (`PersonModerationTab`: the account
restriction, the mute, from the same `/api/moderation/*` calls and dialog as `/admin/moderation`, plus
a link to it; never a report's content, never a message). It also carries the ACCOUNT SUSPENSION (2026-12-22, [account-suspension](../../services/account-suspension.md)): the state
(date and the reason the person reads), "Suspendre le compte" (a REQUIRED reason, then a confirmation naming
the consequence), "Lever la suspension" and the S8 "Fermer les sessions"; the person sees one non-dismissible
screen (`AccountSuspendedOverlay`) and is not logged out by it. Five labels on a phone is one more than the
`SegmentedControl` rule of three; the labels are single words with the icon above, to be read on a
phone ([plan](../../plan.md#readings-owed)).

## The observatory: `/admin/storage` (owner, 2026-12-06)

The owner asked for `/admin/storage`, `/admin/usage` and `/admin/status` to become one observatory of
global statistics and charts. **Slice 1 is `/admin/storage`**; `/admin/usage` and `/admin/status` follow, and
the last two pieces (the active-30-days figure and the per-service tiles) are built (end of this section).

**Charter principle 3** (*ton attention n'est pas a vendre*) decides the shape: the admin observes
the SYSTEM, never an individual. Everything on screen is an aggregate; a per-account figure is a
histogram plus percentiles (median, p90, p99, largest), never a list of people, and no response
field carries an id, name or email.

**One implementation, whichever index is live.** `MediaService.getStorageStats` already walks the
bucket listing against the media index inside one `MediaIndex.section`; the JSON file and the
Postgres tables both answer through that section. `media-observatory.ts` (`ObservatoryAccumulator`)
is fed once per live, indexed object in that same pass and returns `observatory` on the existing
`GET /media/internal/storage-stats` answer, which chat-delivery passes through at
`GET /mls/admin/storage` (`media.observatory`). The client receives series only:

| Series | Meaning |
| --- | --- |
| `byKind` | count and bytes per kind: `ephemeral` (chat attachments), `reel` (reel, chat-reel, reel-pending), `archive`, `public`, `association`, `other` (forms, posters, calendars), `unclassified` |
| `owners` | distinct holders, `percentiles` (nearest-rank over per-owner byte sums; `null` below `minCohort` = 5 owners, because with fewer a percentile or the maximum IS one person's exact total - charter principle 3), a 5-bucket histogram (1 MB, 10 MB, 100 MB, 1 GB bounds), and the objects naming no owner counted apart |
| `monthly` | bytes by Paris month of creation of objects STILL stored, quiet months as measured zeros |
| `expiry` | bytes by time left before the sweep (overdue, 1 d, 3 d, 7 d, 14 d, later, and `unknown` for a sweepable entry with no usable timestamp - `dueAtOf` gives `NaN`, which `isDue` reads as not due, exactly as before), from `dueAtOf`, the one place a class's clock is read - `isDue` now compares it to now, so the chart and the sweep cannot disagree |

Objects missing from the index (`untracked*`) and tombstones that left an object behind keep their
own lines ("out of the sweep's reach"); they are in no kind. The sizes come from the bucket listing,
which knows every object, so older entries without a recorded `size` are still measured.

**Not measured is not zero.** A server without `observatory` renders a "not measured" card and no
chart; too few owners means no percentiles ("too few accounts"); `BarChart` draws a `null` bar as a dashed empty slot.

**Charts** are `lib/components/admin/BarChart.svelte` (columns or rows; a `role="group"` wrapper, the drawn bars `aria-hidden`, and a real `sr-only` table twin exposed to assistive tech - not under `role="img"`, whose children are presentational) beside the existing `LineChart`; colours are the validated `--chart-series-N` tokens of
`app.css` (light and dark), one hue per kind, assigned by entity and never by rank
(`lib/admin/storageObservatory.ts`). No chart dependency was added.

**`/admin/usage` and `/admin/status` (2026-12-17).** `/admin/usage` gains an Accounts section: the
account total and the new accounts of the last twelve months, from `GET /api/users/admin/account-totals`
(core-service, global admin; `users/admin-account-totals.ts` is the ONE implementation, two aggregate
statements, the answer built from named fields so no row identity can reach the wire) and, beside it,
the usage service's people count of the LAST 30 DAYS (`active30d`, a union over the daily sets, [usage-dashboard](../../usage-dashboard.md#active-in-the-last-30-days-a-union-nothing-added)). Each is its own source: a failing one reads
"not measured" (`fetchAccountTotals` returns `null`, logged at warning) and the other still draws.
`/admin/status` keeps its health role and presents the devices per platform on the shared `BarChart`;
when the gateway does not answer the tiles, the platforms, the history and the versions say "not
measured" instead of hiding the page or showing a zero.

**A tile per service (2026-12-22).** `/admin/status` also draws one tile per backend service (core, social,
chat-delivery, media) from `GET /api/users/admin/service-health` (`fetchServiceHealth`, `lib/admin/serviceHealth.ts`): each
probe is its own, a failing service is a measured red tile (never an absent one), and a failing READ says "not measured".
No account is named; the live connections keep the gateway's own tiles.
