# Reporting and blocking

Two mechanisms that look adjacent and are deliberately kept apart.

A **report** asks a moderator to look at something. It is a public act inside the platform: it
creates a row a third party reads and acts on.

**Who may do what to whom** - every role, every content kind, the target decided on 2026-11-15 and
today's gaps - is [moderation-authority](moderation-authority.md), the one copy. This page explains
the mechanisms; it does not restate that grid.

A **block** is between two people and reaches nobody else. It is not a moderation signal, it is not
counted anywhere, and no administrator sees it - by the user's decision of 2026-08-27, because these
are conflicts, break-ups and fallings-out, and a dashboard tallying them would turn a private
gesture into a record somebody else reads. Someone who wants a moderator involved files a report,
which is a separate and deliberate act. The profile page offers both, as two distinct controls.

---

## Reporting

### One store, and how it came to be one

`content_reports` (social-service) is the only report store. It is written by
`POST /api/moderation/reports`, read by `/admin/moderation`, and it is what the auto-hide threshold
counts.

There was a second one until 2026-08-27: a `reports` JSONB column on `posts`, written by
`POST /api/posts/:postId/report` and read by `GET /api/posts/reported`. **Neither end had a
caller** - the client wrappers `reportPost` and `getReportedPosts` existed and nothing invoked
them - so no report a user ever filed went there. Production held 112 posts, 0 with a report in that
column and 0 hidden. Both routes, both wrappers and the column are gone (migration
`055_drop_post_reports_column.sql`).

The backlog entry that opened this (WP-REPORTS-1) said the auto-hide counted the JSONB store. It did
not: `hiddenByModeration` is set in `ModerationService.createReport`, off `content_reports`. **There
was never an arbitration between two live stores - one of them had simply never run**, and the entry
describing it as a live rival is what made it look like a design decision rather than a deletion.

### What can be reported

| `contentType` | `contentId` | Preview a moderator sees |
| --- | --- | --- |
| `post` | post id | first 250 characters of the markdown |
| `comment` | comment id | the comment text, plus `postId` for navigation |
| `user` | the reported account's id | the account's display name |
| `live` | a live's id | the broadcaster's display name, plus `live: { state, ..., broadcasterStanding }` - open, ended, cut or gone ([lives](services/lives-moderation.md)) |
| `live_chat` | a live chat MESSAGE's id (with `liveId` and the plaintext `message`) | the kept line's text, plus `liveChat: { text, authorName, keptUntil, integrity, ... }` ([lives](services/lives-moderation.md#a-reported-chat-line)) |
| `nickname` | ONE version of a community nickname, `<member row id>@<set-at ms>` | that version's text while it is still shown, null once it was changed or cleared ([chat](frontend/modules/chat-new-conversations.md)); `previewTextSource` says whose word it is: `server` (its own plaintext) or `reporter` (the text the reporter's device carried, NOT checked by the server), and `previewTextsDiffer` is true when several reporters of the version carried different texts |

**WHO A REPORT IS ABOUT IS READ BY THE SERVER, AND HELD FOR THE MODERATORS.** `reportedUserId` is
the account a moderator's mute acts on from the queue, so no client names it: the server reads it
from the content at report time, for every type - a comment's writer, a personal post's author (an
anonymous one included), a live's broadcaster, a chat line's author, a nickname's setter, the
reported account itself for `user` - and stores null for a post in an association's name, whose
writer is not the moderators' to read here. The request has no such field (a shipped client that
still sends one has it stripped by the service's validation pipe, `whitelist: true`, and is answered
as before). And `POST /api/moderation/reports` answers the reporter a RECEIPT - `id`, `contentType`,
`contentId`, `status`, `createdAt` (`receiptOf`) - never the stored row: what was shown anonymously
stays anonymous to the one who reported it (charter, principle 1).

`nickname` arrived on 2026-11-08 ("Modifier les pseudos"): reportable by a member of that community
only, its `reportedUserId` the setter read from the membership row, every refusal the `404
CONTENT_NOT_FOUND` of a post. Only global admins see it in the queue: a BDE's scope
(`reportInBdeScopeSql`) does not name it - the BDE's door is not the community's. The report goes
to THAT community's moderators ([below](#community-nickname-reports)). An MLS
group's nicknames never reach a server and are not reportable. More
generally the encrypted world - communities, salons, DMs, groups - has NO platform authority: neither
the platform admin nor a BDE has a route there, and each community regulates itself by its own roles.

`live` arrived with WP-L8 (2026-10-19, decision D6: a live is moderated like a post). Its `reportedUserId` is
the broadcaster read from the live row, never the client's; the live must still have a row and be
visible to the reporter (the rule of a post, no block), else `404 LIVE_NOT_FOUND`. Where a post's
answer is "delete the post", a live's is **"cut the live"**: `POST /api/lives/:id/cut`, the same
`isContentModerator` predicate, which ends the live for everyone, records the cut (`live_cuts`: who,
when, which reason code) and marks the live's pending reports `reviewed`. A live is never
auto-hidden by a count. **A strike ladder reads the cuts** (WP-L8b, 2026-10-21): a warning, then a
30-day suspension of BROADCASTING (posts untouched - the account mute stays the posting sanction;
what it covers is [the sanctions table](moderation-authority.md#sanctions)), then a withdrawal staff
decide ([lives](services/lives-moderation.md#the-strike-ladder)).

`nickname` is the second case where a report carries content (migration 258, [sealed nicknames](protocols/sealed-nicknames.md)): `carriedText`, the text the reporter's device shows, accepted on a nickname report ONLY (a 400 `REPORT_CARRIED_TEXT_NOT_ALLOWED` on any other type, a live chat line included). **Unlike a chat line it is NOT checked by the server**, which holds no key to compare it with: it is the reporter's word, labelled as such (`textSource: 'reporter'`), served only while its version is the one shown and only once the server has no plaintext of its own to answer with, and cleared with the version or the report. The version check and the insert share one transaction with the member row locked `FOR SHARE`, so a nickname write cannot slip between them.

`live_chat` arrived with WP-L8b (2026-10-21): the one case where a report CARRIES content CHECKED BY THE SERVER. A live
chat line is sealed with the live key, which the server holds while the live runs, so unlike an MLS
message it CAN check what the reporter hands over: the server opens the line, compares it to
`message`, keeps the checked text signed until the report is handled (90 days at most), and never
keeps the key. Every refusal that would tell a line exists is `404 LIVE_NOT_FOUND`
([lives](services/lives-moderation.md#a-reported-chat-line)).

`user` arrived with blocking, as its counterpart: blocking is silent, reporting is how a person asks
for help. A `message` case was declared in the DTO, the entity and the client type and produced by
nobody; it could not have worked, because message bodies are MLS ciphertext and the server has
nothing to show - `contentPreview` was hard-coded null for it. It was removed rather than
implemented. Reporting a message would mean the client attaching the decrypted excerpt, which is a
privacy decision about what a reporter discloses, not a missing endpoint.

### A report follows the read's predicate (2026-11-02)

**A write or a notification on a post follows the read's predicate.** A report on a `post` or a
`comment` is accepted only from a reporter who may OPEN that post through the same gate the read by
id uses - `readPostOpenVerdict` (`apps/social-service/src/posts/post-openable.ts`): the post's
audience, no block either way with a personal non-anonymous post's author, not hidden by
moderation, not scheduled later, not an expired reel. A comment also has to be one the read shows
that reporter (`commentShownDespiteBlocks`: not by a writer a block separates from them, unless
anonymous or an association's). Every refusal is the same `404 { code: 'CONTENT_NOT_FOUND' }`, a
hidden post's included, so the route is no oracle. Until this rule, a post or comment report
checked nothing - and five reports hide a post (auto-hide, below), so a post its reporter could
never read could still be hidden by them. Lives already had this rule (`reportableLive`). Proven
against PostgreSQL in `post-openable.integration.spec.ts`; the same gate also decides who a mention
may notify ([posts](frontend/modules/posts.md#a-write-or-a-notification-follows-the-reads-predicate-2026-11-02)).

### Community nickname reports

Built 2026-11-30 (owner, 2026-11-15, decision 6 of [moderation-authority](moderation-authority.md)). A
reported community nickname reaches the moderators of ITS community, by a route under the community and
gated by the community's own grant (`memberCanModerate`) - not under `/api/moderation/*`:

- `GET /channels/workspaces/:workspaceId/nickname-reports` lists the pending `nickname` reports whose
  member row belongs to that workspace, with the reported version's text while that version is still
  the one shown (the version is the report's subject, `<member row>@<set-at ms>`). The reporter is never
  served - **but `details`, the reporter's free text, is: it may identify the reporter** (a name, a
  situation), which is why a report is read by moderators and never shown to the person it names. At most
  100 are served, OLDEST FIRST: the rest appear as those are handled. A member who does not moderate gets
  the typed 403 `NICKNAME_REQUIRES_MODERATION`.
- **A moderator never judges their own case** (lead, 2026-11-30, reversible): a report about the reader's
  OWN nickname, or about a nickname the reader SET, is neither listed to them nor dismissible by them (the
  same 404); it stays in the platform admin's queue, which clears or dismisses it. A second moderator of
  the community sees it.
- **Clearing the nickname** (the existing `PUT .../nicknames/:userId`, `null`) reviews the pending reports
  on the version it replaces, in the SAME transaction and under the member row's lock
  (`CommunityNicknamesService.writeNickname`): a report filed while the write waits is judged against the
  version really replaced. A moderator's rename does the same; a member clearing their own nickname does
  not (the report stays, with no text, for a moderator to dismiss).
- `POST .../nickname-reports/:reportId/dismiss` dismisses one (a community moderator). A report of another
  community, handled already or absent is one answer, 404 `NICKNAME_REPORT_NOT_FOUND`.
- **The platform admin keeps the global queue as recourse** and gains the act it lacked:
  `POST /channels/nickname-reports/:reportId/clear` (`GlobalAdminGuard`) clears the reported version if it
  is still shown and reviews the report; a version already changed only reviews it (`cleared: false`).
  **The clear is conditional, decided UNDER THE MEMBER ROW'S LOCK** (`writeNickname`'s `onlyIfReported`):
  the report must still be pending and its version still current when the write runs, so a replace that
  committed while the clear waited is never undone - the new nickname the report never named stays. The
  queue draws an "Effacer le pseudo" button on a report with a preview.
- **A muted person cannot set nicknames** (decision 9): `set` reads `user_moderation` and refuses a muted
  actor with 403 `NICKNAME_ACTOR_MUTED` on anything but clearing their OWN nickname
  (`mutedActorRefused`). The client words it from the code (`chat_nicknames_error_muted`).
- **A report on a departed member is closed** (lead, 2026-11-30, reversible): the member's row goes by a
  departure, a kick, an erasure or the community's deletion, and `closeNicknameReportsOfLeaving` marks its
  pending reports `reviewed` (by `system:member-left`) in the SAME transaction that deletes the row, so no
  pending report names a member row that no longer exists.
- The client: the community's "Modifier les pseudos" screen draws a "Pseudos signalés" section to a
  moderator, with a clear and a dismiss control per report.
- **A new nickname report is TOLD to the community's moderators** who may judge it (owner, 2026-12-01,
  [decisions](decisions/owner-decisions-of-2026-12-01.md)), by bell and push - the platform admins only
  when none can - and leaves their bells once anyone clears or dismisses it
  ([admin](frontend/modules/admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18)).
- The journal and the notice of these acts wait for their own entries
  ([journal](#the-moderation-journal-decision-13)).

### One reason list, everywhere

`spam` / `harassment` / `inappropriate` / `other`, from `frontend/src/lib/moderation/reasons.ts`,
offered by `ReportReasonDialog` for a comment and for a person, and by the post card's own control
for a post. It used to be three different questions - a post asked for a reason, a comment sent
`inappropriate` with nothing asked, a person could not be reported at all - and **a moderator
comparing rows can only do so when the same question produced them.**

### One report per person per thing

The duplicate check ignores `status`. It was scoped to `pending` until 2026-08-27, which meant a
dismissal re-opened the door and one person could file the same accusation indefinitely. **A
dismissal is an answer, not an invitation to try again.**

The refusal is `409` with `{ code: 'ALREADY_REPORTED' }`. The client reads the code; it read
`message.includes('already')` until 2026-08-27, which is a distinction carried in prose - see
[durable-rules](durable-rules.md).

### Auto-hide

Five pending reports on a post set `hiddenByModeration`, which drops it from every feed until a
moderator restores or deletes it. The threshold has never fired on production. It is unchanged, and
it counts `content_reports` - the only store there is. **Comments follow the same threshold since
2026-11-30**: [a hidden comment](#a-hidden-comment).

### A hidden comment

Built 2026-11-30 (decisions 5, 15 and 17 of [moderation-authority](moderation-authority.md)).

A comment can be HIDDEN without being deleted, by two actors, with ONE stored marker: `hidden: { by, at }`
in the `posts.comments` jsonb (no migration), written only by `writeComments` under the post row's lock
(`SS/posts/comment-write.ts`), so it cannot lose or resurrect a concurrent reply.

| `by` | Who | How |
| --- | --- | --- |
| `author` | the post's PUBLISHER (`publishesPost`: its author, or a `POST_AS_ASSO` holder for an association's post - the very predicate of `isPublisherOf`) | `POST /posts/:postId/comments/:commentId/hide` (`PostInteractionsService.hideComment`) |
| `reports` | five pending `comment` reports (`AUTO_HIDE_THRESHOLD`, the post's own constant) | `ModerationService.fileCommentReport`: the report and the mark are ONE transaction; `hideAfterReports` (`SS/posts/comment-auto-hide.ts`) never overwrites a hide already there |

- **Never a delete.** The row, its text, media, writer, likes and replies stay stored; nothing is released
  and the replies stay shown. It is still COUNTED (`commentCount`), unlike a moderation tombstone.
- **Who may hide** (`commentHideRights`, `SS/posts/comment-identity.ts`, served per comment as `canHide`):
  the publisher, on a comment that is not its own - never one it wrote, nor one in the name of an
  association it holds `POST_AS_ASSO` in (those it edits or deletes as their author). It never grants
  `seesAccount`: an anonymous or association writer stays hidden from it. A platform admin or a BDE
  moderator is not a publisher as such, and deletes instead.
- **Who may restore** (`canRestore`, `mayRestoreComment`; `POST .../restore`): for the publisher's own hide
  (`by: 'author'`), the publisher or whoever moderates the comment (`moderatesComment`, the platform
  admin included); **for an auto-hide (`by: 'reports'`), the comment's moderators ONLY - never the
  publisher** (lead, 2026-11-30, reversible): five readers' reports are not the publisher's to undo on a
  comment under their own post. Rights are asked BEFORE the idempotent no-op, so a caller who may not is
  refused 403 whatever the state (no oracle on whether it is hidden), and the `[MODERATION]` line is
  logged only when the mark really changed. Pending reports stay for review; a later report past the
  threshold hides it again, as for a post. A hide already there is kept (`by` stays `author`).
- **What is served.** A reader who may not restore it gets a TRACE (`hidden: true`, `hiddenBy`, no text,
  writer, likes or rights - the moderation tombstone's shape, with the client's own wording "hidden by
  the post's author" / "after several reports"). Whoever may restore it reads it whole, with the mark.
  **Its writer reads it as any comment and is told nothing** (decision 15: the owner's hide is a lighter
  act than moderation, so no moderation notice applies; an auto-hide is no one's act - the charter's
  first principle, "vos messages sont à vous" ([principes](../principes.md): the writer keeps reading
  their own words, nothing is taken from them) and the sixth, kindness first: no public shaming of the
  writer). The block filters exempt a hidden comment like a tombstone (`commentShownDespiteBlocks`, and
  its SQL twin in `PostsService.postSelectBody`) - **only because what is served is the trace**: a reader
  who would be served it WHOLE (the publisher, a moderator) and has a block with its unmasked writer gets
  the trace instead (`CommentViewer.blockedWriterIds`, read in ONE query only when such a comment is
  there), so a block never lets one read a blocked person's words.
- **The bell keeps no preview of a hidden comment** (`hiddenCommentTextWithheldSql`,
  `PostNotificationsService.withholdHiddenCommentText`): a `comment`, `reply` or comment-borne
  `mention` row's `text` is blanked at the READ while the comment is hidden, for every recipient, and
  comes back on a restore (nothing is rewritten).
- **Likes and replies are not refused** on a hidden comment (unlike a tombstone): refusing them would tell
  its writer, whom the decision keeps silent. Its likes are not served to those who read the trace.
- **The journal** ([the entry](#the-moderation-journal-decision-13), 1.8.6) is
  not built yet: until it lands the hide and the restore leave a `[MODERATION]` log line, and the
  journal's helper is to be called from `setCommentHidden`.
- **A live chat line is never auto-hidden** (decision 17): the live's chat reports are not `comment` reports.

### Retention: one policy, one place

Handled reports (`reviewed` / `dismissed`) are deleted **90 days after they were handled**, by the
weekly cron `purgeResolvedContentReports` (Sunday 04:30, `forms-reminder.scheduler.ts`). Pending
reports are kept indefinitely.

There were **three** statements of this, and they disagreed:

- a lazy 7-day purge fired from `ModerationService.listAllReports`, so a moderator opening the page
  deleted rows as a side effect of reading;
- this cron, at one year - **dead**, because the lazy purge always emptied its population first;
- `internal.controller`'s docblock, claiming the rows were kept for legal obligation.

The lazy purge is gone, the cron is the only mechanism, and its clock is `reviewedAt` rather than
`createdAt` - keying it on filing would purge an old report the day after it was finally handled.
**A mechanism can be correct and still be dead if something upstream empties its population first.**

The moderation journal follows the same policy, by its own weekly cron (`purgeModerationJournal`,
Sunday 04:35): a row is deleted 90 days after the act. ONE constant, `HANDLED_MODERATION_RECORD_DAYS`
(`moderation/moderation-journal.ts`), is both clocks - the cron of the reports reads it too.

### The moderation journal (decision 13)

Built 2026-12-02 (migration 195, [the entry](#the-moderation-journal-decision-13)).
Every moderation act writes ONE row of `moderation_journal`, append-only, **in the act's own
transaction**, through ONE helper, `journalModerationAct` (`moderation/moderation-journal.ts`): a
failed or refused act writes none, and a journal write that fails takes the act down with it.

- **The acts**: a report reviewed or dismissed; a mute and an unmute; a post hidden, unhidden,
  unmasked (anonymity lifted) or deleted by staff; a comment removed, hidden or restored; a live cut,
  a viewer removed, a chat line hidden; a broadcaster withdrawn or reinstated; a game score removed, a
  game ban and its lift; a reported community nickname cleared by the platform admin; a moderation
  READ of unpublished content (a post, its comments, a live's replay, a report's preview) - one row
  per actor and target, deduplicated by a partial unique index, so reading again adds nothing. The
  bio erasure is ADOPTED, not rewritten: the journal's read joins `bio_erasures` within the window.
- **The capacity** is stored per row: `platform` (a global admin), `moderator` (a BDE's or an
  institution's `MODERATE` member), `bureau` (a `POST_AS_ASSO` holder acting for its association's
  place), `author` (a person on their own post or live). A caller states `owner`; the helper resolves
  it to `bureau` or `author` from the place it reads in the same transaction.
- **The place** is read AT the act and stored (association, place author, publisher), so a target
  deleted since keeps its scope.
- **Who reads a row** (`journalVisibleSql`, the lead's reading of 2026-11-15, reversible): its actor;
  for a `moderator` row, whoever moderates the same place with the same authority - the BDE's
  `MODERATE` members over a student's content (`bdeModeratesContentSql`), the institution's over its
  own (`moderatesPublisherSql`), and an institution never reads a BDE's acts on students (**the red
  line, owner 2026-12-01: an institution never moderates students**). The test mirrors the act's own
  predicate (`bdeModeratesCommentSql`'s shape): the place in scope AND a comment's association
  publisher in scope, or that publisher an institution the viewer moderates; for a `bureau` row, the
  association's `POST_AS_ASSO` holders; a `platform` row only the platform admins, who read every row.
  `GET /api/moderation/journal` has no door beyond sign-in: the scope IS the filter. A bureau holder
  with no moderation flag is answered their bureau's rows by the route, but the moderation page's
  door (`isContentModerator`) sends them away: today they read it through the API only.
- **What a row names**: the actor (that is the point), the place, and a person only when the person
  was the act's TARGET (as the queue names a reported account). The person behind a post or comment is
  never named - an anonymous post stays anonymous. The person acted on does not read a row about them
  unless they took the act: `journalVisibleSql` drops a row whose target is their account or whose
  place author is them (their post, their live, their game score). A COMMENT's author is not stored -
  the place is the post - so a comment's writer who is also a peer of the post's place reads the act on
  it; the privacy policy says so. The notice is [built on top of the row](#the-notice-of-a-moderation-act-decision-14-built-2026-12-06).
- **Where the place comes from, once the content is gone**: a report reviewed after the queue deleted
  its post or comment takes the place of the deletion journaled moments before (the journal's latest
  row on the same content); a purged live's, from its cut, then from its kept reported lines (the
  owners migration 194 copies). A `nickname` report's place is the member who set the name. Only when
  every source fails is a row written with no place, at warn.
- **An institution's place never names a student to its bureau**: a `bureau` row on a person in an
  institution's place (a viewer removed from its live) is read by its actor and the platform admin
  only - an institution never moderates students (owner, 2026-12-01). The red line is read as acts on
  a PERSON (the lead, 2026-12-02, reversible, [decision 13](moderation-authority.md#the-decisions-of-2026-11-15-owner)):
  acts on content in the institution's own place - its posts, its lives - are read by its moderators
  and bureau, the authority they already hold there.
- **A tombstone is gone**: a comment a moderator removed under replies stays as a tombstone with its
  id and no publisher; the place lookups skip it, so a report on it takes the removal's journaled
  place rather than the bare post's.
- **A repeated decision is no new act**: reviewing a report already in that state changes nothing and
  writes no row (a conditional UPDATE); changing the decision is a new act. A cut journals one
  `report_reviewed` per report it closes, as staff closing a chat line's reports do.
- **Proof**: `moderation-journal.spec.ts` lists every route guarded by a moderation predicate or the
  global-admin guard against the journal (a new act cannot forget it), checks every act literal is
  written somewhere, and that nothing but the cron, the erasure and the helper writes the table;
  `bde-moderation.integration.spec.ts` ("THE MODERATION JOURNAL") asserts the scope per place, the
  dedupe, the rollback and the erasure against PostgreSQL.
- **Exempt, deliberately**: the read of a queue's own lists (the hidden posts, the withdrawn
  broadcasters, the standings, the bans) - they show state, not content; and a community's own
  moderators pinning or closing a poll. Their nickname clears and message removals are journaled in a
  journal of their own, read by that community's current moderators only ([community journal](community-moderation-journal.md)).

### The notice of a moderation act (decision 14, built 2026-12-06)

The person whose post, CanaReel, replay or comment staff hid or deleted - or who was muted - is told
**which place acted and the reason when one was given, never who**
([charter](../principes.md): 1, the person's content is theirs; 3, nothing here pushes and the notice is switched off in one gesture; 6, moderation stays human). There is no
appeal inside the app. The bio erasure's notice is [its own section](#the-person-is-told-of-an-erased-bio-decision-16-built-2026-12-06).
**No migration** for these acts: the row is a `post_notifications` row of a new type, `moderation_notice`, whose
`meta` carries the facts.

- **Written FROM the journal row, in the act's transaction.** `journalModerationAct` calls
  `noticeFromJournal` (`moderation/moderation-notice.ts`) right after it inserts the row, with the
  act, the capacity, the place and the reason the ROW holds. A notice therefore cannot exist for an act
  the journal did not record, and an act that rolls back leaves neither (asserted on PostgreSQL).
- **Which acts notify** (`NOTICE_ACTIONS`): `post_hidden`, `post_deleted` (a post, a CanaReel and a
  replay are posts of those kinds), `comment_removed`, `user_muted`; and only when `actedAs` is
  `platform` or `moderator`. Never: a place owner's silent hide of a comment (decision 15) or any
  `bureau` / `author` act, an auto-hide (no journal row: nobody acted), a moderation read, an unhide, an
  unmask, an unmute. A live cut and a broadcast withdrawal stay told by the strike ladder (one notice,
  not two). The actor is never told of their own act.
- **Who is told.** A post: its author (the row's place author); a muted account: itself; a comment:
  every writer whose comment the delete took, descendants a moderator removed and tombstoned included,
  passed by the caller (`told`) because the journal stores the post as a comment's place, not its writer.
- **Which PLACE acted** (`actingPlace`): `platform` for a platform admin; for a `moderator` row, the
  actor's own `MODERATE` membership that reaches the act's place, read backwards from the predicates
  that let the act through - the institution whose place or publisher it is, else the BDE governing the
  place's association (`governingBdeJoinSql`), else, for a person's content or a person, the BDE of a
  space that person belongs to. The notice carries the BDE's or institution's NAME and its kind; the
  actor's id is read only inside that query and never stored. **When the reading finds no place it logs
  an ERROR (a gap, never a path) and the notice says "moderation" (`placeKind: 'moderation'`), never a
  BDE that did not act.** **A place with a single moderator names that person in effect** (the person
  hidden from the notice is the actor's id, not the fact that only one member holds the right there):
  decision 14 accepts it, the notice names a place and not a person.
- **Round 2 (2026-12-06).** (1) A mute is told once: `muteUser` decides `startsTheMute` under
  `pg_advisory_xact_lock` on the user, a lock that exists even with no `user_moderation` row (a
  `FOR UPDATE` on an absent row locks nothing, so two concurrent first mutes both told); the journal
  keeps every act, only the notice is told once. (2) **The author of a hidden post KEEPS the delete**
  (lead, principle 1 and GDPR Art. 17): the read-only view clears every write capability but
  `canManage` (the bin); `canEdit` is false for a hidden post whoever reads it, a moderator author
  included, and the server (`assertMayEdit`) and the client agree. (3) **`openable` is judged where the
  notice is SERVED** (`serveModerationNoticeOpenable`): the link stays only while the post exists and is
  still hidden; the row and its sentence stay, silently (the bell is polled). (4) The `moderation`
  push/in-app floor is `1.9.0`: the shared comparator ignores a prerelease suffix by design, so
  `1.9.0-alpha.1..3` count although they draw no switch - the closest deterministic answer. (5) Switching
  the category off keeps the notices already shown (the privacy page says so).
  (6) An unmute takes the same `mute:<id>` lock as a mute (`lockMuteState`), so a re-mute that read "muted"
  cannot be followed by an unmute that commits before its write. (7) The bin is NOT forced on the read-only
  view: `canManage` stays the computed answer, so an author who lost `POST_AS_ASSO` sees no bin that would
  answer 403.
- **The stored row** (the red line, asserted on the stored fields): `actorId` and `actorName` are `''`
  (as the strike ladder's notices), `text` is the reason code, and `meta` is `{ action, subject,
  placeKind, placeName, reason, note, openable }`. `reason` is the code of the one reason list
  (`frontend/src/lib/moderation/reasons.ts`) and `note` the moderator's words, split from the journal
  reason (`splitReason`: `harassment: said more`). **The reason is optional on every notifying act** (built
  2026-12-06): a mute carries free text (500 characters); `PATCH /api/posts/:id/hide`,
  `DELETE /api/posts/:id` and `POST /api/moderation/comments/:id/delete` take an optional body
  `{ reason, note }` (`ModerationActReasonDto`: `reason` one of the four codes of `reasons.ts`, `note`
  a string of at most 500 characters), composed ONCE by `composeActReason` into the journal's
  `'<code>: <words>'` (the shape `splitReason` reads) and passed to `journalModerationAct`. An absent
  body, or empty fields, journals and notifies no reason - a removal is never blocked on the form.
  A publisher's own delete journals nothing, so a reason sent with it is dropped. The moderation
  page asks for it with `ModerationActReasonDialog` (code chips that can be taken back, a note field,
  a confirm that is never disabled, the act's refusal drawn inside it), which replaces the
  confirmation the deletes asked. "Delete and mute" passes the same choice to the mute (`MuteUserDto.reasonCode`
  beside the free-text `reason`: the muted person still reads the free text alone, the journal and the
  mute notice get `composeActReason(code, note)`), remembers a mute that landed so a retry never mutes twice, and a delete
  answered 404 counts as done (classified on the status). The journal read returns the stored `reason` string AND
  `reasonParts` (`readJournal` through `splitReason`: `{ code, note }`; the string is a
  [legacy shape](legacy-compatibility.md) for builds before 1.9.0), and the journal tab draws the code
  through the same labels as the notice (`moderationReasonParts`), never the stored string. It serves the queue's hide, delete and comment delete AND the
  hidden tab's delete and "delete and mute"; the dialog closes as soon as the act landed, before the
  report is reviewed, so a failure after it can never offer a second confirm. **The exception**: the
  FEED's moderator delete (`postDeletion.ts`, the post menu shared with the author) keeps its plain
  confirmation and journals no reason - one control serves the author and the moderator, and a
  reason form must not be asked of an author. A note given with no code is stored as typed (builds before 1.9.0 draw the raw string),
  except one that would read as coded (a bare code, `<code>:` first, or a leading colon), which gets a
  leading colon so it can never read back as a code (`composeActReason`).
  Proof: `moderation-notice.spec.ts` (compose and split agree), `moderation-act-reason.dto.spec.ts`
  (an unknown code and a 501-character note are refused), the controller specs (each route hands the
  composed reason on, none when absent), `moderation-act-reason.integration.spec.ts` (through the
  services on PostgreSQL: the row and the notice carry a given reason, an absent one leaves both
  empty, a publisher's own delete journals nothing), `bde-moderation.integration.spec.ts` and the client tests
  `actReason.test.ts` and `ModerationActReasonDialog.svelte.test.ts`.
  **A mute is told once**: the notice is written only when the call STARTS the mute (the row was not
  already muted). A retry, or a second moderator muting the already muted, adds its journal row
  (decision 13: the journal keeps every act, and the row's last writer changes) and no second notice.
- **Settings (decision of the 2026-12-06 review, principles 3 and 6).** It is a bell row and **never a
  push**, so nothing interrupts, and it has **its own notification category, `moderation`, ON by
  default** ("Avis de modération" in the settings, chat-delivery's `NOTIFICATION_CATEGORIES`, floor
  `1.9.0`). Principle 3 asks that each type of notification be switched off in one gesture, and the
  first reading ("no switch, a decision about the person must not be hidden") broke it. Switched off,
  `noticeFromJournal` writes no notice for that account (`inAppCategoryOffSql`, in the act's
  transaction); **the act and its journal row stand either way**, so the person loses only the telling
  (principle 1 is theirs to waive). Kindness (6): moderation stays a human act, and the notice names a
  place and a reason, not a machine verdict. The bell serves the type from build `1.9.0`
  (`MODERATION_NOTICE_MIN_CLIENT_VERSION`); older builds are never sent a type they cannot draw.
- **Reading one's own hidden content, read-only.** `readPostOpenVerdict` takes `readOwnHidden`, set by
  the two PURE reads only - a post by id (`PostsService.getById`) and a replay's page
  (`LivesService.replay`). A post `hiddenByModeration` then opens to its author, or - for content in an
  association's name, a replay included - to any holder of `POST_AS_ASSO` there; the verdict says
  `readOnly`. **The served post then carries `hiddenReadOnly: true` and EVERY write capability cleared**
  (`READ_ONLY_CAPABILITIES`: no bin, pencil, pin, flag, reaction, vote, republication, repost; the
  repost consent and count removed) **and no thread** (`withholdCommentsAndPeople`: `canSeeComments`
  false, so the card offers no comment control and no 403 is reachable from the page). The post page draws
  a banner and no share button. **The server agrees with the card**: `PATCH` of the text answers a typed
  403 `POST_HIDDEN_READ_ONLY` even to the author (`assertMayEdit`), and every other write route, a vote,
  a reaction, a comment and the comment page ask the gate without `readOwnHidden` and keep the 403.
  Every other reader keeps it too. The notice opens the post only for a hidden POST (`meta.openable`);
  other readers' sentence is truthful for an association's post (holders of the right still read it):
  "other readers no longer see it".
- **A hidden CanaReel's notice outlives the reel.** A reel past its month is deleted with its
  `post_notifications` (`reel-retention.scheduler.ts`), except the `moderation_notice` rows: the notice
  is what the person was told, so it stays as text after the reel is gone, and it is never `openable` for
  a reel, so it never leads to a dead link.
- **Proof**: `bde-moderation.integration.spec.ts` ("THE MODERATION JOURNAL") - one notice per notifying
  act naming the BDE, the institution or the platform, none for the others, no actor id anywhere in the
  stored row, a comment's writer told and the post's author not, a mute told once, the neutral place, a rollback that leaves no notice;
  `post-openable.integration.spec.ts` - the author and an association holder read their hidden post
  read-only, a plain member and every other reader are refused, and every write path keeps the 403;
  `notice.test.ts`, `NotificationRow.svelte.test.ts` and `notificationTarget.test.ts` - the row draws the
  place and the reason, is inert unless openable, and never guesses a sentence from a `meta` it cannot read.

### Who may read the queue

`isContentModerator` (`MODERATES_SOMEWHERE_SQL`): a platform admin, a member holding `MODERATE` in a
BDE (an association of type `association` governing a space), or a member holding `MODERATE` in an
INSTITUTION, which moderates its own content (owner, 2026-11-15, decision 4). One predicate, shared by
`/api/moderation/*` and by the post controls that give the same people the same reach - and, since
WP-L8, by the staff cut of a live. **A space's governor may be an INSTITUTION (WP-D1)**: it answers
for that space's agenda, never for its people - `bdeModeratesUserSql` asks `governorIsAnAssociationSql`
of the space's governor, so the students of a space with no BDE are the platform admin's (owner,
2026-11-15, decision 3). The grid is [moderation-authority](moderation-authority.md#the-roles).

**SCOPED SINCE 2026-11-02 (owner).** That predicate is now only the DOOR: a BDE moderator reads the
reports, the hidden posts and the muted people of the spaces its BDE governs, and every act (hide,
delete, unmask, mute, cut, review) asks the scope of its target - a 403
`MODERATION_OUT_OF_SCOPE` outside it. The platform admin stays global. What "in scope" means per
target is tabled in [profiles-and-access, D23 amended](post-access-rules.md#moderate-is-scoped-and-only-the-author-edits).
**A new report is told to its scope's moderators too (owner, 2026-12-01: *"Oui, ceux du
périmètre"*, [decisions](decisions/owner-decisions-of-2026-12-01.md)):** by bell and push, the global
admins (*"Oui, toujours"*) and every moderator whose scope covers the reported content, a BDE's or an
institution's, never the reporter, cleared for all once anyone handles it
([admin](frontend/modules/admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18)).

**A post's integrity: only its author changes its text (owner, 2026-11-02).** Moderation hides,
deletes and unmasks; it never edits. Neither a BDE moderator nor the platform admin may change
another person's post (403 `POST_EDIT_PUBLISHER_ONLY`); the pencil is the served `canEdit`, apart from
the bin (`canManage`). **A comment follows the same rule** (owner, 2026-11-02): its author alone edits
it - a moderator or the platform admin hides or deletes it, and an edit by either is a 403
`COMMENT_EDIT_AUTHOR_ONLY`. For a post or comment in an association's name, the author is any holder
of `POST_AS_ASSO` in it (decided the same day). Deleting a comment is MODERATE's within its scope: a
moderator of the post deletes a plain or an anonymous comment under it, and an association's only
when it moderates that association too (next paragraph) - which `commentRights.canDelete` serves and
`POST /moderation/comments/:id/delete` enforces alike.

**No BDE moderates content in an INSTITUTION's or ANOTHER BDE's name (owner, 2026-11-03).** Whatever
the path - hide, delete, unmask, reading an association comment's writer, cutting a live, a report on
any of them - only the platform admin and that publisher's OWN moderators act on it (an institution's
`MODERATE` members since 2026-11-15, decision 4: `institutionModeratesOwnSql`, ORed into the publisher
predicate `moderatesPublisherSql`, so its posts, lives, the comments under them and the comments in its
name - wherever they sit - follow); a BDE keeps moderating, in its governed spaces, what
students and the associations and lists it governs publish. ONE predicate decides every act:
`bdeModeratesPublisherSql` (`spaces/bde-moderation.ts`, the management predicate read for `MODERATE`,
false for an institution and for another BDE) for whatever is in an association's name, the per-space
standing for a person's. A post and a live were already judged by their publisher (#2953); since this
change a **comment** is too - its post must be in scope AND its own publisher (`bdeModeratesCommentSql`;
`moderatesComment` in `posts/comment-identity.ts` is its in-memory twin, proved to agree on real SQL).
A comment is judged on ITSELF: its replies never shield it (decision below). **The reports queue lists
only what the BDE may act on** - an escalated item is simply absent from it, and stays in the platform
admin's queue (decided 2026-11-04, the simpler and reversible of the two options: no "escalated" row to
render). A refused act is classified at the throw: 403 `MODERATION_RESERVED_TO_PLATFORM_ADMIN` when the
target is in an institution's or a BDE's name, `MODERATION_OUT_OF_SCOPE` otherwise for a BDE
moderator, `MODERATION_OUTSIDE_OWN_INSTITUTION` for a caller who moderates only as an institution
(2026-11-15), `MODERATOR_REQUIRED` for a caller who moderates nowhere - each worded by the client through
`describeModerationRefusal` (`frontend/src/lib/moderation/moderationRefusal.ts`), on the post card and
in the reports queue alike (`ModerationApiError` is an `ApiRefusalError`, so `refusalCode` reads it).
**Not moderation, and so unchanged:** pinning a post in a space (WP-PIN, a promotion - a BDE may pin
another BDE's or an institution's post), the agenda rights over an institution's event (owner,
2026-11-03, `holdsBdeAgendaRightOverSql`), and a mute or a broadcast withdrawal, which name a person.
Proved in `bde-moderation.integration.spec.ts` ("the owner's rule of 2026-11-03"). A student's
content inside an institution's or another BDE's post or live: [the place decides](#decided-by-the-owner-2026-11-04).

#### The moderation read of a post, its comments and its replay (owner, 2026-11-15)

**THE RULE - OWNER, 2026-11-15:** *"Oui, dans ses espaces"*, answering "may a BDE moderator read a
hidden post, its comments, a replay?". It follows the owner's decision of the same morning on the
replay, *"La moderation des lives doit avoir le meme regulateur que les posts. Donc ouvrir."*, and
replaces the lead's "platform admins alone" for all three.

What it means. Whoever MODERATES a post reads it to judge it, and nobody else: the platform admin
anywhere, a BDE `MODERATE` holder over what its governed spaces hold (a person's post in one of its
spaces, an association's it governs; never an institution's or another BDE's) - one predicate,
`AssociationsService.mayReadToModeratePost` (the scope of `mayModeratePost`,
[who may read the queue](#who-may-read-the-queue), with the exclusion below), asked where each read
is made and never learned by failing the ordinary read first:

**A POST SCHEDULED LATER - OWNER, 2026-11-15:** *"Exclure les posts programmes"*. A BDE moderator's
moderation read does NOT open a post still waiting for its publication date: it becomes readable to
them once it is published, or while an OPEN report (`content_reports.status = 'pending'`) targets
it. Both facts are read in the one statement that decides (`BDE_MODERATION_READ_OPENS_POST_SQL`),
so the post, its comments and its replay are excluded from ONE place. **The ruling names the BDE
moderator: the platform admin's read is deliberately left as it was - it still opens a post
scheduled later.** Hiding and deleting keep their unnarrowed scope (`mayModeratePost`): only the
read is excluded. The hidden-posts list (`GET /api/posts/hidden`, `getHiddenPosts`) is a read of the
same content and asks the same term (`bdeModerationReadsPostSql`): it lists a hidden post scheduled
later to a BDE moderator only while an open report targets it, and every one to a platform admin.
The report queue's preview of a reported post (`ModerationService.listAllReports`) is the third such
read and asks the term too: the queue lists reports of every status, and the 250-character preview of
a post scheduled later is null for a BDE moderator unless the report is still open or the post is
published; the report's row stays listed. A reported COMMENT's preview follows the read of the post it
sits under, as the comments read does: its text is null where the post is not the moderator's to
read, its `postId` kept (a comment's own report does not open its post). A preview served of a post
still scheduled later is logged `[MODERATION_READ]`, post ids only - when a text was served (a
comment with media only has none) and the report it sits under is still OPEN: a handled report
stays listed while it is kept, and a platform admin's page shows its text at every load, which is
the same read repeated about nothing left to decide, so it is logged once it matters and not at
every refresh. A post report's `contentId` is
stored lowercase, the form the term compares it in (production, read-only count of 2026-11-15: no
stored post report holds a mixed-case id, so nothing was migrated).

| Read | Where the predicate is asked | Then |
| --- | --- | --- |
| The post by id (`GET /api/posts/:id`) | `PostsService.getById` | `readPostOpenVerdict` with `allowHidden` |
| Its comments (`GET /api/posts/:id/comments`) | `PostsService.listComments` | the same, intent `'COMMENT'` |
| Its replay (`GET /api/lives/:id/replay?moderation=true`) | `LivesService.replay` | the viewer's gate skipped |

In that scope the read passes every term of a viewer's gate: outside the moderator's audience, hidden
by moderation, scheduled later, a block with the author, the "Entre etudiants" switch, comments
withheld from a grant-only reader, a viewer the broadcaster REMOVED from the live. Out of scope - a
BDE moderator of other spaces, a member without `MODERATE` - the read is the ordinary one, unchanged.
Every read the moderation opened past a term is logged as the expected event it is
(`[MODERATION_READ] <intent> post ... opened to ... as its moderator, past: ...`; the replay's
`[LIVE_REPLAY] ... MODERATION READ by ...`). The SQL visibility predicate has no admin door left
(`adminSeesAll` / `adminModerates` are deleted): the moderation read is `mayReadToModeratePost`, nothing else.

**PARTICIPATION IS UNCHANGED (2026-11-14).** Outside their own audience a moderator - admin or BDE -
reacts, comments, votes, reports and republishes as the reader they are: the 404 an ordinary reader
gets, since no write route asks the moderation read. The page tells the client so: `canParticipate`
and `canReport` are false for a post served by the moderation read (`participableIds`, asked for an
admin's page and for a BDE moderator's page holding a post they moderate), so the card is read-only
and `ReplayPane` asks the replay's moderation read exactly then - no client test of "is admin". The
moderation preview (`ModerationPostPreviewModal`) and "Voir le post" (`/posts/{id}`) ask the plain
`getPost`, so both work for a BDE moderator in scope as for an admin.

**What it hands out.** A replay's moderation read serves the page a viewer gets: the replay's KEY and
its segment list, which decrypt the replay until it is purged. The charter's first principle,
**1. "Vos messages sont à vous"** ([principes](../principes.md)), is why this is a regulator's
decision and not a widening a screen may take on its own.

Proved on the real scope predicate over PostgreSQL: `posts/post-openable.integration.spec.ts` (a BDE
moderator in scope opens a hidden post and one outside its audience and lists their comments; out of
scope and without `MODERATE`, the ordinary 404; outside its audience, refused a reaction, a comment
and a vote; a post scheduled later refused to them, opened by an open report and once published,
still opened to a platform admin; a hidden post in a reader's audience answers a non-moderator 403) and `lives/lives.integration.spec.ts` (the replay, removed and blocked moderators
included).

**Its cost, measured locally (2026-11-15, PostgreSQL 18, jit off, minimum of 9 runs, a throwaway
database of 3,000 users, 200 associations, ~6,200 memberships, 20,000 posts):** every by-id read and
comment page now runs the scope statement once, ~0.22 ms and 11 shared buffers, all index probes
(`posts_pkey`, `users_pkey`, `association_members ("userId")`); the visibility statement is
unchanged (~1.16 ms before and after). That figure is a published post's, which never runs the
open-report sub-select; for a post scheduled later it runs, and the same seed measured ~0.30 ms with
`content_reports` (500 rows) scanned sequentially. Not measured on dev or production.

#### A post that is not published yet takes no comment (owner, 2026-11-19)

*"On ne devrait pas pouvoir commenter un post programme."* `PostInteractionsService.addComment` refuses a
post that is not published yet, for EVERY writer including the post's own author: a typed
`409 Conflict` carrying `code: COMMENT_POST_NOT_PUBLISHED` (`comment-publication.ts`), never a message
to parse. **The decision is the database's and is taken under the row lock**: `writeComments`
(`comment-write.ts`, `requirePublished`) selects `PUBLISHED_SQL` (`publication-time.ts`, the feed's own
predicate `scheduledAt IS NULL OR scheduledAt <= NOW()`, on the DATABASE clock) in the same
`SELECT ... FOR UPDATE` that reads the comments, so a reschedule committed while an add waited is seen
by it (proven in `comment-write.integration.spec.ts`). There is no earlier app-clock check and no read
of `publishedAt`, which can be out of step with `scheduledAt`. Only the add is refused (a like, edit
or delete needs an existing comment, and none can exist under such a post). On the client a scheduled
card (the strip's prop, OR the post's own `scheduledAt` still ahead, so a deep link to the post page
too) draws no comment control or preview and opens no comment sheet, even when a notification tap
asks for one; a stale copy that still posts gets the 409 mapped to its own sentence
(`post_comment_not_published_refusal`, `publishFailure.ts`). The 2026-11-15 moderation read therefore
needs no case for comments under a scheduled post. Charter: principle 6 (kindness) and 7 (simplicity) -
the question disappears with its cause.

**Production count (read-only, 2026-11-20, about 15:45 UTC):** 0 posts have a `publishedAt` in the future,
so 0 comments sit under a not-yet-published post. Nothing needed repairing.

#### Decided by the owner (2026-11-04)

- **The place decides.** A student's comment under an institution's or another BDE's post, and a
  student's line in the chat of such a live, is judged by the post or live it sits in
  (`bdeModeratesCommentSql`, `bdeModeratesLiveSql`): no BDE moderates it, whoever wrote it - the
  platform admin does. The reading where the student's own BDE acts wherever the comment sits was
  weighed and turned down.

#### Decisions taken (2026-11-04, the lead, reversible)

- **A reply in a protected name does not shield what it answers.** A student's comment answered by an
  institution's (or another BDE's) reply is the BDE's to delete, judged by its post and its own
  publisher only. The first build refused it (the delete would have taken the reply), which made any
  thread untouchable through a single reply in a protected name.
- **A moderator's delete that meets a reply it does not moderate leaves a TOMBSTONE.** The delete takes
  the comment's descendants RECURSIVELY and judges each with the same rule (`planCommentRemoval`,
  `posts/comment-removal.ts`, used by both delete paths: `PostInteractionsService.deleteComment` and
  `ModerationService.deleteCommentById`). A node it may remove goes; one it may not stays; a removed
  node under which something stays is kept as a tombstone - its row kept, text, likes and media
  blanked, `removedByModeration: true` - so the protected reply keeps its context. The marker lives in
  the `posts.comments` jsonb, so no migration. It is served with no author and no right
  (`canEdit`/`canDelete` false) and drawn as one line, "Commentaire retiré par la modération"
  (`post_comment_removed_by_moderation`). A tombstone left with no reply is removed at once, on any
  later delete that empties it, and by account erasure when it scrubs the last reply under it
  (`scrubComments`, `internal/account-erasure.ts`).
- **A tombstone carries NO account, and no block hides it** (second review). It stores no `userId`
  (erasure has nothing to find in it), and both block filters exempt `removedByModeration` rows
  (`commentShownDespiteBlocks` in `posts/comment-page.ts`, the `shown` clause of `postSelectBody`).
  Hiding it from exactly the readers who blocked its real writer would answer "who wrote this
  anonymous comment" - the probe the anonymous exemption already refuses - and would cut the protected
  replies under it out of the page. A tombstone written before this rule still carries a `userId`; the
  exemption covers it all the same.
- **A tombstone takes no reply and no heart**: both are refused with a 409
  `COMMENT_REMOVED_BY_MODERATION` (`refuseRemovedByModeration`), worded on the client by
  `post_comment_removed_by_moderation_refusal`, so nothing new ever notifies the moderated writer.
- **A tombstone is not counted.** `commentCount` (the server's SQL and the client's
  `commentCountOf`) skips `removedByModeration` rows; a delete answers `countedOut`, the comments that
  left the count (removed live rows plus rows turned into tombstones), and the client moves the count
  by that.
- **Both delete paths release the media** of every removed row and of every row turned into a
  tombstone (`rowsReleasedBy`): the author's path through `PostMediaRetentionService.release`, the
  moderation route through `applyMediaRetentionClass` (the same call, `ModerationService` holding its
  own `HttpService` because `PostsModule` already imports `ModerationModule`).
- **The bell follows the thread** (`forgetCommentNotices`, `posts/comment-write.ts`): a notification
  whose `commentId` (migration 132) names a removed comment is deleted, one naming a tombstoned comment
  has its preview text blanked. Best effort: a failure logs `[NOTIFY]` at ERROR and the delete stands.
- **Every comment write holds the post row** (`writeComments`, `posts/comment-write.ts`): add, like,
  edit, the author's delete and the moderation delete each read `posts.comments` under
  `SELECT ... FOR UPDATE` in one transaction and write the array back in it. They were five
  read-modify-writes of one jsonb, so a reply racing a moderation delete could resurrect the removed
  comment or lose the reply. The entity column is `update: false`, so no other `save(post)` (a
  reaction, an edit of the post, a hide) can write a stale copy back either. Proved on a real
  PostgreSQL by `comment-write.integration.spec.ts` (two writers queued on one held lock, both orders).
- **The author's own delete keeps taking the whole thread**, as before: it is not moderation, and an
  author withdrawing a comment takes the replies under it, whoever wrote them. The owner confirmed it on
  2026-11-04: a reply in a protected name goes with the question it answers.
- **An app newer than its server** (a delete answered `{ ok: true }` alone) drops the comment and its
  whole subtree locally, as that server did, and logs `[VERSION-SKEW]` at warn. An app older than the
  tombstone drew one as an empty bubble, until floor `1.6.6` retired those builds -
  [legacy-compatibility](legacy-compatibility.md#entries-166-retires-or-unblocks-the-owners-raise-of-2026-11-08).

**The queue's comment branch at volume (measured 2026-11-04, scratch PostgreSQL 18).** 2,000 posts,
20,000 comments (200 threads of 50 with chained replies), 2,000 reports (1,000 on comments), one BDE
and 60 associations. The branch is UNCORRELATED - the comment ids of the posts in scope, hashed once
per query - so it is linear in the comments of the posts in scope and does not grow with the number
of reports. Its publisher half was first a correlated subplan re-run per association comment:
**2,644 ms** for the branch alone, 2,746 ms for a page of 50. Rewritten as an uncorrelated set (the
associations the moderator moderates, hashed once): **67-76 ms** for the branch and **~280 ms** for the
whole page (post branch 19 ms, user branch 2 ms; expanding every comment with no predicate costs
7 ms), with the same 949 comment rows in scope. A per-report correlated EXISTS was rejected: nothing
indexes a comment id inside the jsonb, so it would scan every post once per comment report.

**"Supprimer + muter" on a hidden post (1.7.1): drawn from the server's answer, mute first, a refusal stops.**
`GET /api/posts/hidden` stamps each row `canMuteAuthor` (`moderatedUserIds`, the rule of the report
queue's `canMuteReportedUser`), and the control exists only where it is `true` - an institution's
`MODERATE` holder may mute nobody and never sees it. The handler (`handleDeleteAndMute`) mutes first and
deletes only once the mute succeeded; a refusal is named by its CODE (`describeModerationRefusal`) and
the post stays, so the moderator is never told both happened when one did not. The old handler swallowed
the mute's 403 in a bare `catch {}` and deleted anyway
(`admin/moderation/page.deleteAndMute.svelte.test.ts`, `posts.service.can-manage.spec.ts`).

**A mute and a live withdrawal stay ONE platform-wide row (owner, 2026-11-02: "Laisser tel quel").**
A measure is about a person, not about a BDE: any BDE whose spaces hold that person may lift it or
rewrite its reason, whichever BDE took it, and the platform admin always may. Deliberate, not an
oversight - a second BDE seeing the same person is a second moderator of them. The withdrawn-broadcasters
list (`GET /api/lives/broadcasters/withdrawn`) applies the same predicate per row (`moderatedUserIds`), so a
BDE holder lists and lifts only the people of its own spaces; an institution holder lists none.

**What an out-of-scope moderator can infer, accepted (owner, 2026-11-02).** On an anonymous post a BDE
moderator outside its scope is served no pin and no unmask capability, so it can tell the post is not
in its scope - which says the author belongs to another BDE's spaces. This follows from the rule that
moderation goes to the author's BDE: serving the controls to the right BDE alone is what tells the
others they are not it.

### A moderator erases a bio (decision 16, 2026-11-30)

An offensive bio used to end in a mute, which leaves the text up. The platform admin and a BDE moderator
of one of the person's spaces may now EMPTY it ([moderation-authority](moderation-authority.md), decision 16:
erased, never rewritten).

- **The route** is core-service's, because `users.bio` is its column: `POST /api/users/:id/bio/erase`
  (`users/bio-erasure.controller.ts`), 204, body `{ reason }` (required) and NOTHING else. A `bio` or any other field is a
  400 `BIO_ERASURE_TAKES_NO_TEXT` (the route's own pipe, `dto/erase-bio.dto.ts`: the global pipe would strip it
  silently), so the route can never become a rewrite. The write is `UsersService.eraseBio`, one column-scoped
  `UPDATE ... SET bio = NULL`; an erased bio reads empty everywhere (`bio: null`), a deleted person is a 404, an
  already empty bio is not an error.
- **The platform admin** (`x-global-admin`) is global. **A BDE moderator is judged by social-service**, never by a
  copy of the predicate: core-service holds no association membership. `BioErasureService` posts
  `{ moderatorId }` to `POST /api/internal/moderation/users/:userId/may-moderate` with the internal secret
  (`internal/internal-moderation.controller.ts`), which runs `AssociationsService.assertModeratesUser`: the door
  (`isContentModerator`), then `mayModerateUser` (`bdeModeratesUserSql`), the predicate of the mute. A refusal is the
  mute's typed 403 (`MODERATOR_REQUIRED`, `MODERATION_OUT_OF_SCOPE`, `MODERATION_OUTSIDE_OWN_INSTITUTION`), forwarded
  untouched, so the one client wording (`describeModerationRefusal`) covers it. **A failure to ASK** (social-service
  down, a timeout, the secret refused, ANY answer but `200 { allowed: true }`, a 403 carrying no known moderation code - a bad secret or a proxy - which also logs at ERROR) is a typed 503 `BIO_ERASURE_SCOPE_UNAVAILABLE` and nothing is erased.
- **The reports queue.** A `user` report offers *Effacer la bio* beside the mutes, drawn from the same
  `canMuteReportedUser` the server serves (the reach of the two acts is the same, per the grid); the act then
  reviews the report. A failed erasure leaves it pending; an erasure that succeeded and a review that then failed says so ("bio effacée, signalement toujours ouvert"). The button is drawn on a pending report only. A post or a comment report does not offer it: the bio is a
  person's text, and the report to file is the person's.
- **Recorded and recoverable** (lead's decision, 2026-11-30, reversible; [principe 2](../principes.md), the essential
  is never lost): the erasure writes ONE row of `bio_erasures` (core-service migration 035) - the target, the actor,
  their role (`platform-admin` or `bde-moderator`), a REQUIRED reason and THE ERASED TEXT - in the SAME transaction as
  `bio = NULL` (`UsersService.eraseBio`, the user row read `FOR UPDATE`), so a wrongful erasure is put back by hand
  from the row and no record exists of an erasure that did not happen. A bio already empty writes nothing. The
  reason is mandatory in the DTO and asked by the queue's dialog. [The journal](#the-moderation-journal-decision-13)
  (1.8.6) adopts this row rather than adding a store. Logs carry the full ids and the role, never the text.
- **Retention** (lead, 2026-11-30, reversible: a fixed window, not a setting): the ERASED TEXT is kept 90 days, then
  blanked by `BioErasureRetentionService` (hourly, idempotent, `BIO_ERASED_TEXT_RETENTION_DAYS`); the accountability
  row (actor, role, reason, date) lives as long as the target's account and goes WITH it
  (`bio_erasures_target` in `erasure-policy.ts`), and the actor's id is blanked to `[deleted]` when the actor's
  account goes (`bio_erasures_actor`). It is a moderation record of the same category as reports
  ([register](compliance/register-of-processing.md), row C12, and the privacy policy, both updated). Nobody reads it
  in the app yet; the journal will show it to the moderator's peers.
- **Two writers, one stale editor**: the erasure takes the per-subject erasure lock and refuses (409
  `BIO_ERASURE_ACCOUNT_BEING_ERASED`) while the account is being erased, so it never records a row the erasure
  would miss. A profile editor opened BEFORE the erasure and saved AFTER it writes the old bio back through the
  person's OWN `PATCH /users/me`: that is the person's act on their own text, not a defect of the erasure, and the
  record shows the earlier erasure; the moderator erases again. Documented, not blocked.
- **The person may re-post a bio**: nothing blocks it. The record makes repeated abuse VISIBLE (several rows for one
  target), which is the lever; the person is told by [the notice](#the-person-is-told-of-an-erased-bio-decision-16-built-2026-12-06) (built 2026-12-06).
### The person is told of an erased bio (decision 16, built 2026-12-06)

Decision 16: *"the person is told (decision 14)"*. The notice is the SAME `moderation_notice` bell row as
[the others](#the-notice-of-a-moderation-act-decision-14-built-2026-12-06) - same type, same
`moderation` category (a person who switched it off is not told), same floor (`1.9.0`, so no older build is
sent a type it cannot draw), never a push - with `meta` `{ action: 'erased', subject: 'account', placeKind,
placeName, reason: null, note, openable: false, erasureId }`. `note` is the reason the moderator gave (the
erasure's reason is required free text, so it is never a code). `actorId` and `actorName` are `''`: the
sentence names the PLACE (`notif_moderation_erased_bio`), never the person. **The person READS the reason**, so
the erase dialog says so before the moderator confirms (`moderation_erase_bio_desc`, the shape of
`moderation_act_reason_desc`: which place acted and this reason, never who).

- **Consent is a fact of the act (`reasonShown`).** The dialog's new wording lives only in the new client: an older
  native build still says the reason is kept on record, and a core serving during the deploy window writes rows under
  that old wording. So `bio_erasures."reasonShown"` (default `false`) records whether the moderator was TOLD: the new
  dialog sends `reasonShown: true` (an optional boolean of `EraseBioDto`; every other field is still refused), and the
  notice carries the reason **only** for a row where it is true - otherwise the person is still told which place acted,
  with `note` null.
- **The place is captured at ACT time.** The scope question (`may-moderate`) answers
  `{ allowed: true, place }`: social-service reads the BDE of a space the person belongs to (`actingPlaceOfPersonAct`,
  the journal's backwards reading) at the moment the authority is proven; a platform admin's place is `platform`.
  core-service stores it on the `bio_erasures` row (`placeKind`, `placeName`) in the erasure's transaction. The
  telling, possibly retried days later, never re-resolves a membership that may have changed, and **no actor id
  travels to the notice** (the question is `{ erasureId, reason, place }`). A verdict with no readable place still
  permits (warn) and the notice then says "moderation".
- **Who writes it.** The erasure is core-service's and the notice social-service's, two databases, so the notice
  cannot join the erasure's transaction. After the commit, `BioErasureNoticeService` (core, not awaited by the
  moderator's request) asks `POST /api/internal/moderation/users/:userId/bio-erased`
  (`internal-moderation.controller.ts`, internal secret, like the scope question); social-service's
  `noticeBioErased` (`moderation/moderation-notice.ts`) writes the row. A person with no `users` row, or whose
  category is off, answers `skipped` (`users` is the one table core-service writes at every sign-in, so a missing row is
  an account that is gone, logged at `log`). An erasure by the person themselves (actor = target) is closed in core without
  asking.
- **Idempotent from the schema.** social migration `200` is a partial UNIQUE index on
  `(meta->>'erasureId')` for `moderation_notice` rows (none of the existing rows carries one), and the insert is
  `ON CONFLICT DO NOTHING`: a retry after a lost answer, or two at once in separate transactions (the loser waits for
  the winner's commit), write one row and the second answers `already`. No application lock. The index is migration-only (TypeORM cannot declare an expression key with a WHERE clause), like `UQ_moderation_journal_read`.
- **Retried from `bio_erasures."toldAt"`** (core migration `042`, additive: `toldAt`, `placeKind`, `placeName`,
  `attempts`, `lastTriedAt` and a partial index on the owed rows). NULL = owed; set only once social-service
  answered `told`, `already` or `skipped`. `tellPending` runs right after each erasure (for that person) and hourly
  at boot and on the retention sweep's timer shape (every owed row, 100 at a time, **the least recently tried
  first**, so a row that can never succeed cannot starve newer ones). A 5xx, a 404 (the route is not deployed yet: deploy skew) or a transport failure is a `warn`, counted
  in `attempts`, and the row stays owed; **a 400, 401 or 403 is social-service refusing the question - a contract break, ERROR at
  once**; any row still owed after 5 attempts is an ERROR; an answer that is no verdict (or a 2xx that is not 200) is
  an ERROR. One failing row never stops the others, and nothing here fails an erasure.
- **Backfill: every row existing when 042 applies is marked told.** Those erasures were made under a dialog that
  said the reason was only kept on record; their authors never agreed to the person reading it. The migration runs once
  per estate (the ledger), so "every row now" is deterministic; rows written afterwards start owed.
- **Proof.** `bio-erasure-notice.spec.ts` (core: one ask keyed on the row id with the captured place and no actor id
  in the body or any log line, none once told, a self-erasure closed unasked, a 5xx owed and counted, a 4xx an ERROR,
  escalation, a non-verdict or non-200 2xx an ERROR, least-recently-tried first, one row failing not stopping the
  others); `bio-erasure.spec.ts` and `users.service.spec.ts` (the place captured and stored with the act, an
  erasure asks for its person's notice, none when nothing was erased); `internal-moderation.controller.spec.ts`;
  `bde-moderation.integration.spec.ts` on PostgreSQL (the place read at act time, one row naming the BDE or the
  platform and the reason, a retry writing nothing, **two real sessions in separate transactions on a fresh erasure:
  one `told`, one `already`, one row**, no actor string in the stored row, no place captured gives the neutral kind
  without an error log, no account or a category off skipped); client: `notice.test.ts`,
  `NotificationRow.svelte.test.ts` (the bio sentence and its reason draw, inert) and
  `ModerationEraseBioDialog.svelte.test.ts` (the dialog says the person is told) and `moderationRefusal.test.ts` (the call sends `reasonShown: true`); a row with `reasonShown` false goes out with no reason (`bio-erasure-notice.spec.ts`). The phone reading is
  The phone reading PASSED on the Mi 9T, alpha.6.
- **Old clients.** The type is gated by the same `moderation_notice` floor, `1.9.0`. A `1.9.0` alpha built
  before this change reads `action: 'erased'` as an unknown pair and draws the neutral sentence (`readModerationNoticeMeta`
  refuses it and logs) rather than a guess.

- **Only the bio**: the name, the cursus and the posts are MiConnect's, rewritten at every sign-in, and are not
  covered. The mute's own guard (`ModerationController.assertModeratesUser`) delegates to the same
  `AssociationsService.assertModeratesUser`: one answer for the mute and the erasure.

### Anonymous posts - the fourth control that predicate now gates

A personal post (never an association one - the two are mutually exclusive, and an association
post already withholds its writer from everyone but its moderators and the writer, by the same rule)
can be marked `anonymous` at
creation - one option in the same "who is publishing" identity picker as the personal profile and
each managed association, open to every user rather than gated to association admins.
`PostsService.viewerSeesWriter` (via `withholdWriterUnlessSeen`, the one writer rule, the same for
an association's post since 2026-11-17 - [moderation-authority](moderation-authority.md), decision 11)
strips `authorId` from the response for every viewer
**except** a moderator of THAT post (the platform admin, or since 2026-11-02 a BDE whose governed
spaces hold it), or the post's own author (2026-09-17: a moderator
must be able to tell WHO published an anonymous post, and so must the author looking at their own
post - not just THAT it exists). `canUnmaskAnonymous` (same shape as `canPin`) is drawn from the
moderator tier only, never from self-authorship. `PATCH /posts/:postId/unmask` (`PostsController`,
guarded by `assertModeratesPost` - `mayModeratePost`, the scoped predicate hide and unhide use;
`assertContentModerator` now guards only `GET /posts/hidden`) clears the flag,
one-directional: an author who did not choose anonymity at creation has no route back into it
later, and the flag is otherwise immutable on edit - like `associationId` already is.

On the client, an anonymous post is named "Anonyme" with the mask for EVERY reader, and what
`authorId` decides is one more line. Absent (a regular reader): "Anonyme", nothing more. Present
(moderator, admin, or self): "Anonyme" stays the name, big, and the real author follows SMALL under
it, linking the profile (`RevealedAuthorLine`; user, 2026-10-24 - it replaced the 2026-09-17 shape,
the real name and photo with an "Anonyme" badge beside the time). The same holds for an anonymous
COMMENT: `serveComment` sends its `userId` to the writer, a moderator of THAT post and of
the comment's publisher (`seesAccount`, `posts/comment-identity.ts`) and a platform admin only, the
comment stores no name, so the client resolves the name from that id
(`commentRevealedAuthorId`). The client never decides who may see an author; it draws what the
server sent ([posts](frontend/modules/posts.md#who-wrote-it-anonyme-big-the-real-author-small-2026-10-24)).

**`mustHideAnonymousAuthor` (now `viewerSeesWriter`) was never wrong; the two feed queries never asked it the real
question (2026-09-18, reported by a user who posted "test" anonymously and read their own name
off a second account's feed).** `listPosts`'s shared `selectBody` and `searchPosts`'s own copy
both named `posts."authorId"` but never `posts.anonymous`, so every raw row arrived with
`anonymous: undefined` and the predicate's first line, `if (!post.anonymous) return false`, read
that as "not anonymous" for every post, moderator tier or not. `getById` (single-post view) loads
the full TypeORM entity and was never affected - only the two feed-producing paths anyone actually
browses. Fixed by adding the column to both queries;
`posts.service.anonymous-list.spec.ts` asserts on the SQL text itself, because a unit test
building its own `{ anonymous: true }` fixture and calling `shapeListRow` directly would have
passed every day this shipped.

**A NOTIFICATION HAS NO READ-TIME MASK AT ALL, SO THE SAME BUG'S SECOND HALF LIVED AT WRITE
TIME (2026-09-18, same user).** `PostNotification.actorName` is denormalized onto the row when it
is created (its own docblock says so) and `getNotifications` returns the stored rows verbatim -
there is no per-viewer shaping step for a notification the way `shapeListRow` gives a post one.
Two write paths never checked `anonymous` before resolving and storing the real identity:

- **A mention.** `createPost` resolved `actorName` and wrote `actorId` unconditionally for every
  `@mentioned` recipient. Fixed by masking both to `ANONYMOUS_NOTIFICATION_ACTOR_ID` (an empty
  string - what `Avatar.svelte` already reads as "no user to look up", so the client needed no
  change) and `ANONYMOUS_NOTIFICATION_ACTOR_NAME` (`'Anonyme'`) before calling
  `createNotification`, exported from `post-notifications.service.ts` so both call sites share
  one pair of constants. A mention's recipient is not a leak the way the second path is - see
  below - so masking the actor is the whole fix here.
- **"Someone you follow published" (`PostAnnounceScheduler.announcePersonalPost`).** THIS ONE IS
  NOT MASKED, IT IS SKIPPED ENTIRELY, and the difference matters: `announcePersonalPost` exists
  only because its recipient follows a small, known set of people, so even a perfectly masked
  "someone you follow just posted anonymously" notification still narrows the author down to that
  set - the leak is the recipient's membership in `user_follows`, not the name on the row, and no
  amount of masking removes it. `listPosts`'s `feed: 'followed'` branch has the identical shape
  for the identical reason: appearing in that feed at all already says "authored by someone you
  follow", so its `WHERE` clause now excludes `posts.anonymous` from the authored-by-a-followed-
  user arm rather than relying on `shapeListRow` to hide the name once the row is already there.

---

## Blocking

### What a block does, exhaustively

- The two accounts stop finding each other in **target pickers**: `GET /api/users/search`, which
  feeds the New chat modal, the salon invitation field and the mention autocomplete.
- Neither can open a **1-to-1** with the other.
- Neither can **add the other to a group**.
- Neither can **invite the other into a private salon** - inside a shared community included.
- The two **follows** are severed, in both directions.
- Neither can **call** the other, in an existing conversation included: a call is a new ring, not
  the existing conversation (`initiate`, `ring` and `room-token` answer `403 USER_BLOCKED`,
  [calls](frontend/modules/calls-p2p-flow.md#the-build-switches-frontendsrclibfeaturests-pinned-by-featurestestts)).
- Neither sees, watches, reports nor is notified of the other's **live** (the list, the key and the
  manifest answer `404`, the push skips them; [lives](services/lives.md#who-may-watch-the-rule-of-a-post)).
- Neither is shown the other's **personal posts**, nor their **comments** under anybody's post -
  in the feed, in search, by id, and under an agenda event. **An association post and an anonymous
  post are exempt**, and the section below is why.
- Neither can **react to, comment on, like a comment of or report** a personal post of the other,
  and neither is **notified of a mention** by the other, on any post: a write or a notification
  follows the read's predicate ([posts](frontend/modules/posts.md#a-write-or-a-notification-follows-the-reads-predicate-2026-11-02)).
- Neither can **set the other's nickname** in a conversation they share ("Modifier les pseudos"): a
  community refuses it at the server (`403 USER_BLOCKED`); in a group the setter's client asks first,
  and the target's own devices do not show a nickname of themselves set by someone they stand in a
  block with ([chat](frontend/modules/chat-new-conversations.md)).

### What a block does not do

Existing conversations, existing groups and community membership are untouched.
The directory (`GET /api/users/directory`) still lists both - it is a browsing view with promo and
cursus filters, not a target picker, and punching a hole in it would make a block visible in a
screen that has nothing to do with it. Invitation **links** are out of scope: a block stops somebody
from pushing you somewhere, not from you walking in.

**Presence is not hidden by a block** (WP-PRESENCE, 2026-10-18). Its audience is "shares a live
conversation or a community with you" ([chat-gateway](services/chat-gateway-presence.md#who-may-see-whose-presence)),
and a block ends neither, for the reason in the first paragraph above. So a blocked person who still
shares a conversation or a community with you still sees your dot, and you theirs. The audience
check reads only membership tables and never `user_blocks`: honouring a block there would mean the
gateway asking a third service, and would make the block observable from the dot going dark.

The blocked person is never notified. No administrator sees anything. They can, since posts started
being hidden, NOTICE that one reader stopped seeing them - that is what a symmetric hide costs, and
it was taken knowingly (2026-09-25): "not notified" is about the platform telling them, and the
alternative was a block that does not do the one thing people expect of it.

### Hiding a post must not become a way to ASK WHO WROTE IT

`PostsService.blockedAuthorSql` filters on `authorId`, so it covers **only a post whose author the
viewer could already read**. An association post hides its publisher from everyone unconditionally,
an anonymous one from everyone but a moderator - and filtering either on authorship would answer
exactly the question those masks exist to refuse:

> block a suspect, watch whether the anonymous post leaves your feed, unblock.

Nobody is notified of a block, no administrator sees one, and lifting it costs a click, so that
probe is free, silent and repeatable - a dichotomy over the 200-row cap names the author of any
anonymous post in a handful of rounds. The exemption is the feature, not a gap in it. `listPosts`'s
`followed` arm already excludes anonymous posts for the neighbouring reason: **presence in a feed is
itself an answer about authorship**, which is also why that arm EXCLUDES rather than masks.

An ordinary comment carries its author's name, so it is filtered on its author. **Since 2026-10-21 a
comment can be anonymous or written as an association, and those two are EXEMPT for the reason a post
is** - filtering one on `userId` would make a block a probe of who wrote it. The SQL (`postSelectBody`,
window and count), `getById` and `pageComments` all apply it. The identity rules themselves are in
[posts](frontend/modules/posts.md#comment-sheet-rework-2026-10-21).

### Where the hide is applied, and why not in JS

| Path | What it does |
| --- | --- |
| `listPosts` (4 feed arms) | the clause in the `WHERE`, never on the page after `LIMIT` - filtering a rendered page would hand back short pages |
| `searchPosts` | same clause |
| `getById` | `404`, not `403` - the refusal never says a block caused it. **Whoever moderates the post passes** (`mayReadToModeratePost`, handed to the gate as `allowHidden`: [the moderation read](#the-moderation-read-of-a-post-its-comments-and-its-replay-owner-2026-11-15)), so a reported post never 404s for the moderator who has to read it |
| `findPostLinkedToCalendarEvent` | same card, same clause |

The **comment window and the comment count are both filtered in SQL**, in `postSelectBody`. They
answer two different questions - the window is the last 20 rows, the count is the TOTAL - so a JS
filter could only correct the window and would leave the count promising comments the viewer is
never going to be shown. The `associations` feed gets the comment half only: every row there is an
association post, which the author clause exempts by construction.

Replies to a hidden comment are not re-parented. A reply whose parent is absent renders nowhere,
which is already what the 20-row window does to an older thread - one behaviour, not two.

### The cache, which is the part that made it look broken

The feed is cached per reader for 30 s, so nothing about a block reached the feed until the TTL ran
out: block somebody, open the feed, their posts are still there. Core-service now calls
`POST internal/posts/list-cache/invalidate` on block **and on unblock** - the second is why it is
its own route rather than a line inside `severFollowsBetween`, which does not run when a block is
lifted. Best-effort and logged, like the follow severing beside it: the block is already durable,
and a stale page for the rest of one TTL is the whole cost of a failure.

### Found while wiring it: search served what every feed refused

`searchPosts` carried **none** of the feed's exclusions - not the moderation hide, not the
store-review service account. A post auto-hidden by the report threshold, which `listPosts` drops
from every feed, was reachable by anyone who typed a word of it. A search result renders the same
card as a feed row, so it owes the same exclusions; `hiddenFilterSql` and `serviceAccountFilterSql`
are now one implementation each, shared by both. The promo cutoff is still absent from search - it
is a relevance limit rather than a confidentiality one (`promo-visibility.ts`), and it is left
alone deliberately.

### Symmetric by construction

The row records who blocked whom, because only the blocker may lift it. **Every consumer reads it
symmetrically**, asking whether a row exists between two accounts in either direction:

- hiding only the blocked party would leave them able to keep finding the blocker;
- hiding only the blocker would let the blocker re-open a conversation they closed, which turns
  "block" into a one-way channel rather than a closed door.

### Where it lives, and where it is enforced

`user_blocks` is owned by **core-service** (migration `007_user_blocks.sql`), which serves the three
routes that manage it. It is **read directly out of `auth_db`** by the two services that must refuse
a mutation - the same way this repo already reads `users` from social-service a dozen times over. An
internal HTTP hop on the critical path of every group creation would buy a boundary and cost a round
trip.

**Hiding somebody from a search enforces nothing** - a known uuid is enough to open a conversation.
The read-time hide above is no different, and is not trying to be: it does not enforce anything, it
stops putting a person in front of somebody who asked not to see them. Enforcement sits at the
mutations:

| Refusal | Service | Answer |
| --- | --- | --- |
| `POST /mls/groups/:groupId/members` | chat-delivery | `403 { code: 'USER_BLOCKED' }` |
| `POST /api/channels/:channelId/members/invite` | social-service | `403 { code: 'USER_BLOCKED' }` |
| `POST /api/calls/initiate`, `POST /api/calls/ring`, `GET /api/calls/room-token` | chat-delivery | `403 { code: 'USER_BLOCKED' }` |

`addGroupMember` is the choke point for **both** paths a block closes. Without a `GroupMember` row
the target's devices never receive a pending membership, so no Welcome is ever built for them. Since
ADM-3 (2026-10-25) the roster row of a new person is written by the accepted commit alone
(`enrolAdmittedPeople`), which refuses a person a block stands between and the committer
(`NOT_ENROLLED reason=blocked`); the route keeps its block check and answers it first. It is
scoped to adding a **new** member: an existing member's later devices enter through `registerDevice`,
which fans that user's existing groups out on its own and never comes through here - so healing a
shared group keeps working across a block, which is the intent.

The message is neutral in both cases: it says the person cannot be added, never who blocked whom.
The `code` is what a client branches on.

### Asked before, not discovered after

`GET /api/users/:otherUserId/block-status` answers `{ blocked }` for the caller and one other
account. Both creation paths call it (`startNewConversation`, `processBulkAddition` in
`frontend/src/lib/utils/chat/groupCreation.ts`) **before** any MLS work.

The server refusals above are authoritative, but reaching one means the group has already been
minted and the Welcomes already delivered - a conversation half built on both sides. **Never learn by
failing what a fact could have told you.** A failure to *ask* is not an answer either: the 1-to-1
path stops and says so rather than proceeding as though nobody had blocked anybody. On a group
invitation naming several people, only the unreachable ones are dropped - one block must not cancel
an invitation naming four others.

`registerMember` keeps its historical tolerance for every other non-2xx, but no longer in silence:
`f` resolves rather than throwing on a bad status, so an HTTP failure was swallowed there without so
much as a line.

### API

| Method | Route | Answers |
| --- | --- | --- |
| GET | `/api/users/me/blocks` | the people the caller blocked, with display names |
| POST | `/api/users/me/blocks` | `{ userId }` - idempotent |
| DELETE | `/api/users/me/blocks/:blockedId` | lifts it; only the blocker can |
| GET | `/api/users/:otherUserId/block-status` | `{ blocked }`, symmetric |

The list carries display names because **a blocked person is hidden from search**: without them the
unblock screen would be a column of uuids nobody can act on, and there would be no way to reach the
profile that offers the control.

Cap: 200 blocks per account. Not a product rule - it bounds the table and, more to the point, the
`NOT IN` list handed to every user search.

### Surfaces

| Where | What |
| --- | --- |
| `/profile/[id]` | **Signaler** and **Bloquer** / **Débloquer**, two separate controls |
| `/settings` | **Personnes bloquées** - the list, and the only place a block is lifted |

### Account deletion

`deleteUser` (core-service) sweeps `user_blocks` in both directions before deleting the user row - a
block row naming a deleted account would keep hiding a live person from the search of somebody who
no longer exists. Reports **about** that account as a person are deleted by social-service's
`internal/users/:userId` handler: their subject is gone. Reports about their *content* are left
alone and anonymised on the reporter side, like every other one.
