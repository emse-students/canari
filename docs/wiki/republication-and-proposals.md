# Republication and proposals (D38, D38b, the repost audience)

**Purpose.** How a post widens its audience by being republished by an association, list or institution,
through ONE generic proposals mechanism (also used by co-organisation, [co-organisation](co-organisation.md)).
Member reposts to one's own followers are [follows](follows-and-member-reposts.md).

## Where it lives

social-service: `proposals/` (`ProposalsService`, `ProposalKindHandler`, `UserProposalKindHandler`),
`posts/republications.service.ts` (the `repost` kind), `posts/personal-republications.service.ts`
(`repost-personal`), `posts/republication-sql.ts`; migrations `073_republications.sql`, `074_coorganise.sql`,
`096_personal_republication_requests.sql`, `196` (`post_told`). Frontend `RepublishDialog`, `/notifications/requests`.

## How it works today

- **Tables.** `post_republications(postId, associationId, republishedBy, republishedAt)` (both foreign keys
  `ON DELETE CASCADE`); `postVisibleToUserSql` gains ONE disjunct: a republishing association visible to the
  reader by the association predicate itself (adding a disjunct is MONOTONE, and the notification relies on
  it). `proposals(kind, subjectId, fromAssociationId, toAssociationId | toUserId, status, ...)` is GENERIC:
  `kind` is CHECK-listed (`repost`, `coorganise`, `repost-personal`), status `pending -> accepted | refused |
  withdrawn` with a CHECK tying `decidedAt`/`decidedBy`. A unique partial index on `(kind, subjectId,
  toAssociationId) WHERE status <> 'withdrawn'` makes a proposal idempotent (second one 409) and a REFUSAL IS
  RECORDED (the same post cannot be proposed there again). An `AFTER DELETE` trigger on `posts` removes its
  `repost` and `repost-personal` proposals; `subjectId` carries no foreign key.
- **The mechanism.** A kind registers a handler declaring sender and acceptor flags, resolving the sending
  association, and providing `apply` (INSIDE the decision transaction), `announce`, `describe(ids, viewerId)`. A
  decision is a conditional `UPDATE ... WHERE status = 'pending'`, so the loser of two deciders gets a 409.
  Routes: `GET /api/associations/:id/proposals` (`{incoming, outgoing}`, pending only, 403 without the flag),
  `POST /api/associations/proposals/:id/accept|refuse|withdraw`. The queue is the "Propositions" tab of
  `/associations/<slug>/edit` (section key still `republications`, which older notifications link to). Its
  notification's `postId` carries the RECEIVING association's id; its push carries no `postId`.
- **Republishing an association's post** (both flags `POST_AS_ASSO`): `POST /api/posts/:id/republications`
  republishes AT ONCE (needs the flag in the republishing association; the post must be visible to the actor
  as an ORDINARY READER, a platform admin included: a republication is participation);
  `POST /api/posts/:id/republication-proposals` PROPOSES to another association (needs the post's own
  association's flag; acceptors notified `repost_proposed`); `DELETE /api/posts/:id/republications/:associationId`
  withdraws. Refused: a personal post (400), the post's own association (400), a non-allowlisted type
  (`REPUBLISHING_ASSOCIATION_TYPES` = association, institution; a list does not republish), a hidden,
  scheduled or expired post (404), a muted actor.
- **Pending proposals** notify the acceptors and queue on the association's management page with NO expiry (no
  clock decides a refusal); the sender may withdraw. Republishing a post one's association already sees is
  immediate by those who may publish in its name; only a proposal to ANOTHER association needs acceptance by
  those who may publish in the receiver's name (no new grant).
- **The card.** `republishedBy` (oldest first) draws "Republie par X +N" on the time line (post and reel overlay
  alike, `republishedByText`; the reader who reposted reads "vous" first). `canRepublish`,
  `canProposeRepublication`, `canUnrepublishAs` are server answers that draw the menu.
- **Removal.** Hiding a post (moderation, manual or automatic) deletes its republications and pending
  proposals in the same transaction; deleting cascades through the foreign key and trigger.
- **An archived carrier carries nothing**: `republicationReachesUserSql`, `NEWLY_REACHED_BY_REPUBLICATION_SQL`,
  `countedRepublicationsSql` and `republishersOf` skip an archived association; un-archiving restores them.

## A personal post, republished with its author's consent (D38b)

- **The decision.** An association (any kind: association, list, institution, an allowlist
  `PERSONAL_REPUBLISHING_ASSOCIATION_TYPES`, so a kind added later is refused with
  `REPOST_PERSONAL_ASSOCIATION_TYPE` until listed) PROPOSES and the AUTHOR consents; nothing is visible before
  they accept. Only `POST_AS_ASSO` holders may ask. The author may withdraw at any time, and so may the
  association.
- **Shape.** `proposals` addresses EITHER an association or a user (`toUserId`; CHECKs
  `CHK_proposals_one_target`, `CHK_proposals_user_target_kind`; `UQ_proposals_subject_from_user_target`: one
  standing request per (post, proposing association), a refusal stands, a withdrawal frees the place).
  Routes: `POST /api/posts/:id/republication-requests {associationId}`, `GET /api/posts/me/republication-requests`
  (and `/count`), the generic accept/refuse/withdraw (the recipient alone decides, no administrator stands in),
  `DELETE /api/posts/:id/republications/:associationId` (the author may withdraw ANY republication of their
  post).
- **Refusals in order, each a typed `REPOST_PERSONAL_*` code**: absent/hidden/scheduled/expired 404; a post the
  proposer does not see WITHOUT a read grant 404 (confirms nothing); an association post 400; an anonymous post
  400 (it would tie the post back to its author); unlisted or archived kind 400; a block either way 403; already
  carried 409; a standing request 409; the caps 409 (STATE, not a clock: at most 20 pending per author and 10
  per association, counted under `pg_advisory_xact_lock`); a muted proposer refused at the route
  (`assertNotMuted`) and a muted AUTHOR cannot accept (403; `REPOST_PERSONAL_AUTHOR_MUTED` in `apply`) because
  accepting widens what they published.
- **Visibility.** The personal branch gains `republicationReachesUserSql`; read grants never reach it. A
  republication keeps its carrier's CURRENT audience: who sees the post follows the carrier's rules and
  membership live, never a snapshot; the author's remedy is to withdraw.
- **No second hop.** A reader who sees a personal post only THROUGH a carrier may not member-repost it
  (`REPOSTER_FIRST_HAND`, `FIRST_HAND` drop the republication disjunct for personal posts), so the post reaches
  no further than the audience the author accepted.
- **Who is told.** The AUTHOR gets `repost_personal_requested` in-app and as a push (`contentKey`
  `social_repost_personal_requested`, composed on the device; tap `fr.emse.canari://republication-requests`
  opens `/notifications/requests`); the request is announced only the FIRST time for a (post, association)
  pair (state from the earlier `proposals` row, never a clock; a withdrawal deletes the author's bell row, so
  ask/withdraw/ask cannot ring twice); the type is in `MUTABLE_PUSH_TYPES`. On acceptance the newly reached
  readers are told ONCE under the post lock (`newlyReachedByPersonalRepublicationSql`: carrier readers who could
  not see it, minus blocks with the author, minus the author's followers before the first announce). The
  PROPOSER gets `repost_personal_accepted` / `_refused` in-app, no push.
- **What an officer sees of a request it sent.** The association queue describes a `repost-personal` request
  only to a viewer who sees the post (no read grant, no admin reach); to another `POST_AS_ASSO` holder
  `subjectId`, `subject`, `toUser` are null ("a request to an author"). A withdrawal answers `{id, status}`.
- **An asker who no longer speaks.** `senderSpeaksSql`: holds `POST_AS_ASSO` in the association and is not
  muted. A request whose asker stopped speaking is not shown in the inbox or counted in either cap, is voided
  when accepted (409 `PROPOSAL_SENDER_GONE`), when the same association asks again, and at once by the asker's
  erasure (`proposals_voided`). Voided means `withdrawn` with `decidedBy` = `[voided]` (`PROPOSAL_VOIDED_BY`),
  naming neither person, bell row deleted. A flag change does NOT void at that moment (many writers); the
  predicate makes it inert.
- **Withdrawal.** The author's withdrawal deletes the row and records `refused` (it stands, the association
  cannot ask again); the association's records `withdrawn` (it may ask again). Hiding the post deletes its
  republications and PENDING requests; the author's erasure deletes requests addressed to them; the
  proposer's erasure voids their PENDING ones (decided ones keep the record with `proposedBy` anonymised).
- **An institution's request shows its audience, and the author consents to what they were shown.**
  For an INSTITUTION's request the inbox carries `details.institutionAudience` (`institutionAudiencesOf`,
  read from CURRENT state, never named after the School): `everyone` (a `(NULL, NULL)` rule), `spaces` (the
  rules), `staffMembers` (a member who is staff of a campus, `isCampusStaffSql`); the screen
  (`institutionAudienceWarning`, `posts/republication.ts`) says "tout le monde" plainly, otherwise the spaces
  or that it addresses none, ALWAYS that its members see the post too, and the staff side when staff belong to
  it. Any other kind carries `null`. The warning carries a `fingerprint` (`audienceFingerprint`); the
  acceptance sends it back (`POST /api/proposals/:id/accept {audienceFingerprint}`) and the server recomputes
  it inside the acceptance's transaction after its locks (`assertConsentCurrent`): a mismatch or none for an
  institution is a 409 `REPOST_PERSONAL_AUDIENCE_CHANGED`, nothing decided, the client re-reads and the author
  answers again. No fallback accepts without a fingerprint (floor `1.6.6` retired the old-build case,
  [legacy-compatibility](legacy-compatibility.md#entries-166-retires-or-unblocks-the-owners-raise-of-2026-11-08)).
- **The author republishes their own post as an association.** The same route, when the recipient resolved IS
  the caller: the author's ask is the consent, so `proposeToUser` calls the handler's `apply` in the SAME
  transaction and answers `{status: 'applied', subjectId, fromAssociationId, settledProposalId}`; no proposal
  row is stored (a stored row would let the author's own later withdrawal, recorded `refused`, forbid
  republishing again). Every other check still holds (404, 400 codes, 409 `REPOST_PERSONAL_ALREADY_REPUBLISHED`,
  the flag 403, the muted author); the block with oneself and the two caps do not apply (nothing waits). Newly
  reached readers get the D38 announce; the author is told nothing of their own act; a request of the SAME
  association still waiting on the author is settled `accepted` (`settleByRecipient`) and its asker gets
  `repost_personal_accepted`. `republishedBy` is the author; withdrawal is unchanged. The card entry reads
  "Republier en tant que..." in `own` mode (a label, never a gate; the author's carriers are removed from the
  choices).
- **The client**: "Demander a republier" (`canRequestRepublication`) opens `RepublishDialog` in `request` mode
  over the reader's HELD `POST_AS_ASSO` associations of a listed kind (`personalRequestCandidates`);
  `republishCandidates`/`proposalCandidates` also offer a list; "Demande envoyee au nom de X" and "Annuler la
  demande" on the card; the inbox is `/notifications/requests`.
- **Not built** (backlog): an expiry of a pending request, a per-author opt-out of being asked, a list of the
  readers reached.

## The bell follows the post

`bellRowShownSql` re-checks visibility for every POST-BOUND row type (`POST_BOUND_NOTIFICATION_TYPES`: reposts,
republications, announces, mentions, comments, replies, reactions, `repost_personal_*`), so a withdrawn
republication, a member who left or an archived carrier takes the row out of the bell at the next read (nothing
deleted); rows naming something else are re-asked against that (`BELL_ROW_GATE`: an event by
`eventVisibleToViewerSql`, a booking by the listing's predicate, a proposal or officer's notice by the role that
made its reader a recipient; [posts](frontend/modules/posts.md#the-bell-re-checks-what-a-row-points-at-audit-of-2026-11-14)).
A push already delivered cannot be recalled. A mention is held to the read's gate when written
(`mentionRecipientsOf`).

## The repost audience: at most one announce-family notice per person per post

An ENTITY post's repost tells the republisher's readers whom NOTHING has told about the post (the newly
reached AND readers who already saw it but were not told), minus the post's author and the reposting member,
and tells each **at most once across the announcement and every repost** (the "announce family":
`association_post` and `association_repost`; trends, mentions, comments and member reposts have their own
rules). Charter principle 3 (attention is not for sale) is why the cap exists: three associations reposting
one post ring a member once, not three times; principle 2 holds, the post stays in the feed whatever is rung.
A PERSONAL post (D38b) keeps "readers who see it for the first time".

- **The ledger `post_told`** (migration 196): one row per (post, recipient), primary key `(postId, recipientId)`,
  cascade on the post, erased with the account; `via` is `announce`, `repost` or `backfill`. It is NOT an
  extension of `member_repost_notices`, whose meaning ("told through a MEMBER repost", leaving first-hand
  readers unrecorded) the member repost depends on. Not the bell rows either: they are purged after 90 days and
  deleted by other paths, so "no row" is not "never told".
- **One statement, one claim.** `NOTIFY_ON_ASSOCIATION_REPOST_SQL` is `INSERT INTO post_told ... SELECT
  <audience> ON CONFLICT DO NOTHING RETURNING "recipientId"`: the ledger row IS the claim, so a reader goes to
  exactly one caller. It runs under the post's `FOR UPDATE` lock held for that statement only; the bell rows
  (`createNotificationRows`) and push (`pushNotice`) are written AFTER the commit from what RETURNING answered.
  The audience is the carrier's readers the "Entre etudiants" and institution gates admit, minus the author,
  the reposter, and readers the ledger or `member_repost_notices` holds.
- **The announce window.** The sweep (`PostAnnounceScheduler`) stamps `feedNotifiedAt` and records every
  recipient in `post_told` (`via = 'announce'`, `ANNOUNCE_ENTITY_RECIPIENTS_RECORDING_REPOSTS_SQL`) in the SAME
  transaction as the stamp: a repost either sees the stamp and so the complete ledger, or sees the post
  unannounced, tells nobody and the sweep tells those readers itself. A post announced before migration 196
  has no `announce` row, so a repost of it tells only the newly reached (the bell rows of the last 90 days
  were backfilled as `backfill`); a post whose announcement reached nobody has none either (late joiners not
  told: the conservative side).
- **Loss over repetition.** The ledger says "do not ring again", never "was rung": a crash between commit and
  bell rows loses the notice (at-most-once, deliberate) and is logged at `error` with the count.
- **Blocks: none**, as the announcement has none: an entity post speaks as its association and the member who
  published or reposted it is never shown ([moderation-authority](moderation-authority.md), decision 11), so
  withholding on a block would tell the blocked person who the member is. A MUTE and the `posts` category are
  the push's (bell written, push withheld). Text: "X a relaye une publication".
- **Locking.** An already announced entity post takes only `FOR KEY SHARE` (after an unlocked read of the
  stamp); a personal post or one not announced yet takes `FOR UPDATE` and reads the stamp under it. BOTH hide
  writers (`ModerationService` auto-hide, `PostsService.moderatePostFlag`) take the post `FOR UPDATE` before the
  flag UPDATE, so the hide waits for the repost's commit and its republication delete sees the row; the hidden
  flag is read under the repost's lock (a post hidden before is a 404); a double click is a 409 before the
  audience statement.

## Lock order (every decision, ask, hide, delete, erasure)

**The associations (`FOR KEY SHARE`), then the subject, then the proposal**, because any other order was seen to
deadlock (`40P01`) under two connections. `ProposalsService.lockInOrder` takes it for every decision of every
kind; the handler's `lockSubject` is `lockPostRow` (the post `FOR UPDATE`) for republications and the event row
`FOR NO KEY UPDATE` for `coorganise` ([co-organisation](co-organisation.md)).

| Writer | 1. association | 2. subject | 3. proposal |
| --- | --- | --- | --- |
| a decision or an ask (`lockInOrder`) | `FOR KEY SHARE`, from and to | the post `FOR UPDATE` (event row for `coorganise`) | the conditional `UPDATE` |
| a moderation hide, a post delete | - | the post | its pending proposals |
| a republication withdrawal (`unrepublish`) | - | the post | - |
| the account erasure | `FOR NO KEY UPDATE`, its FIRST statement, every association its writes reach, ordered by id (`ERASURE_ASSOCIATION_LOCK_SQL`) | the posts it scrubs | LAST (`ERASURE_PROPOSAL_STATEMENTS`) |
| an association delete (`AssociationsService.remove`) | `FOR UPDATE`, its FIRST statement, on the association AND every association its co-organisation reaches, id order, one statement (`association-delete-lock.ts`) | its events (074's trigger), forms, members, then the cascade (never posts: no foreign key) | trigger and cascade |

- **THE EVENT-SLICES LOCK COMES BEFORE EVERY ROW LOCK of this table (WP-E, owner: solved by construction, not path by path).** Every transaction that decides a slice or changes which spaces an event reaches takes ONE transaction-scoped advisory lock first, `lockEventSlices` (`pg_advisory_xact_lock` on the constant `EVENT_SLICES_LOCK_KEY`, `spaces/event-slices-lock.ts`): a validation, rejection, date move or edit and a move decision (`withEventLock`), `setBde`, an audience edit, a grid attach or detach, an association delete, a co-organiser accepted, refused or withdrawn (every co-organisation decision, `CoorganisationService.lockFirst` through `lockInOrder`) and the account erasure. It is ONE queue for the whole platform: every event edit, occurrence change, co-organiser decision, association delete and account erasure, of every association, waits its turn behind the others. These are rare human actions, so serialising them costs nothing measurable, and no cycle can form among them. **The application sets no `lock_timeout`, so a wait here hangs rather than errors**: a transaction holding the lock must stay short (nothing slow, no network call, inside it). The row locks of the table stay, for every OTHER writer, always taken under it. `event-slices-lock.spec.ts` enumerates every caller of the slice writers and fails on one that does not take it; `calendar-series.integration.spec.ts` holds a governor's delete against a validation and asserts one waits on the advisory lock, neither is a `40P01` victim.
- Known window: a co-organisation ACCEPTED between the statement that locks the live events of a space and the governor change is missed by that snapshot. Its new governor then holds no decision, so it is pending for it (never shown); only the validators' notice is lost.
- The delete must be `FOR UPDATE`: `FOR NO KEY UPDATE` does not conflict with `KEY SHARE`.
- The erasure locks first every association one of its writes reaches through a row the delete removes
  (created, member, role history, push mutes, events it created/validated/rejected, forms owned or answered,
  proposals and republications, booking spaces under its bookings, participations, blocks, files, linked
  resources); a missing source reopens the cycle for its rows.
- `KEY SHARE` blocks a delete or a KEY change (the primary key AND every unique column, so a `slug` write waits
  behind an in-flight decision), never another edit.
- Five integration cases hold the contested row from a second connection and prove the order (hide, delete vs
  acceptance, erasure vs acceptance, two in `coorganisation.integration.spec.ts`); each fails with its lock
  removed.

## How to verify

`posts/republications.integration.spec.ts` (applies 073; a control dropping `NOT visible-before` fails 3 cases),
`posts/personal-republications.integration.spec.ts` (every refusal with its code, the inbox, caps, muted
author, hide/delete/erasure, the two CHECKs), 
`posts/republished-feed-sql.integration.spec.ts`, `posts/bell-page.integration.spec.ts`,
`spaces/member-repostable.spec.ts`, `republication.test.ts`, `page.senderGone.svelte.test.ts`.

## See also

[Spaces and readers](spaces-and-readers.md), [follows and member reposts](follows-and-member-reposts.md),
[co-organisation](co-organisation.md), [association-permissions](association-permissions.md).
