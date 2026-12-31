/**
 * THE SOCIAL HALF OF AN ACCOUNT ERASURE, AS DATA: what happens to every column that can hold an
 * account id, and the statements that do it.
 *
 * core-service's durable erasure queue calls `DELETE internal/users/:userId` until it answers 2xx,
 * then once more after every token the account held has expired (`account-erasure.service.ts`
 * there). So everything here is IDEMPOTENT - a second run finds nothing and changes nothing - and
 * runs in ONE transaction, so a failure leaves nothing half-done for the retry to miss.
 *
 * THE COVERAGE MAP IS ASSERTED AGAINST THE SCHEMA (`account-erasure.coverage.spec.ts`): every column
 * TypeORM knows (and every migration-only table) whose name says it holds an account id
 * (`libs/contracts/account-reference-columns.json`), or whose type is a container that can carry
 * one (jsonb, simple-array), must have a disposition here, and every `delete`/`anonymise` must be
 * carried out by a statement that names its column. `account-erasure.integration.spec.ts` runs it
 * all against a database built from the entities AND the migrations, unique indexes included.
 *
 * The reasoning per decision is on docs/wiki/account-erasure.md.
 */
import { EVENT_SLICES_LOCK_KEY, EVENT_SLICES_LOCK_SQL } from '../spaces/event-slices-lock';
import type { StoredComment as RemovableComment } from '../posts/comment-identity';
import { pruneEmptyTombstones } from '../posts/comment-removal';
import { directoryLine } from '../associations/published-carte';

/** The account id written in place of an erased one. Read as "a deleted account" by every client. */
export const DELETED_ACCOUNT = '[deleted]';

/**
 * True for an id an erasure wrote: `DELETED_ACCOUNT` itself (most tables), or `[deleted]:<row id>`
 * (tables whose unique index needs one value per row, such as `product_checkouts`).
 */
export function isErasedAccount(userId: string): boolean {
  return userId === DELETED_ACCOUNT || userId.startsWith(`${DELETED_ACCOUNT}:`);
}

/**
 * `delete` - the rows go. `detach` - a row that must outlive the account for a reason other than
 * its own content keeps no account: the column goes NULL and the rest of the row stays until a proof
 * ends it (a cashier row whose number Lydia still lists). `anonymise` - the row stays (it also belongs to other people, or is an
 * accounting record) and the id becomes {@link DELETED_ACCOUNT}, or NULL where the column allows
 * it. `kept` - deliberately untouched, with the reason. `code` - carried out by code rather than a
 * statement, named in `by`. `via` names the column whose statement carries this one out when it is
 * not the column itself (a name deleted with its row).
 */
export type ErasureDisposition =
  | { action: 'delete'; via?: string }
  | { action: 'anonymise'; via?: string }
  | { action: 'detach'; via?: string }
  | { action: 'kept'; reason: string }
  | { action: 'code'; by: string };

const NO_ACCOUNT = (what: string): ErasureDisposition => ({
  action: 'kept',
  reason: `${what} - holds no account id, by what the code writes into it`,
});

/** `table.column` -> what the erasure does to it. */
export const ACCOUNT_ERASURE_COVERAGE: Record<string, ErasureDisposition> = {
  // -- The account's own content and standing: deleted ------------------------------------------
  // A post published AS an association stays (it is the association's communication) and only its
  // author is anonymised - see `posts_association_author`. Every other post of the account goes.
  'posts.authorId': { action: 'delete' },
  'association_members.userId': { action: 'delete' },
  'association_role_history.user_id': { action: 'delete' },
  'user_follows.followerUserId': { action: 'delete' },
  'user_follows.followedUserId': { action: 'delete' },
  'user_follow_notices.followerUserId': { action: 'delete' },
  // WP-F6: the account's reposts go with it; reposts OF its personal posts go with those posts
  // (the foreign key); its consent setting is its own.
  'member_reposts.reposterId': { action: 'delete' },
  'user_repost_settings.userId': { action: 'delete' },
  // ...and the record that they were told about someone's repost (migration 123).
  'member_repost_notices.recipientId': { action: 'delete' },
  // ...and the record that they were told about an association post (migration 196).
  'post_told.recipientId': { action: 'delete' },
  'user_follow_notices.followedUserId': { action: 'delete' },
  'association_follows.followerUserId': { action: 'delete' },
  // The old per-association mute (migration 080): read, written and erased by NO code since stage one of
  // its drop (a statement naming it would fail on the image after the held drop). The rows of an account
  // erased in between stay until that drop destroys the table; they name an association and an id, no content.
  'association_push_mutes.userId': {
    action: 'kept',
    reason: 'legacy mute table nothing reads or writes; the held drop destroys every row',
  },
  // The reader's bells (migration 142), and every reader's bell ON this person: the second names
  // the erased account as a `user` target, and would otherwise outlive it.
  'account_bells.userId': { action: 'delete' },
  'account_bells.targetId': { action: 'delete' },
  // The follow suggestions the reader dismissed (migration 155, engagement WP-5), and every
  // reader's dismissal OF this person - the second names the erased account as a `user` target.
  'follow_suggestion_dismissals.userId': { action: 'delete' },
  'follow_suggestion_dismissals.targetId': { action: 'delete' },
  // The holder's agenda subscription links (migration 173): theirs, and every link they handed out
  // answers 403 once the rows are gone.
  'agenda_subscriptions.userId': { action: 'delete' },
  // The personal timetable (migration 232): the section's switch and the encrypted ICS links, theirs alone.
  'timetable_settings.userId': { action: 'delete' },
  'timetable_links.userId': { action: 'delete' },
  // The agenda and reported items this staff member has already seen (migration 192): theirs alone.
  'admin_queue_seen.userId': { action: 'delete' },
  'engagement_push_days.userId': { action: 'delete' },
  'campus_trend_weeks.userId': { action: 'delete' },
  'user_activity_settings.userId': { action: 'delete' },
  // The feed's "seen up to" date (migration 258): theirs alone.
  'user_seen_up_to.userId': { action: 'delete' },
  'post_engagement_notices.recipientId': { action: 'delete' },
  // The member's birthday and visibility (migration 148), and when they last set a date.
  'profile_birthdays.userId': { action: 'delete' },
  'birthday_changes.userId': { action: 'delete' },
  'user_tags.userId': { action: 'delete' },
  'user_moderation.userId': { action: 'delete' },
  'form_respondents.userId': { action: 'delete' },
  // A seat held behind "Reserver ma place" (migration 186): an intention with no answer, deleted.
  'form_seat_holds.userId': { action: 'delete' },
  // The old reminder store, read by nothing since migration 152 copied it - deleted until its held drop.
  'form_reminders.userId': { action: 'delete' },
  // The account's opening reminders (migration 151, engagement WP-4): asked, or written as a follower.
  'opening_reminders.userId': { action: 'delete' },
  // A form file is its uploader's document: the row goes with the account, and media-service's
  // part of the erasure deletes the blob (class `form-file`, owned by the uploader).
  // A GUEST's file (migration 223) has no uploader: `uploaderId` is NULL, so this statement never
  // reaches it, and no account's erasure should - the row names nobody. Its two own columns hold no
  // account id: `claimHash` is the SHA-256 of a random secret, `guestVisitorKey` a keyed per-form hash
  // of a network address, kept while the file is stored (it counts the visitor's stored files) and
  // cleared when the purge takes the blob. A guest's `fileName` is the device's own name for a file of someone with no account,
  // kept as long as the answer's file (the form's retention) like any other guest datum.
  'form_files.uploaderId': { action: 'delete' },
  'form_files.fileName': { action: 'delete', via: 'uploaderId' },
  'form_files.claimHash': NO_ACCOUNT(
    'the hash of a guest file claim secret, a random value (migration 223)'
  ),
  'form_files.guestVisitorKey': NO_ACCOUNT(
    'a keyed per-form hash of a guest address, kept while its file is stored, cleared by the purge (migration 223)'
  ),
  // A form question's image (migration 136) belongs to its form, not to whoever uploaded it: the row
  // is the licence of its release, so it stays and only the uploader becomes `[deleted]`. An unbound
  // one (never saved) is then citable by nobody and goes with the hourly reconciliation.
  'form_item_images.uploaderId': { action: 'anonymise' },
  // A republication request addressed to the account (D38b): it is about the account's own post,
  // which goes with it, so the request goes too.
  'proposals.toUserId': { action: 'delete' },
  'post_notifications.recipientId': { action: 'delete' },
  'post_notifications.actorId': { action: 'delete' },
  'post_notifications.actorName': { action: 'delete', via: 'actorId' },
  // A notice's structured facts (migration 117): a booking's place and slot, a trend's media - and
  // ONE account id, a campus trend's named account (`meta.likedBy.userId`, owner 2026-11-10), which
  // sits on ANOTHER reader's row: that key is removed from every row naming the account (the row
  // stays, naming nobody). `meta->'likedBy'->>'userId'` has no index, so that statement scans
  // `post_notifications` - acceptable at today's size, and an erasure is rare; an expression index is
  // the answer if the table grows. The rest goes with the row the recipient's (or the actor's)
  // statement deletes - never kept past its person.
  'post_notifications.meta': { action: 'anonymise', via: 'likedBy' },
  'minesweeper_scores.userId': { action: 'delete' },
  'minesweeper_achievements.userId': { action: 'delete' },
  'minesweeper_challenges.userId': { action: 'delete' },
  'minesweeper_bans.userId': { action: 'delete' },
  'minesweeper_medal_prefs.userId': { action: 'delete' },
  'minesweeper_loss_summaries.userId': { action: 'delete' },
  // The MiGallery notice's outbox (migration 240): one row per person owed a push, deleted once sent.
  // An account erased in between is owed nothing: the row goes with it.
  'external_notice_outbox.userId': { action: 'delete' },
  // Migration 243: the one-time MiGallery invitation flag, one row per account named while opted out.
  'gallery_notice_invitations.userId': { action: 'delete' },
  'gallery_notice_invitations.answeredAt': NO_ACCOUNT(
    'the date the person answered the invitation, deleted with the row of its account'
  ),
  'external_notice_receipts.recipientCount': NO_ACCOUNT(
    'how many recipients the batch held: a count that names nobody; the row is purged at 90 days'
  ),
  // The same row's two lists (migration 236): achievement ids only, deleted with the row by the statement above.
  'minesweeper_medal_prefs.strip': NO_ACCOUNT(
    'the achievement ids of the profile strip, deleted with the row of its player'
  ),
  'minesweeper_medal_prefs.masked': NO_ACCOUNT(
    'the achievement ids hidden from other members, deleted with the row of its player'
  ),
  // A won game's timed move log (migration 175): a list of digs and flags and when, naming nobody. It
  // hangs off the score by a foreign key with ON DELETE CASCADE, so the score's deletion above removes it.
  'minesweeper_replays.moves': NO_ACCOUNT(
    'the dig and flag log of a won game (type, cell, milliseconds), deleted with its score by the cascade'
  ),
  // The same log in its packed text form (migration 204): the same content, the same cascade.
  'minesweeper_replays.packedMoves': NO_ACCOUNT(
    'the packed dig and flag log of a won game (type, cell, milliseconds), deleted with its score by the cascade'
  ),
  'document_reviewer_grants.userId': { action: 'delete' },
  'read_grants.user_id': { action: 'delete' },
  // The claim already turned the legacy row into a `user_tags` row (deleted above); what is left is
  // the name it was matched on, which is the last nominative trace.
  'legacy_cotisations.claimedByUserId': { action: 'delete' },
  // Salon messages (decision 2026-10-16): DELETED, reactions and pinned rows included. Erasure beats
  // continuity, and a row nobody can verify without its author is noise on every remaining
  // member's device - a row with no session asks peers for a seed nobody can send.
  'channel_messages.authorId': { action: 'delete' },
  'channel_messages.senderSessionId': { action: 'delete', via: 'authorId' },
  // The client ids its DELETED salon messages left (migration 090): what keeps a repeated send from
  // posting a removed message again. An erased account repeats no send, so they go with it.
  'channel_message_client_tombstones.authorId': { action: 'delete' },
  // Who a salon message named, until its reader has read it (migration 203): the reader's own
  // unread-mention entries. Deleted with the account; the author's messages cascade theirs.
  'channel_unread_mentions.userId': { action: 'delete' },
  // The claims of a queued comment's and edit's client id (migration 199): who wrote it. EMPTIED, not
  // deleted - the row is what keeps the id unique across posts and retired, and with no writer
  // left nobody can send it again (a replay needs the same writer).
  'comment_client_ids.userId': { action: 'anonymise' },
  'queued_edit_ids.userId': { action: 'anonymise' },
  // Migration 265: the writer of a client-created event's claim, EMPTIED for the same reason (the row
  // keeps the id unique and, once the event is deleted, retired).
  'event_client_ids.userId': { action: 'anonymise' },
  // Migration 244: the journal of a Lydia account keeps its facts and loses WHO did them with the account.
  'lydia_account_events.actor': { action: 'anonymise' },
  // The admin who last replaced a credential or a Business key: the platform record stays, the id goes.
  'lydia_platform_credentials.changedBy': { action: 'anonymise' },
  'lydia_business_key_status.changedBy': { action: 'anonymise' },
  // The outbox entry of a salon row (migration 093): its mentions are ids of OTHER accounts, but it
  // lives only until the broadcast and the push are handed off (seconds, or the next boot after a
  // crash), and it cascades with its message - an erased author's messages are deleted below.
  'channel_message_fanout.payload': {
    action: 'kept',
    reason: 'a transient outbox entry, deleted at hand-off and with its message',
  },
  // A sealed community state record (migration 220, sealed-names): the minter's id is read by a
  // reader as the session's ENDORSED minter, bound into the sealed header (the AES-GCM additional
  // data) and the endorsement, so the column is a copy of what the record itself carries. Rewriting
  // the column would break only the reader's author check, never the sealed content. HOW LONG AN
  // ERASED ID STAYS IS BOUNDED (E1b, 2026-12-20): the erasure STAMPS `minterErasedAt` on the rows
  // (migration 241, the statement below), a present permission holder re-seals the record (the new
  // row carries no stamp), and a daily sweep turns a stamped row into a TOMBSTONE 30 days later
  // (`SealedStateWriterService.sweepOnce`: the counter kept as the record's floor, no id and no
  // content).
  'sealed_state_records.minterUserId': {
    action: 'kept',
    reason:
      'a copy of the minter bound in the sealed header; stamped minterErasedAt at the erasure and erased to a tombstone 30 days later (counter kept, no id, no content) unless a present holder re-sealed it',
  },
  // How the account's key-group departures ended (migration 108). Once the account is gone no
  // device of it can take a seat, so the outcomes have nothing left to decide.
  'distribution_departures.userId': { action: 'delete' },
  'channel_members.userId': {
    action: 'code',
    by: 'ChannelService.removeAccountFromWorkspaces (governance repair before each removal)',
  },
  // Who set a member's community nickname (migration 149). The nickname is ABOUT its target and stays
  // theirs; the setter's id is replaced, so "set by" names nobody. The TARGET's erasure removes the
  // membership row above, nickname included.
  'channel_members.nicknameSetBy': { action: 'anonymise' },
  // The sealed nickname record's minter (migration 266): the record is about its TARGET and stays
  // with the target's membership (it cascades with it); the minter's id is replaced, and the reader
  // then relies on the session's endorsement alone.
  'sealed_nickname_records.minterUserId': { action: 'anonymise' },

  // -- Rows that belong to other people too, or are accounting records: anonymised -------------
  'purchase_records.userId': { action: 'anonymise' },
  // A merged Alumni duplicate's OWED rows are re-pointed to its successor first, in the same
  // transaction (`MOVE_OWED_CERCLE_DELIVERIES_SQL`, D52); what remains is anonymised.
  'webhook_deliveries.userId': { action: 'anonymise' },
  // A boutique checkout attempt (migration 101) is the record of a request issued for money: it
  // stays, per row, like a partnership code - `product_checkouts_one_open` is a partial UNIQUE
  // (productId, userId), so two erased buyers' open attempts would collide on a constant.
  'product_checkouts.userId': { action: 'anonymise' },
  'submissions.userId': { action: 'anonymise' },
  'submissions.answers': { action: 'anonymise', via: 'userId' },
  // The account fields a form joined to a member's answer (migration 174): the account's own names,
  // cursus, status and campus, so they go with the account. A DECLARED identity on an answer with
  // no account (a guest, an anonymous form) names nobody this erasure knows, and is not reached.
  'submissions.respondentIdentity': { action: 'anonymise', via: 'userId' },
  'submissions.paymentSettledBy': { action: 'anonymise' },
  // The names of the OTHER guests a member typed for their seats (migration 255): third parties' names
  // kept with the member's answer, so they go with the account; the seat count stays (`seats`).
  'submissions.seatNames': { action: 'delete', via: 'userId' },
  // A manager's review of an answer (migration 252, `answer-review.ts`) is ABOUT the person who
  // answered, so it goes with their account, answer by answer; the manager who wrote it is
  // anonymised when THEY are erased (`reviewedBy`), the memo staying the form's.
  'submissions.reviewStatus': { action: 'delete', via: 'userId' },
  'submissions.reviewNote': { action: 'delete', via: 'userId' },
  'submissions.reviewedAt': { action: 'delete', via: 'userId' },
  'submissions.reviewedBy': { action: 'anonymise' },
  'forms.ownerId': { action: 'anonymise' },
  // A quiz (migration 207) is kept for its association or its players' results, like a form: its
  // owner becomes `[deleted]` and the row stays.
  'quizzes.ownerId': { action: 'anonymise' },
  'quiz_questions.config': NO_ACCOUNT('the prompt, choices and answers of a quiz question'),
  // The images of a quiz's questions (migration 265): public assets uploaded by their author. The
  // media service deletes the blobs the account owned; here the rows go and the questions that
  // showed them lose the picture (`quiz_question_images*` statements, the answers' pictures included), so no quiz points at a
  // deleted image. The quiz itself stays, like a form.
  'quiz_question_images.uploaderId': { action: 'delete' },
  // A played game (migration 211). The player rows of an erased account GO (their answers cascade, so
  // the pseudonym, the typed answers and the points leave with them); the host of a game becomes
  // `[deleted]` and the game stays until its 30-day sweep.
  'quiz_players.userId': { action: 'delete' },
  // Migration 215: the character a GUEST drew at join (a member's lives in core-service, erased there).
  // Seven catalogue indices naming nobody, and it goes with the player row deleted just above.
  'quiz_players.character': NO_ACCOUNT(
    'a guest character: seven catalogue indices with no account, deleted with the player row'
  ),
  'quiz_answers.answer': NO_ACCOUNT(
    'a choice, a value or a typed text of a player, deleted with the player'
  ),
  'quiz_games.hostId': { action: 'anonymise' },
  'quiz_games.questions': NO_ACCOUNT(
    'the snapshot of a quiz questions: prompts and choices, no account'
  ),
  // The reporting scheme (migration 222): who opened it, and the referent asked to sign its first
  // entry. Both are read until that entry exists, then the signed chain says them.
  'vss_dispositifs.rootUserId': { action: 'anonymise' },
  'vss_dispositifs.createdBy': { action: 'anonymise' },
  // Migration 250: a person's participation in an agenda event (docs/wiki/event-participation.md): the
  // row IS personal data (who takes part in what) and goes with the account, as does their default delay.
  'event_participants.userId': { action: 'delete' },
  'event_participants.id': NO_ACCOUNT('the row key, deleted with its row'),
  'event_participants.eventId': NO_ACCOUNT('the event the row is about, deleted with its row'),
  'event_participants.occurrenceKey': NO_ACCOUNT('the session of a series, deleted with its row'),
  'event_participants.reminderMinutes': NO_ACCOUNT(
    "the person's own reminder delay, deleted with its row"
  ),
  'event_participants.reminderSetAt': NO_ACCOUNT('when the delay was chosen, deleted with its row'),
  'event_participants.reminderSentAt': NO_ACCOUNT(
    'when the reminder was claimed, deleted with its row'
  ),
  'event_participants.createdAt': NO_ACCOUNT('when the person joined, deleted with its row'),
  'user_event_reminder_default.userId': { action: 'delete' },
  'user_event_reminder_default.reminderMinutes': NO_ACCOUNT(
    'the delay itself, deleted with its row'
  ),
  'user_event_reminder_default.updatedAt': NO_ACCOUNT('a date, deleted with its row'),
  // Migration 245: the pairing mailbox of a referent's PC. SHORT-LIVED rows (expiry in minutes); the account
  // column goes with its row on the PC's acknowledgement or at expiry, and here with the account.
  'vss_pairing_owners.userId': { action: 'delete' },
  'vss_pairing_owners.address': NO_ACCOUNT(
    'an address derived from a secret only the two devices hold: it names no account, deleted with its row'
  ),
  'vss_pairing_messages.address': NO_ACCOUNT(
    'the address of its owner row, deleted with that row (ON DELETE CASCADE)'
  ),
  'vss_pairing_messages.body': NO_ACCOUNT(
    'an opaque ciphertext sealed under that secret, which the server cannot open, deleted with its row'
  ),
  'vss_pairing_owners.expiresAt': NO_ACCOUNT(
    'the date the pairing ends, truncated to the minute, deleted with its row'
  ),
  'vss_pairing_messages.seq': NO_ACCOUNT(
    'the rank of a message inside its address, deleted with its row'
  ),
  'vss_chain_entries.entry': {
    action: 'kept',
    reason:
      'the signed list of who could read the reports: an entry cannot be changed without voiding every later one, and it names referents by opaque account id alone',
  },
  // A consumed code must stay consumed: NULL would hand it to the next student. The replacement is
  // unique PER ROW because `(cardId, claimedByUserId)` is a partial unique index.
  'partnership_codes.claimedByUserId': { action: 'anonymise' },
  'content_reports.reporterId': { action: 'anonymise' },
  'content_reports.reviewedBy': { action: 'anonymise' },
  'content_reports.reportedUserId': { action: 'anonymise' },
  'read_grants.granted_by': { action: 'anonymise' },
  // WP-PIN (migration 127): a pin is the space's promotion, not the pinner's - it stays, unsigned.
  'post_space_pins.pinned_by': { action: 'anonymise' },
  'read_grant_journal.user_id': { action: 'anonymise' },
  'read_grant_journal.actor': { action: 'anonymise' },
  // The dependency journal (migration 129) keeps WHAT changed; WHO did it is anonymised.
  'dependency_journal.actor': { action: 'anonymise' },
  // The grid journal (migration 247) keeps WHAT changed in the campus and formation grid; WHO is anonymised.
  'grid_journal.actor': { action: 'anonymise' },
  'grid_journal.detail': NO_ACCOUNT('a grid journal line: counts, labels and an association id'),
  'association_calendar_events.createdBy': { action: 'anonymise' },
  'association_calendar_events.validatedBy': { action: 'anonymise' },
  'association_calendar_events.rejectedBy': { action: 'anonymise' },
  // Migration 261: one validation decision per space slice of an event - the decision stays, WHO took it is anonymised.
  'association_calendar_event_decisions.decided_by': { action: 'anonymise' },
  'association_calendar_exception_decisions.decided_by': { action: 'anonymise' },
  'association_documents.uploadedBy': { action: 'anonymise' },
  'associations.createdBy': { action: 'anonymise' },
  // A Lydia cashier (migration 118): a Tresorier's or Vendeur's row whose removal Lydia did not confirm
  // is DETACHED (userId NULL, statement `lydia_cashiers_detached`) until Lydia confirms, 30 days at
  // most; every other row of the account (closed, a Responsable's) is deleted by `lydia_cashiers`
  // (docs/wiki/account-erasure.md).
  'lydia_cashiers.userId': { action: 'detach' },
  'lydia_cashiers.addedByUserId': { action: 'anonymise' },
  'poster_projects.createdBy': { action: 'anonymise' },
  'workspace_invites.createdBy': { action: 'anonymise' },
  'channel_workspaces.createdBy': { action: 'anonymise' },
  'post_republications.republishedBy': { action: 'anonymise' },
  'proposals.proposedBy': { action: 'anonymise' },
  // Migration 246: a student's request to create an association. The request is the REQUESTER's own
  // data, deleted with the account (the entity an accepted one made lives on, owned by its members);
  // the account that decided it is anonymised like every other authorship column.
  'association_creation_requests.requesterId': { action: 'delete' },
  'association_creation_requests.decidedBy': { action: 'anonymise' },
  'proposals.decidedBy': { action: 'anonymise' },
  'user_tags.grantedBy': { action: 'anonymise' },
  // Who recorded how a payment paid and not granted was settled (migration 113): an accounting
  // record, kept, its author anonymised like every other authorship column.
  'purchase_record_closings.closedByUserId': { action: 'anonymise' },
  // Who asked for a Lydia refund, and who settled one Lydia never confirmed (migration 120): an
  // accounting record kept as long as the payment it refunds, its authors anonymised.
  'lydia_refunds.requestedByUserId': { action: 'anonymise' },
  'lydia_refunds.resolvedByUserId': { action: 'anonymise' },
  // Who accepted a payment delegation on the receiver's behalf (migration 125): the delegation's
  // accounting trail, kept, its author anonymised.
  'payment_delegation_acceptances.acceptedByUserId': { action: 'anonymise' },
  'user_moderation.mutedBy': { action: 'anonymise' },
  // The moderation journal (migration 195) keeps WHAT was done for its 90 days; who did it, and the
  // person it was done to or whose content was the place, are anonymised. The read's own column of
  // the target person is `targetId` (an act on a person), anonymised by the same rule.
  'moderation_journal.actorId': { action: 'anonymise' },
  'moderation_journal.placeAuthorId': { action: 'anonymise' },
  'document_reviewer_grants.grantedBy': { action: 'anonymise' },
  'minesweeper_bans.bannedBy': { action: 'anonymise' },
  'channels.allowedUsers': { action: 'anonymise' },

  // -- Containers that carry ids inside them ----------------------------------------------------
  'posts.comments': {
    action: 'code',
    by: 'scrubComments, over the posts CANDIDATE_POSTS_SQL locks',
  },
  'posts.polls': { action: 'code', by: 'scrubPolls, over the posts CANDIDATE_POSTS_SQL locks' },
  'posts.reactions': { action: 'anonymise', via: 'reactions' },
  // A vote on somebody else's salon poll: `metadata.poll.votesByUser[userId]`, server-readable.
  'channel_messages.metadata': { action: 'anonymise', via: 'votesByUser' },
  // The id of a mention is the account's identifier whoever wrote the post: it is removed from the
  // column and the `@[id]` token is rewritten to `@[deleted]` in the markdown and in comments.
  'posts.mentions': { action: 'anonymise' },
  'posts.markdown': { action: 'anonymise' },
  'posts.links': NO_ACCOUNT('link previews (URL, title, image) of a post'),
  'posts.images': NO_ACCOUNT('media references of a post: media ids and dimensions'),
  'posts.forms': NO_ACCOUNT('form references a post embeds'),
  'posts.reachSpaces': NO_ACCOUNT(
    "the formation x campus pairs an institution's post targets (migration 162)"
  ),
  'association_calendar_events.reachSpaces': NO_ACCOUNT(
    "the formation x campus pairs an institution's calendar event targets (migration 165)"
  ),
  'association_calendar_events.recurrence': NO_ACCOUNT(
    'the series rule of an event: weekdays, a week interval and an end date (migration 249)'
  ),
  'channel_messages.attachments': NO_ACCOUNT('encrypted attachment references of a salon message'),
  'channel_members.readMarks': NO_ACCOUNT('channel id -> read time of one member'),
  'channel_members.clearedMarks': NO_ACCOUNT('channel id -> clear time of one member'),
  'channel_roles.permissions': NO_ACCOUNT('the permission names of a role'),
  'channel_members.roleIds': NO_ACCOUNT('role ids of one member'),
  'forms.items': NO_ACCOUNT('the questions of a form'),
  'submissions.lines': NO_ACCOUNT(
    'the priced lines of one submission (migration 137): product id, cell, quantity, unit price'
  ),
  'submissions.priceLockedItemIds': NO_ACCOUNT(
    "the ids of the form's questions an answer's price depended on (migration 166)"
  ),
  // An anonymous form's answer waiting for its batch (migration 178): written with no account by
  // construction, like the anonymous submission it becomes, so no account's erasure can find it.
  'form_answers_held.answers': {
    action: 'kept',
    reason:
      "an anonymous form's answer waiting for its batch (migration 178): written with no account, so no account's erasure reaches it",
  },
  'form_answers_held.lines': NO_ACCOUNT(
    'the priced lines of an anonymous answer waiting for its batch (migration 178)'
  ),
  'form_answers_held.priceLockedItemIds': NO_ACCOUNT(
    "the ids of the form's questions an anonymous waiting answer's price depended on (migration 178)"
  ),
  'form_answers_held.respondentIdentity': NO_ACCOUNT(
    'the declared fields (or account cursus) of an anonymous waiting answer, never an id (migration 178)'
  ),
  'forms.guestFields': NO_ACCOUNT(
    'the names of the fields a form asks whoever it cannot read from an account (migrations 138, 174)'
  ),
  'forms.respondentFields': NO_ACCOUNT(
    'the names of the account fields a form joins to an answer (migration 174)'
  ),
  // A GUEST'S e-mail belongs to no account: it is written only on a guest's answer (`userId` NULL,
  // `guest-identity.ts` refuses it from a member), so no account's erasure can reach it - there is
  // no id to find it by, and the row already names nobody this erasure knows. It lives as long as
  // the answer (register C8); a guest's own request is answered by hand: found by "guestEmail" or the
  // two name columns with "userId" IS NULL, and the row anonymised, never deleted (it may be a
  // payment record) - docs/wiki/compliance/data-subject-requests.md, "A guest with no account".
  'submissions.guestEmail': {
    action: 'kept',
    reason:
      "a guest's e-mail on a public form's answer (migration 138): written only on rows with no account, so no account's erasure reaches it",
  },

  'association_products.priceMatrix': NO_ACCOUNT('prices by tag of a product'),
  'association_products.requiredTags': NO_ACCOUNT('tag names a buyer must hold'),
  'forms.priceMatrix': NO_ACCOUNT('prices by tag of a form'),
  'forms.paymentMethods': NO_ACCOUNT('payment methods a form accepts'),
  'forms.submitCondition': NO_ACCOUNT('the audience condition (tags, promos) of a form'),
  'forms.cashPendingToldIds': NO_ACCOUNT(
    'the ids of the answers (submissions) waiting for cash when the managers were last told'
  ),
  'form_drafts.document': NO_ACCOUNT(
    "a form's unpublished revision: the editor's payload, the same content as `forms`"
  ),
  'channel_members.notifLevels': NO_ACCOUNT('channel id -> notification level of one member'),
  'calendar_month_projects.settings': NO_ACCOUNT(
    "a month sheet's numbers and colours (migration 190), sanitised against calendar-sheet-settings.json"
  ),
  'calendar_month_projects.photo': NO_ACCOUNT(
    "a month sheet's photo reference (migration 190): media id, key, iv, type and size"
  ),
  'calendar_month_publications.pdf': NO_ACCOUNT(
    "a published month sheet's PDF reference (migration 190): media id, key, iv, type and size"
  ),
  'calendar_month_publications.png': NO_ACCOUNT(
    "a published month sheet's PNG reference (migration 190): media id, key, iv, type and size"
  ),
  // A map names people: a bubble's `selectedBureau` lists member ids in the layout, and the
  // published document carries one card per shown member (`userId`, name, role) and a directory
  // roster per association (`members`, and the printed `line` of names), served to the anonymous
  // showcase. Both were classed as holding no account until the audit of 2026-11-14.
  'poster_projects.layout': {
    action: 'code',
    by: 'scrubCarteDocument, over the maps CANDIDATE_CARTES_SQL locks',
  },
  'poster_projects.publication': {
    action: 'code',
    by: 'scrubCarteDocument then settleCarteDirectory, over the maps CANDIDATE_CARTES_SQL locks',
  },
  'user_tags.metadata': {
    action: 'delete',
    via: 'userId',
  },
  'legacy_cotisations.metadata': {
    action: 'delete',
    via: 'claimedByUserId',
  },

  // -- Bookings ({@link BOOKINGS_ERASURE_STATEMENTS}, docs/wiki/bookings-chantier.md) ------------
  // A PERSONAL space goes with everything under it (D27); an association's keeps living and only
  // its creator id is anonymised. The history stays frozen (D15) under the tombstone.
  'booking_spaces.ownerId': { action: 'anonymise' },
  'booking_spaces.audience': NO_ACCOUNT('the audience condition (tags, promos) of a space'),
  'booking_spaces.items': NO_ACCOUNT('the questions of a space'),
  // The link grants a view of the resource's bookings; it is not history, so it is cut (NULL).
  'booking_resources.linkedUserId': { action: 'anonymise' },
  'booking_blocks.createdById': { action: 'anonymise' },
  'bookings.holderId': { action: 'anonymise' },
  'bookings.bookedById': { action: 'anonymise' },
  'bookings.cancelledById': { action: 'anonymise' },
  // Its answers are its own data and nothing needs them once it is gone: purged now (D18 early).
  'bookings.answers': { action: 'anonymise', via: 'holderId' },
  'bookings.holderName': {
    action: 'kept',
    reason:
      'D15: a deleted account leaves the name it had in a frozen booking; the one-year maximum age (D19) bounds it',
  },
  'booking_participants.userId': { action: 'anonymise' },
  'booking_participants.userName': {
    action: 'kept',
    reason:
      'D15: a deleted account leaves the name it had in a frozen booking; the one-year maximum age (D19) bounds it',
  },
  // A file answer (D7, WP-B6) is its uploader's, as a form's: the row goes, the media service's
  // part deletes the blob (class `form-file`), and the answer reads "file deleted".
  'booking_files.uploaderId': { action: 'delete' },
  'booking_files.fileName': { action: 'delete', via: 'uploaderId' },
  'booking_spaces.poster': NO_ACCOUNT("the encrypted media reference of a space's poster"),

  // -- Lives ({@link LIVES_ERASURE_STATEMENTS}, docs/wiki/services/lives.md) ---------------------
  // A live is its broadcaster's content: the erasure ENDS it and anonymises it in one statement, and
  // the live sweep then deletes its segments and its row. Its REPLAY post (docs/wiki/live-replays.md)
  // is deleted with the account's posts, or - published as an association - ended and emptied.
  'lives.broadcasterId': { action: 'anonymise' },
  'live_removed_viewers.viewerId': { action: 'delete' },
  'live_starts.broadcasterId': { action: 'delete' },
  // A cut is a moderation record ABOUT the broadcaster (WP-L8): it goes with their account. The
  // moderator who cut is anonymised - the decision stays, the name goes.
  'live_cuts.broadcasterId': { action: 'delete' },
  'live_cuts.reviewerId': { action: 'anonymise' },
  'live_rules_acceptances.userId': { action: 'delete' },
  // The live chat (WP-L6): the account's messages and reaction taps go; a count map holds no id.
  'live_chat_messages.authorId': { action: 'delete' },
  // Who a line told of a mention (migration 154): ids of OTHER accounts on a row that dies with its
  // live (C2, an hour at most plus the purge); the author's erasure deletes the row above.
  'live_chat_messages.mentionedUserIds': {
    action: 'kept',
    reason:
      'ephemeral: the ids are only the addressees of a one-minute notice window, emptied when the line is kept with its replay (migration 238); the row goes with its replay post or its live',
  },
  'live_reaction_bursts.userId': { action: 'delete' },
  // The strike ladder (WP-L8b): a withdrawal is a record ABOUT the account, and goes with it; the
  // moderator who decided is anonymised, as a cut's.
  'live_broadcast_withdrawals.userId': { action: 'delete' },
  'live_broadcast_withdrawals.reviewerId': { action: 'anonymise' },
  // A REPORTED chat line stays until its report is handled or the 90-day bound, even once its
  // author erased their account (owner, 2026-10-20): the author's id goes, the words stay for staff.
  'live_chat_reported_lines.authorId': { action: 'anonymise' },
  // The live's broadcaster, copied onto the kept line to name its regulator after the purge
  // (migration 194): the id goes with the account, the line stays until handled.
  'live_chat_reported_lines.liveBroadcasterId': { action: 'anonymise' },
  'live_chat_reported_lines.authorSignature': NO_ACCOUNT(
    'an HMAC over the report id and the author id, never an id itself; it reads erased once anonymised'
  ),
  'live_chat_reported_lines.reporterSignature': NO_ACCOUNT(
    'an HMAC over the report id and the reporter id, never an id itself; it reads erased once anonymised'
  ),
  'live_reaction_bursts.counts': NO_ACCOUNT(
    'a reaction kind to tap count map (like, fire, ...), never an id'
  ),

  // -- Not an account reference, despite the name ----------------------------------------------
  'associations.contactEmail': {
    action: 'kept',
    reason: "the association's own contact address, written by its officers, not an account's",
  },
  'association_products.maxPurchasesPerUser': {
    action: 'kept',
    reason: 'a per-buyer purchase limit (a number), not an account id',
  },
};

/** A statement of the erasure. `$1` is the erased account id, `$2` is {@link DELETED_ACCOUNT}. */
export interface ErasureStatement {
  /** Short name for the log line. */
  label: string;
  sql: string;
}

/**
 * The bookings part of the erasure (docs/wiki/bookings-chantier.md, "A deleted account"), in order:
 * what reads the account as HOLDER (cancel, withdraw, purge) runs before its ids are tombstoned,
 * and the rows are taken in the booking path's own lock order - SPACES, then RESOURCES, then
 * bookings - so an erasure racing a booking on a resource the account is linked to waits or is
 * waited for, and never deadlocks (a booking holds the space and resource locks while it inserts,
 * and the insert waits on the booking row this erasure cancels).
 *
 * - A PERSONAL space it owns is deleted, and the foreign keys cascade everything under it (D27) -
 *   other people's coming bookings there included: nobody else can manage that space.
 * - A COMING live booking it holds is cancelled by the tombstone, which frees the slot; a coming
 *   participation is withdrawn. A deleted account will not come.
 * - The answers of every booking it held are purged now rather than N days after the slot (D18).
 * - The frozen history (D15) keeps its rows: every id becomes {@link DELETED_ACCOUNT} - which
 *   migration 087's partial unique index on `booking_participants` names - and the name snapshots
 *   stay, bounded by the one-year maximum age (D19). A linked resource is unlinked.
 *
 * Exported apart so `bookings.integration.spec.ts` runs exactly these against the schema 087 builds.
 */
export const BOOKINGS_ERASURE_STATEMENTS: readonly ErasureStatement[] = [
  {
    label: 'bookings_personal_spaces',
    sql: `DELETE FROM booking_spaces WHERE "associationId" IS NULL AND "ownerId" = $1`,
  },
  {
    label: 'bookings_space_owner',
    sql: `UPDATE booking_spaces SET "ownerId" = $2 WHERE "ownerId" = $1`,
  },
  {
    label: 'bookings_linked_resource',
    sql: `UPDATE booking_resources SET "linkedUserId" = NULL WHERE "linkedUserId" = $1`,
  },
  {
    label: 'bookings_coming_cancelled',
    sql: `UPDATE bookings SET "cancelledAt" = now(), "cancelledById" = $2
           WHERE "holderId" = $1 AND "cancelledAt" IS NULL AND "startsAt" > now()`,
  },
  {
    label: 'bookings_coming_withdrawn',
    sql: `UPDATE booking_participants p SET "withdrawnAt" = now()
            FROM bookings b
           WHERE b.id = p."bookingId" AND p."userId" = $1 AND p."withdrawnAt" IS NULL
             AND b."cancelledAt" IS NULL AND b."startsAt" > now()`,
  },
  {
    label: 'bookings_answers',
    sql: `UPDATE bookings SET answers = NULL, "answersPurgedAt" = now()
           WHERE "holderId" = $1 AND answers IS NOT NULL`,
  },
  { label: 'bookings_holder', sql: `UPDATE bookings SET "holderId" = $2 WHERE "holderId" = $1` },
  {
    label: 'bookings_booked_by',
    sql: `UPDATE bookings SET "bookedById" = $2 WHERE "bookedById" = $1`,
  },
  {
    label: 'bookings_cancelled_by',
    sql: `UPDATE bookings SET "cancelledById" = $2 WHERE "cancelledById" = $1`,
  },
  {
    label: 'bookings_participants',
    sql: `UPDATE booking_participants SET "userId" = $2 WHERE "userId" = $1`,
  },
  {
    label: 'bookings_blocks',
    sql: `UPDATE booking_blocks SET "createdById" = $2 WHERE "createdById" = $1`,
  },
  // Last, after the bookings: the booking path writes these rows after its booking (lock order).
  // The media service's part of the erasure deletes the blobs (class `form-file`, owned by the
  // uploader); the answer keeps the id, which now reads "file deleted" (`splitAnswerFiles`).
  {
    label: 'bookings_files',
    sql: `DELETE FROM booking_files WHERE "uploaderId" = $1`,
  },
];

/**
 * The lives part of the erasure (docs/wiki/services/lives.md, "A deleted account").
 *
 * - A live the account broadcast is ENDED (reason `erased`, unless it had already ended) and its
 *   broadcaster becomes {@link DELETED_ACCOUNT} and its TITLE (what the member wrote, migration 140)
 *   is cleared, in ONE statement: an open live never carries the
 *   tombstone, and the partial unique index (one OPEN live per broadcaster) never sees two. The live
 *   sweep deletes the segments and then the row within one run; nothing of it is served meanwhile,
 *   because every read of an ended live is a 410.
 * - A REPLAY of one of its lives still standing (an association's: a personal one went with the
 *   account's posts) is ended now and loses the title it copied (`live_replays`), BEFORE the live
 *   forgets its broadcaster. The lives were locked first ({@link ERASURE_LIVES_LOCK_SQL}), so a
 *   replay published concurrently is either seen here or never published.
 * - The account's place on another live's removed-viewer list is deleted.
 * - Its `live_starts` rows (the rolling hour `LIVE_STARTS_PER_HOUR` counts) are deleted.
 * - The cuts of its lives (`live_cuts`, WP-L8) and its first-live rules acceptance are deleted; a
 *   cut it made AS A MODERATOR keeps the decision and loses the name.
 *
 * LOCK ORDER: `lives` first, then `live_cuts` - the order a staff cut takes them (the live's row
 * lock, then the cut's insert) - so an erasure racing a cut waits or is waited for, never deadlocks.
 * - Its live chat messages and reaction bursts, on any live, are deleted (WP-L6, migration 098).
 * - A withdrawal of its right to broadcast is deleted; one it decided as a moderator is anonymised.
 * - A REPORTED line it wrote (`live_chat_reported_lines`) is KEPT, its author anonymised: the line
 *   stays until its report is handled or the 90-day bound (owner, 2026-10-20). AFTER the messages'
 *   delete: a chat-line report holds the message `FOR SHARE` until it commits, so this statement,
 *   running after that delete waited, sees the kept line the report wrote.
 *
 * Exported apart so `lives.integration.spec.ts` runs exactly these against the schema 091 builds.
 */
export const LIVES_ERASURE_STATEMENTS: readonly ErasureStatement[] = [
  // BEFORE lives_broadcaster, which forgets whose lives they were: a replay of the account's lives
  // still standing (one published as an association, whose post the erasure keeps) is ended NOW -
  // every read refuses it, the hourly worker deletes it - and the live's title it copied as its
  // text, what the member wrote, goes with the live's own (docs/wiki/live-replays.md).
  {
    label: 'live_replays',
    sql: `UPDATE posts SET "expiresAt" = LEAST("expiresAt", now()), markdown = ''
           WHERE kind = 'replay'
             AND "liveId" IN (SELECT id FROM lives WHERE "broadcasterId" = $1)`,
  },
  {
    label: 'lives_broadcaster',
    sql: `UPDATE lives
             SET "broadcasterId" = $2,
                 "title" = NULL,
                 "endReason" = COALESCE("endReason", 'erased'),
                 "endedAt" = COALESCE("endedAt", now()),
                 "keepsReplay" = false
           WHERE "broadcasterId" = $1`,
  },
  {
    label: 'live_removed_viewers',
    sql: `DELETE FROM live_removed_viewers WHERE "viewerId" = $1`,
  },
  {
    label: 'live_starts',
    sql: `DELETE FROM live_starts WHERE "broadcasterId" = $1`,
  },
  {
    label: 'live_cuts',
    sql: `DELETE FROM live_cuts WHERE "broadcasterId" = $1`,
  },
  {
    label: 'live_cuts_reviewer',
    sql: `UPDATE live_cuts SET "reviewerId" = $2 WHERE "reviewerId" = $1`,
  },
  {
    label: 'live_rules_acceptances',
    sql: `DELETE FROM live_rules_acceptances WHERE "userId" = $1`,
  },
  // AFTER lives_broadcaster: a chat write takes the live's row lock, then writes its row, so the
  // erasure takes them in the same order and the two wait for each other rather than deadlock.
  {
    label: 'live_chat_messages',
    sql: `DELETE FROM live_chat_messages WHERE "authorId" = $1`,
  },
  {
    label: 'live_reaction_bursts',
    sql: `DELETE FROM live_reaction_bursts WHERE "userId" = $1`,
  },
  {
    label: 'live_chat_reported_lines_author',
    sql: `UPDATE live_chat_reported_lines SET "authorId" = $2 WHERE "authorId" = $1`,
  },
  {
    label: 'live_chat_reported_lines_broadcaster',
    sql: `UPDATE live_chat_reported_lines SET "liveBroadcasterId" = $2 WHERE "liveBroadcasterId" = $1`,
  },
  {
    label: 'live_broadcast_withdrawals',
    sql: `DELETE FROM live_broadcast_withdrawals WHERE "userId" = $1`,
  },
  {
    label: 'live_broadcast_withdrawals_reviewer',
    sql: `UPDATE live_broadcast_withdrawals SET "reviewerId" = $2 WHERE "reviewerId" = $1`,
  },
];

/**
 * The order `ERASURE_ROW_STATEMENTS` rewrites the buyer's tier rows in, the order every tier path
 * locks them, so an erasure and a tier write queue instead of deadlocking or leaving a real id
 * behind. Asserted by `account-erasure.spec.ts`.
 * - `product_checkouts` FIRST: a settlement locks its checkout row, then INSERTS the purchase record
 *   and writes the tag. An erasure that rewrote `purchase_records` first would miss that record (not
 *   committed yet), then wait on the checkout row; the settlement would commit a record carrying the
 *   real id. Waiting on the checkout row FIRST means the record is committed before it is rewritten.
 * - `purchase_records` next: a closing locks its record, then writes the tag (it never touches a
 *   checkout row, so this order has no cycle with it).
 * - `user_tags` last: whichever tier write ran first, its tag is deleted.
 */
export const ERASURE_TIER_ORDER = ['product_checkouts', 'purchase_records', 'user_tags'] as const;

/**
 * A `webhook_deliveries` row that no send will touch again: `delivered`, `parked` (closed as
 * `failed` when its payer is erased), or `failed` with no automatic retry left (it waits for a human).
 */
export const ERASED_DELIVERY_FINAL = `(status IN ('delivered', 'parked') OR (status = 'failed' AND "nextAttemptAt" IS NULL))`;

/** The `lastError` of a parked top-up closed because its payer was erased (an SQL literal: ASCII, no quote). */
export const PARKED_CLOSED_AT_ERASURE =
  'closed: the payer account was erased while Le Cercle held this top-up';

/**
 * The settlement's half of the erasure, run after every write of a delivery's status: a row whose
 * account was erased (`erasedAt`) and that is now final is anonymised, and a park is closed as a
 * failure (`$1` the row, `$2` the anonymised id). Idempotent: an anonymised row no longer matches.
 */
export const CLOSE_ERASED_DELIVERY_SQL = closeErasedSql('$2', 'id = $1 AND ');

/**
 * The same close for EVERY erased row that is final but still carries its payer's id (`$1` the
 * anonymised id): the catch-up of a crash between a settlement's write and its close, run once per
 * sweep tick. Idempotent: an anonymised row no longer matches.
 */
export const CLOSE_ALL_ERASED_DELIVERIES_SQL = closeErasedSql('$1', '');

function closeErasedSql(anonymised: string, where: string): string {
  return `UPDATE webhook_deliveries SET
  "userId" = ${anonymised},
  "lastError" = CASE WHEN status = 'parked' THEN '${PARKED_CLOSED_AT_ERASURE}' ELSE "lastError" END,
  "nextAttemptAt" = CASE WHEN status = 'parked' THEN NULL ELSE "nextAttemptAt" END,
  status = CASE WHEN status = 'parked' THEN 'failed' ELSE status END
  WHERE ${where}"erasedAt" IS NOT NULL AND "userId" <> ${anonymised} AND ${ERASED_DELIVERY_FINAL}`;
}

/**
 * The statements that run BEFORE the scrub of other people's posts, in the order they must run inside
 * ONE transaction. Order matters where a row references another (`minesweeper_scores` before
 * `minesweeper_challenges`), and where one statement reads what the next rewrites (an association's
 * posts are anonymised before the account's own posts are deleted, so the DELETE no longer sees
 * them). NONE OF THEM WRITES A PROPOSAL: those are {@link ERASURE_PROPOSAL_STATEMENTS}, after every
 * post lock (see `lockPostRow`).
 */
export const ERASURE_ROW_STATEMENTS: readonly ErasureStatement[] = [
  // Posts published as an association stay: the association's communication, not the member's.
  {
    label: 'posts_association_author',
    sql: `UPDATE posts SET "authorId" = $2 WHERE "authorId" = $1 AND "associationId" IS NOT NULL`,
  },
  // Own content and standing
  { label: 'posts', sql: `DELETE FROM posts WHERE "authorId" = $1` },
  { label: 'association_members', sql: `DELETE FROM association_members WHERE "userId" = $1` },
  // A Tresorier or Vendeur whose removal Lydia did not confirm is DETACHED, not deleted (migration 260,
  // owner 2026-12-28): no account, no name, no phone ending - only the sealed number, dated, until
  // Lydia confirms its removal (30 days at most, `LydiaCashiersService.sweepDetached`). A Responsable's
  // current number is never removed by the verified path (it needs a Responsable's own number as
  // context), so tracking it would only keep a row naming a Business owner: it is deleted below, with
  // the ERROR audit line, as before.
  {
    label: 'lydia_cashiers_detached',
    sql: `UPDATE lydia_cashiers SET "userId" = NULL, "detachedAt" = now(), "phoneEnd" = NULL,
                 "previousPhoneEnd" = NULL
           WHERE "userId" = $1 AND "removedAt" IS NULL AND role <> 'responsable'`,
  },
  { label: 'lydia_cashiers', sql: `DELETE FROM lydia_cashiers WHERE "userId" = $1` },
  // Migration 265's claim of an owed event create: emptied, the row stays (id unique, retired once
  // the event is deleted). No post lock is involved, unlike the comment claims below.
  {
    label: 'event_client_ids',
    sql: `UPDATE event_client_ids SET "userId" = NULL WHERE "userId" = $1`,
  },
  {
    label: 'lydia_cashiers_added_by',
    sql: `UPDATE lydia_cashiers SET "addedByUserId" = $2 WHERE "addedByUserId" = $1`,
  },
  { label: 'role_history', sql: `DELETE FROM association_role_history WHERE user_id = $1` },
  {
    label: 'user_follows',
    sql: `DELETE FROM user_follows WHERE "followerUserId" = $1 OR "followedUserId" = $1`,
  },
  { label: 'member_reposts', sql: `DELETE FROM member_reposts WHERE "reposterId" = $1` },
  { label: 'user_repost_settings', sql: `DELETE FROM user_repost_settings WHERE "userId" = $1` },
  {
    label: 'member_repost_notices',
    sql: `DELETE FROM member_repost_notices WHERE "recipientId" = $1`,
  },
  { label: 'post_told', sql: `DELETE FROM post_told WHERE "recipientId" = $1` },
  {
    label: 'user_follow_notices',
    sql: `DELETE FROM user_follow_notices WHERE "followerUserId" = $1 OR "followedUserId" = $1`,
  },
  {
    label: 'association_follows',
    sql: `DELETE FROM association_follows WHERE "followerUserId" = $1`,
  },
  // Every bell naming the account, as reader or as target. No `"targetKind" = 'user'` term: the
  // other kind's target is an association uuid, never an account id, and the term would leave a row
  // whose kind the erasure cannot vouch for.
  {
    label: 'account_bells',
    sql: `DELETE FROM account_bells WHERE "userId" = $1 OR "targetId" = $1`,
  },
  // Every dismissal naming the account, as reader or as target - no kind term, as for the bells:
  // an association target is a uuid, never an account id.
  {
    label: 'follow_suggestion_dismissals',
    sql: `DELETE FROM follow_suggestion_dismissals WHERE "userId" = $1 OR "targetId" = $1`,
  },
  // The holder's agenda subscriptions (migration 173): every `.ics` link they handed out then
  // answers 403. Not a source of the association lock: when this row is all that ties the erasure to
  // an association, the erasure writes nothing else under it, so an association delete that waits on
  // this row waits on nothing the erasure itself waits for - no cycle (40P01) to break.
  // The seen markers of the admin queues (migration 192): the account's own rows.
  {
    label: 'admin_queue_seen',
    sql: `DELETE FROM admin_queue_seen WHERE "userId" = $1`,
  },
  {
    label: 'agenda_subscriptions',
    sql: `DELETE FROM agenda_subscriptions WHERE "userId" = $1`,
  },
  // The personal timetable (migration 232): the switch and the encrypted links.
  {
    label: 'timetable_settings',
    sql: `DELETE FROM timetable_settings WHERE "userId" = $1`,
  },
  {
    label: 'timetable_links',
    sql: `DELETE FROM timetable_links WHERE "userId" = $1`,
  },
  // The daily engagement push counters (engagement WP-8): the recipient's own rows.
  {
    label: 'engagement_push_days',
    sql: `DELETE FROM engagement_push_days WHERE "userId" = $1`,
  },
  // The weekly campus-trend counters (migration 163): the reader's own rows.
  {
    label: 'campus_trend_weeks',
    sql: `DELETE FROM campus_trend_weeks WHERE "userId" = $1`,
  },
  // Friends' activity (engagement WP-9): the person's "share my activity" choice, and every ledger
  // row telling them of a post. A row of another reader about the erased person's post goes with
  // the post (ON DELETE CASCADE); the ledger never names the actor.
  {
    label: 'user_activity_settings',
    sql: `DELETE FROM user_activity_settings WHERE "userId" = $1`,
  },
  // The feed's "seen up to" date (migration 258): one instant, the person's own row.
  { label: 'user_seen_up_to', sql: `DELETE FROM user_seen_up_to WHERE "userId" = $1` },
  {
    label: 'post_engagement_notices',
    sql: `DELETE FROM post_engagement_notices WHERE "recipientId" = $1`,
  },
  // The birthday (migration 148): the date, its visibility, the day it was last announced, and
  // when a date was last set. The followers' notices name the member as their actor and go with
  // `post_notifications` below.
  { label: 'profile_birthdays', sql: `DELETE FROM profile_birthdays WHERE "userId" = $1` },
  { label: 'birthday_changes', sql: `DELETE FROM birthday_changes WHERE "userId" = $1` },
  // Anonymised, in `ERASURE_TIER_ORDER` (checkouts, records, then the tags): the order a settlement
  // (checkout row, record, tag) and a closing (record, tag) take. An erasure that runs first is seen
  // by both: the settlement of an erased buyer's checkout records `paid_not_granted` and grants
  // nothing (`settlePaidCheckout`), a closing refuses `granted`. One that runs second rewrites the
  // record the other committed and deletes its tag. Unique per row for checkouts, for the partial
  // unique index on open attempts.
  {
    label: 'product_checkouts',
    sql: `UPDATE product_checkouts SET "userId" = '[deleted]:' || id::text WHERE "userId" = $1`,
  },
  {
    label: 'purchase_records',
    sql: `UPDATE purchase_records SET "userId" = $2 WHERE "userId" = $1`,
  },
  { label: 'user_tags', sql: `DELETE FROM user_tags WHERE "userId" = $1` },
  { label: 'user_moderation', sql: `DELETE FROM user_moderation WHERE "userId" = $1` },
  { label: 'form_respondents', sql: `DELETE FROM form_respondents WHERE "userId" = $1` },
  { label: 'form_seat_holds', sql: `DELETE FROM form_seat_holds WHERE "userId" = $1` },
  { label: 'form_reminders', sql: `DELETE FROM form_reminders WHERE "userId" = $1` },
  { label: 'opening_reminders', sql: `DELETE FROM opening_reminders WHERE "userId" = $1` },
  // Before the submissions are anonymised: a file row is found by its uploader.
  { label: 'form_files', sql: `DELETE FROM form_files WHERE "uploaderId" = $1` },
  // A campus trend on another reader's bell that names the account (`meta.likedBy`): the key goes,
  // the row stays and names nobody.
  {
    label: 'post_notifications_liked_by',
    sql: `UPDATE post_notifications SET meta = meta - 'likedBy' WHERE meta->'likedBy'->>'userId' = $1`,
  },
  {
    label: 'post_notifications',
    sql: `DELETE FROM post_notifications WHERE "recipientId" = $1 OR "actorId" = $1`,
  },
  {
    label: 'minesweeper_achievements',
    sql: `DELETE FROM minesweeper_achievements WHERE "userId" = $1`,
  },
  {
    label: 'minesweeper_loss_summaries',
    sql: `DELETE FROM minesweeper_loss_summaries WHERE "userId" = $1`,
  },
  { label: 'minesweeper_scores', sql: `DELETE FROM minesweeper_scores WHERE "userId" = $1` },
  {
    label: 'minesweeper_challenges',
    sql: `DELETE FROM minesweeper_challenges WHERE "userId" = $1`,
  },
  { label: 'minesweeper_bans', sql: `DELETE FROM minesweeper_bans WHERE "userId" = $1` },
  {
    label: 'external_notice_outbox',
    sql: `DELETE FROM external_notice_outbox WHERE "userId" = $1`,
  },
  {
    label: 'association_creation_requests',
    sql: `DELETE FROM association_creation_requests WHERE "requesterId" = $1`,
  },
  {
    // The messages go with their owner row (ON DELETE CASCADE).
    label: 'vss_pairing_owners',
    sql: `DELETE FROM vss_pairing_owners WHERE "userId" = $1`,
  },
  { label: 'event_participants', sql: `DELETE FROM event_participants WHERE "userId" = $1` },
  {
    label: 'user_event_reminder_default',
    sql: `DELETE FROM user_event_reminder_default WHERE "userId" = $1`,
  },
  {
    label: 'gallery_notice_invitations',
    sql: `DELETE FROM gallery_notice_invitations WHERE "userId" = $1`,
  },
  {
    label: 'minesweeper_medal_prefs',
    sql: `DELETE FROM minesweeper_medal_prefs WHERE "userId" = $1`,
  },
  {
    label: 'distribution_departures',
    sql: `DELETE FROM distribution_departures WHERE "userId" = $1`,
  },
  { label: 'reviewer_grants', sql: `DELETE FROM document_reviewer_grants WHERE "userId" = $1` },
  { label: 'read_grants', sql: `DELETE FROM read_grants WHERE user_id = $1` },
  {
    label: 'legacy_cotisations',
    sql: `DELETE FROM legacy_cotisations WHERE "claimedByUserId" = $1`,
  },
  // A report whose entire subject is this account has nothing left to moderate once it is gone.
  {
    label: 'reports_on_account',
    sql: `DELETE FROM content_reports WHERE "contentType" = 'user' AND "contentId" = $1`,
  },
  // Its salon messages, reactions and pins included. The pinned ones are read back
  // ({@link ERASED_PINS_SQL}) BEFORE this runs, so the salons can be told their pin is gone.
  { label: 'channel_messages', sql: `DELETE FROM channel_messages WHERE "authorId" = $1` },
  {
    label: 'channel_message_client_tombstones',
    sql: `DELETE FROM channel_message_client_tombstones WHERE "authorId" = $1`,
  },
  // The salon messages it was NAMED in, until read (migration 203). Matched by the stored id.
  {
    label: 'channel_unread_mentions',
    sql: `DELETE FROM channel_unread_mentions WHERE "userId" = $1`,
  },
  // Its vote on somebody else's salon poll.
  {
    label: 'channel_poll_votes',
    sql: `UPDATE channel_messages
             SET metadata = jsonb_set(metadata, '{poll,votesByUser}',
                                      (metadata #> '{poll,votesByUser}') - $1)
           WHERE jsonb_typeof(metadata #> '{poll,votesByUser}') = 'object'
             AND (metadata #> '{poll,votesByUser}') ? $1`,
  },
  // Its bookings: a personal space deleted, the coming ones cancelled, the history tombstoned.
  ...BOOKINGS_ERASURE_STATEMENTS,
  // Its lives: ended and anonymised, for the live sweep to delete; its removals by others, deleted.
  ...LIVES_ERASURE_STATEMENTS,

  // Anonymised (purchase_records and product_checkouts above, before the tags)
  {
    label: 'webhook_deliveries',
    // THE ROWS THAT ARE FINAL ARE ANONYMISED, THE ONES STILL OWED ARE MARKED: a top-up still owed
    // (`pending`, or `failed` with an automatic retry due) was offered for delivery before the
    // erasure (`deliverOwedTopUpsBeforeErasure`) and keeps its payer's id so a send can still name
    // the person Le Cercle credits - anonymised, it would credit '[deleted]', which no sign-in
    // claims. It gets `erasedAt`, and the settlement anonymises it the moment it is final
    // (`closeErasedDelivery`): no later pass is needed. FINAL now: `delivered`; `failed` with no
    // retry due (it waits for a human, who cannot credit a person who is gone, and is never re-sent:
    // a hand settlement at Le Cercle would credit twice); and `parked`, closed as such (Le Cercle
    // holds the money for a member who will never claim it, and a re-send for ever would name an
    // erased id). One statement, so a row is either settled before it (anonymised here) or after it
    // (anonymised by the settlement, which sees `erasedAt`).
    sql: `UPDATE webhook_deliveries SET
      "erasedAt" = COALESCE("erasedAt", now()),
      "userId" = CASE WHEN ${ERASED_DELIVERY_FINAL} THEN $2 ELSE "userId" END,
      "lastError" = CASE WHEN status = 'parked' THEN '${PARKED_CLOSED_AT_ERASURE}' ELSE "lastError" END,
      "nextAttemptAt" = CASE WHEN status = 'parked' THEN NULL ELSE "nextAttemptAt" END,
      status = CASE WHEN status = 'parked' THEN 'failed' ELSE status END
      WHERE "userId" = $1`,
  },
  // A place on a form's WAITING LIST is the person's alone and carries no payment: it is deleted, as
  // leaving the list deletes it (`FormsService.leaveWaitlist`, principle 1) - anonymised instead, it
  // would be promoted later into a registration nobody holds, keeping a seat for ever. The forms are
  // locked FIRST (their seat lock, `lockFormSeats`, in id order), so a promotion never counts a free
  // place and then finds its first in line gone: it runs wholly before this delete, and the row is
  // then a registration, anonymised below like any other, or wholly after. No cycle with an
  // association delete: it takes its association, then its forms, and this erasure writes nothing
  // of an association it did not lock first (`ERASURE_ASSOCIATION_LOCK_SQL`) after these forms.
  {
    label: 'submissions_waiting_forms_locked',
    sql: `SELECT f.id FROM forms f
           WHERE f.id IN (SELECT "formId" FROM submissions WHERE "userId" = $1 AND "paymentStatus" = 'waiting')
           ORDER BY f.id FOR UPDATE OF f`,
  },
  {
    label: 'submissions_waiting',
    sql: `DELETE FROM submissions WHERE "userId" = $1 AND "paymentStatus" = 'waiting'`,
  },
  // The answers go, the row stays: it is a seat the form counted and, when paid, a payment record.
  {
    label: 'submissions',
    sql: `UPDATE submissions SET "userId" = NULL, answers = '{}'::jsonb, "respondentIdentity" = NULL, "seatNames" = NULL,
           "reviewStatus" = NULL, "reviewNote" = NULL, "reviewedAt" = NULL, "reviewedBy" = NULL
           WHERE "userId" = $1`,
  },
  {
    label: 'submissions_reviewed_by',
    sql: `UPDATE submissions SET "reviewedBy" = $2 WHERE "reviewedBy" = $1`,
  },
  {
    label: 'submissions_settled_by',
    sql: `UPDATE submissions SET "paymentSettledBy" = $2 WHERE "paymentSettledBy" = $1`,
  },
  { label: 'forms', sql: `UPDATE forms SET "ownerId" = $2 WHERE "ownerId" = $1` },
  // The pictures the account uploaded for quiz questions: first the questions (and the frozen
  // questions of a game not yet swept) stop showing them, then the rows go - the media service
  // deletes the blobs the account owned (`removeAllOwnedBy`). Idempotent: a second run finds no row.
  {
    label: 'quiz_question_images_in_questions',
    sql: `UPDATE quiz_questions
             SET config = (config - 'imageUrl') - 'imageAlt'
           WHERE config ->> 'imageUrl' IN (
             SELECT '/api/media/public/' || "mediaId"::text
               FROM quiz_question_images WHERE "uploaderId" = $1)`,
  },
  {
    label: 'quiz_question_images_in_games',
    sql: `UPDATE quiz_games g
             SET questions = (
               SELECT COALESCE(jsonb_agg(
                        CASE WHEN e #>> '{config,imageUrl}' IN (
                               SELECT '/api/media/public/' || "mediaId"::text
                                 FROM quiz_question_images WHERE "uploaderId" = $1)
                             THEN jsonb_set(e, '{config}', ((e -> 'config') - 'imageUrl') - 'imageAlt')
                             ELSE e END
                        ORDER BY ord), '[]'::jsonb)
                 FROM jsonb_array_elements(g.questions) WITH ORDINALITY AS t(e, ord))
           WHERE g.questions @> ANY (
             SELECT jsonb_build_array(jsonb_build_object('config', jsonb_build_object(
                      'imageUrl', '/api/media/public/' || "mediaId"::text)))
               FROM quiz_question_images WHERE "uploaderId" = $1)`,
  },
  // The same for the picture of an answer choice (`config.answers[].imageUrl`, no alternative of its own).
  {
    label: 'quiz_question_images_in_answers',
    sql: `UPDATE quiz_questions
             SET config = jsonb_set(config, '{answers}', (
               SELECT COALESCE(jsonb_agg(
                        CASE WHEN a ->> 'imageUrl' IN (
                               SELECT '/api/media/public/' || "mediaId"::text
                                 FROM quiz_question_images WHERE "uploaderId" = $1)
                             THEN a - 'imageUrl' ELSE a END
                        ORDER BY ord), '[]'::jsonb)
                 FROM jsonb_array_elements(config -> 'answers') WITH ORDINALITY AS t(a, ord)))
           WHERE jsonb_typeof(config -> 'answers') = 'array'
             AND EXISTS (
               SELECT 1 FROM jsonb_array_elements(config -> 'answers') AS x(a)
                WHERE a ->> 'imageUrl' IN (
                  SELECT '/api/media/public/' || "mediaId"::text
                    FROM quiz_question_images WHERE "uploaderId" = $1))`,
  },
  {
    label: 'quiz_question_images_in_game_answers',
    sql: `UPDATE quiz_games g
             SET questions = (
               SELECT COALESCE(jsonb_agg(
                        CASE WHEN jsonb_typeof(e #> '{config,answers}') = 'array' THEN
                          jsonb_set(e, '{config,answers}', (
                            SELECT COALESCE(jsonb_agg(
                                     CASE WHEN a ->> 'imageUrl' IN (
                                            SELECT '/api/media/public/' || "mediaId"::text
                                              FROM quiz_question_images WHERE "uploaderId" = $1)
                                          THEN a - 'imageUrl' ELSE a END
                                     ORDER BY aord), '[]'::jsonb)
                              FROM jsonb_array_elements(e #> '{config,answers}')
                                   WITH ORDINALITY AS u(a, aord)))
                        ELSE e END
                        ORDER BY ord), '[]'::jsonb)
                 FROM jsonb_array_elements(g.questions) WITH ORDINALITY AS t(e, ord))
           WHERE g.questions @> ANY (
             SELECT jsonb_build_array(jsonb_build_object('config', jsonb_build_object(
                      'answers', jsonb_build_array(jsonb_build_object(
                        'imageUrl', '/api/media/public/' || "mediaId"::text)))))
               FROM quiz_question_images WHERE "uploaderId" = $1)`,
  },
  {
    label: 'quiz_question_images',
    sql: `DELETE FROM quiz_question_images WHERE "uploaderId" = $1`,
  },
  { label: 'quizzes', sql: `UPDATE quizzes SET "ownerId" = $2 WHERE "ownerId" = $1` },
  { label: 'quiz_players', sql: `DELETE FROM quiz_players WHERE "userId" = $1` },
  { label: 'quiz_games', sql: `UPDATE quiz_games SET "hostId" = $2 WHERE "hostId" = $1` },
  {
    label: 'vss_dispositifs_root',
    sql: `UPDATE vss_dispositifs SET "rootUserId" = $2 WHERE "rootUserId" = $1`,
  },
  {
    label: 'vss_dispositifs_creator',
    sql: `UPDATE vss_dispositifs SET "createdBy" = $2 WHERE "createdBy" = $1`,
  },
  {
    label: 'form_item_images',
    sql: `UPDATE form_item_images SET "uploaderId" = $2 WHERE "uploaderId" = $1`,
  },
  // Unique per row: `idx_partnership_codes_card_claimant` is UNIQUE (cardId, claimedByUserId) WHERE
  // claimedByUserId IS NOT NULL, so two erased accounts on one card would collide on a constant -
  // and the transaction, the job and the person's sign-in with it, would fail for ever.
  {
    label: 'partnership_codes',
    sql: `UPDATE partnership_codes SET "claimedByUserId" = '[deleted]:' || id::text WHERE "claimedByUserId" = $1`,
  },
  {
    label: 'reports_reporter',
    sql: `UPDATE content_reports SET "reporterId" = $2 WHERE "reporterId" = $1`,
  },
  {
    label: 'reports_reviewer',
    sql: `UPDATE content_reports SET "reviewedBy" = $2 WHERE "reviewedBy" = $1`,
  },
  {
    label: 'reports_reported',
    sql: `UPDATE content_reports SET "reportedUserId" = $2 WHERE "reportedUserId" = $1`,
  },
  { label: 'read_grants_by', sql: `UPDATE read_grants SET granted_by = $2 WHERE granted_by = $1` },
  {
    label: 'space_pins_by',
    sql: `UPDATE post_space_pins SET pinned_by = $2 WHERE pinned_by = $1`,
  },
  {
    label: 'read_grant_journal',
    sql: `UPDATE read_grant_journal SET user_id = $2 WHERE user_id = $1`,
  },
  {
    label: 'read_grant_journal_actor',
    sql: `UPDATE read_grant_journal SET actor = $2 WHERE actor = $1`,
  },
  {
    label: 'dependency_journal_actor',
    sql: `UPDATE dependency_journal SET actor = $2 WHERE actor = $1`,
  },
  {
    label: 'grid_journal_actor',
    sql: `UPDATE grid_journal SET actor = $2 WHERE actor = $1`,
  },
  {
    label: 'calendar_created',
    sql: `UPDATE association_calendar_events SET "createdBy" = $2 WHERE "createdBy" = $1`,
  },
  {
    label: 'calendar_validated',
    sql: `UPDATE association_calendar_events SET "validatedBy" = $2 WHERE "validatedBy" = $1`,
  },
  {
    label: 'calendar_rejected',
    sql: `UPDATE association_calendar_events SET "rejectedBy" = $2 WHERE "rejectedBy" = $1`,
  },
  {
    label: 'calendar_decided',
    sql: `UPDATE association_calendar_event_decisions SET decided_by = $2 WHERE decided_by = $1`,
  },
  {
    label: 'calendar_move_decided',
    sql: `UPDATE association_calendar_exception_decisions SET decided_by = $2 WHERE decided_by = $1`,
  },
  {
    label: 'documents',
    sql: `UPDATE association_documents SET "uploadedBy" = $2 WHERE "uploadedBy" = $1`,
  },
  { label: 'associations', sql: `UPDATE associations SET "createdBy" = $2 WHERE "createdBy" = $1` },
  {
    label: 'poster_projects',
    sql: `UPDATE poster_projects SET "createdBy" = $2 WHERE "createdBy" = $1`,
  },
  {
    label: 'workspace_invites',
    sql: `UPDATE workspace_invites SET "createdBy" = $2 WHERE "createdBy" = $1`,
  },
  {
    label: 'channel_workspaces',
    sql: `UPDATE channel_workspaces SET "createdBy" = $2 WHERE "createdBy" = $1`,
  },
  {
    label: 'sealed_nickname_minters',
    sql: `UPDATE sealed_nickname_records SET "minterUserId" = $2 WHERE "minterUserId" = $1`,
  },
  {
    label: 'channel_member_nickname_setters',
    sql: `UPDATE channel_members SET "nicknameSetBy" = $2 WHERE "nicknameSetBy" = $1`,
  },
  { label: 'tags_granted', sql: `UPDATE user_tags SET "grantedBy" = $2 WHERE "grantedBy" = $1` },
  {
    label: 'purchase_closings',
    sql: `UPDATE purchase_record_closings SET "closedByUserId" = $2 WHERE "closedByUserId" = $1`,
  },
  {
    label: 'lydia_refunds_requested_by',
    sql: `UPDATE lydia_refunds SET "requestedByUserId" = $2 WHERE "requestedByUserId" = $1`,
  },
  {
    label: 'lydia_refunds_resolved_by',
    sql: `UPDATE lydia_refunds SET "resolvedByUserId" = $2 WHERE "resolvedByUserId" = $1`,
  },
  {
    label: 'payment_delegation_acceptances_accepted_by',
    sql: `UPDATE payment_delegation_acceptances SET "acceptedByUserId" = $2 WHERE "acceptedByUserId" = $1`,
  },
  {
    label: 'moderation_muted',
    sql: `UPDATE user_moderation SET "mutedBy" = $2 WHERE "mutedBy" = $1`,
  },
  // Unique per row: `UQ_moderation_journal_read` is UNIQUE (actorId, targetKind, targetId) for the
  // moderation reads, so two erased moderators who read the same post would collide on a constant.
  {
    label: 'moderation_journal_actor',
    sql: `UPDATE moderation_journal SET "actorId" = '[deleted]:' || id::text WHERE "actorId" = $1`,
  },
  {
    label: 'moderation_journal_place_author',
    sql: `UPDATE moderation_journal SET "placeAuthorId" = $2 WHERE "placeAuthorId" = $1`,
  },
  {
    label: 'moderation_journal_target_person',
    sql: `UPDATE moderation_journal SET "targetId" = $2 WHERE "targetKind" = 'user' AND "targetId" = $1`,
  },
  {
    label: 'reviewer_granted',
    sql: `UPDATE document_reviewer_grants SET "grantedBy" = $2 WHERE "grantedBy" = $1`,
  },
  {
    label: 'minesweeper_banned',
    sql: `UPDATE minesweeper_bans SET "bannedBy" = $2 WHERE "bannedBy" = $1`,
  },
  // `simple-array`: comma-joined text, ids stored lower-cased (`ChannelService.stripFromChannels`).
  // NOT a departure, deliberately: the salons of every community the account was still in were left
  // through `ChannelService.removeFromWorkspace` (step 1 of the erasure route), which cut their key
  // groups and stripped these lists in its own departure. What remains here is a grant in a salon of
  // a community the account had already left - a name no key group can act on, because a salon's
  // group entitles only members of its community (`isDistributionGroupEntitled`) and that earlier
  // departure already cut its seats. So there is no key distribution to cut, only the name to drop.
  // It is an access write all the same, so it raises `accessRevision` like every other one: a
  // settings panel still showing the name must not rewrite the list as if it had not changed.
  {
    label: 'channel_allowed_users',
    sql: `UPDATE channels
             SET "allowedUsers" = array_to_string(
                   array_remove(string_to_array("allowedUsers", ','), lower($1)), ','),
                 "accessRevision" = "accessRevision" + 1
           WHERE lower($1) = ANY(string_to_array("allowedUsers", ','))`,
  },
  // LOCK ORDER (sealed-names E1b): the plaintext rows BEFORE sealed_state_records, everywhere. This
  // list updates `channel_workspaces` ("channel_workspaces", above) and then `channels`
  // ("channel_allowed_users", above), and ONLY THEN stamps the records, so it is the LAST statement
  // touching either plaintext table: a confirm holds a salon `FOR SHARE` then its record, and a stamp
  // placed before the salon update was a 40P01 cycle with it. Keep it after every such statement.
  // A sealed state record outlives its erased minter, but not for ever: the stamp starts the 30 days
  // a present holder has to re-seal it (the new row carries none), after which the daily sweep
  // erases it to a counter-only tombstone (migration 241 and 242; `SealedStateWriterService.sweepOnce`). `minterUserId` stays: the
  // sealed header binds it.
  {
    label: 'sealed_state_records_minter',
    sql: `UPDATE sealed_state_records SET "minterErasedAt" = now() WHERE "minterUserId" = $1 AND "minterErasedAt" IS NULL`,
  },
  // Its mention on OTHER people's posts: the column (comma-joined, ids compared lower-cased) ...
  {
    label: 'post_mentions',
    sql: `UPDATE posts
             SET mentions = COALESCE((SELECT string_agg(m, ',' ORDER BY n)
                                        FROM unnest(string_to_array(mentions, ',')) WITH ORDINALITY AS t(m, n)
                                       WHERE lower(m) <> lower($1)), '')
           WHERE lower($1) = ANY(string_to_array(lower(mentions), ','))`,
  },
  // ... and the `@[id]` token the text carries, which a reader renders as the person's name.
  {
    label: 'post_mention_tokens',
    // The id is regex-escaped (every non-alphanumeric character), the match is case-insensitive.
    sql: String.raw`UPDATE posts
             SET markdown = regexp_replace(markdown,
                   '@\[' || regexp_replace($1, '([^0-9a-zA-Z])', '\\\1', 'g') || '\]',
                   '@[deleted]', 'gi')
           WHERE position(lower('@[' || $1 || ']') in lower(markdown)) > 0`,
  },
  // A reaction is one key of a map: removed in place, no row needs reading.
  {
    label: 'reactions',
    sql: `UPDATE posts SET reactions = reactions - $1 WHERE reactions ? $1`,
  },
  // Migration 244: who changed a Lydia credential or key, and who acted on an account's journal.
  {
    label: 'lydia_account_events',
    sql: `UPDATE lydia_account_events SET actor = NULL WHERE actor = $1`,
  },
  {
    label: 'lydia_platform_credentials_changed_by',
    sql: `UPDATE lydia_platform_credentials SET "changedBy" = $2 WHERE "changedBy" = $1`,
  },
  {
    label: 'lydia_business_key_status_changed_by',
    sql: `UPDATE lydia_business_key_status SET "changedBy" = NULL WHERE "changedBy" = $1`,
  },
];

/**
 * The statements that write PROPOSALS (and the republications they produced), run LAST - after the
 * scrub of other people's posts. Every other writer of a proposal locks the post first and the
 * proposal second (an acceptance: `ProposalsService.lockInOrder`; a hide; a post delete through its
 * trigger); an erasure that took a proposal first and then a post the account reacted to deadlocked
 * against an acceptance holding that post (`40P01`, the erasure aborted).
 *
 * A pending person-addressed request the account ASKED (D38b) is voided, not anonymised: its asker
 * no longer speaks for the association, so it could only ever end in `PROPOSAL_SENDER_GONE`. The
 * row turns `withdrawn` with `decidedBy` = `'[voided]'` - `PROPOSAL_VOIDED_BY`, a literal here
 * because a statement binds only `$1` and `$2` (asserted by the spec). Its bell row needs no
 * statement here: the announce writes it with `actorId` = the asker (`announce`), so the head's
 * `post_notifications` statement (`"actorId" = $1`) has already deleted it.
 */
export const ERASURE_PROPOSAL_STATEMENTS: readonly ErasureStatement[] = [
  {
    label: 'proposals_voided',
    sql: `UPDATE proposals SET status = 'withdrawn', "decidedBy" = '[voided]', "decidedAt" = now()
           WHERE "proposedBy" = $1 AND kind = 'repost-personal' AND status = 'pending'`,
  },
  {
    label: 'republications',
    sql: `UPDATE post_republications SET "republishedBy" = $2 WHERE "republishedBy" = $1`,
  },
  {
    label: 'proposals_proposed',
    sql: `UPDATE proposals SET "proposedBy" = $2 WHERE "proposedBy" = $1`,
  },
  {
    label: 'proposals_decided',
    sql: `UPDATE proposals SET "decidedBy" = $2 WHERE "decidedBy" = $1`,
  },
  {
    label: 'association_requests_decided',
    sql: `UPDATE association_creation_requests SET "decidedBy" = $2 WHERE "decidedBy" = $1`,
  },
  // The republication requests addressed to the account (D38b). Its personal posts are deleted by
  // `posts` and migration 096's trigger takes their requests along; this names the column itself, so
  // a request whose post outlived that (none can, by the trigger) is still not left addressed to it.
  { label: 'proposals_to_user', sql: `DELETE FROM proposals WHERE "toUserId" = $1` },
];

/**
 * THE ERASURE'S FIRST STATEMENT: every association whose rows it will write, locked in id order.
 *
 * An association delete (`AssociationsService.remove`) takes its association `FOR UPDATE` FIRST,
 * then deletes what hangs off it: its events, its forms, its members, the readers' bells on it, then
 * the row's cascade (role history, push mutes, proposals, republications, booking spaces and
 * everything under them). The
 * erasure writes those same rows, and used to reach the association only at
 * `UPDATE associations SET "createdBy"`. So an erasure holding the account's member row of X, and a
 * delete of X holding X and its events, waited on each other (`40P01`, reproduced on PostgreSQL 18).
 * Taking every such association first puts the two in one order: whichever comes second waits
 * holding nothing. The set is EVERY association one of the erasure's writes reaches through a row
 * the delete removes - a missing source reopens the cycle for the rows it would have named.
 * A post's own `associationId` is not a source (no foreign key: the delete never writes a post), but
 * what hangs off a post or a form the erasure deletes IS: the republications of its personal posts
 * (`DELETE FROM posts` cascades into them) and its respondent rows of an association's forms.
 *
 * `FOR NO KEY UPDATE`: it conflicts with the delete's `FOR UPDATE` (the edge that matters), it is the
 * lock `UPDATE associations SET "createdBy"` takes later anyway (no upgrade), and it does NOT
 * conflict with a proposal decision's `KEY SHARE`, so a decision is not serialised behind an
 * erasure. Ordered by id, so two erasures sharing associations take them in one order too.
 *
 * It also serialises the erasure with the LAST-MANAGER GUARD of a member write
 * (`AssociationsService.underMemberLock`, `FOR UPDATE` of one association before any member row):
 * the guard's count never races the `association_members` delete below. The erasure is not refused
 * by that guard - erasing the last manager leaves none, recovered by a super-admin or the platform
 * admin (association-permissions.md).
 */
export const ERASURE_ASSOCIATION_LOCK_SQL = `SELECT a.id FROM associations a
  WHERE a.id::text IN (
    SELECT id::text FROM associations WHERE "createdBy" = $1
    UNION SELECT "associationId"::text FROM association_members WHERE "userId" = $1
    UNION SELECT association_id::text FROM association_role_history WHERE user_id = $1
    UNION SELECT "targetId" FROM account_bells WHERE "userId" = $1 AND "targetKind" = 'association'
    UNION SELECT "associationId"::text FROM association_calendar_events
           WHERE "createdBy" = $1 OR "validatedBy" = $1 OR "rejectedBy" = $1
    UNION SELECT e."associationId"::text FROM association_calendar_events e
            JOIN association_calendar_event_decisions d ON d.event_id = e.id WHERE d.decided_by = $1
    UNION SELECT e2."associationId"::text FROM association_calendar_events e2
            JOIN association_calendar_event_exceptions x ON x.event_id = e2.id
            JOIN association_calendar_exception_decisions xd ON xd.exception_id = x.id WHERE xd.decided_by = $1
    UNION SELECT "associationId"::text FROM forms WHERE "ownerId" = $1
    UNION SELECT f."associationId"::text FROM form_respondents fr
            JOIN forms f ON f.id = fr."formId" WHERE fr."userId" = $1
    UNION SELECT "fromAssociationId"::text FROM proposals
           WHERE "proposedBy" = $1 OR "decidedBy" = $1 OR "toUserId" = $1
    UNION SELECT "toAssociationId"::text FROM proposals WHERE "proposedBy" = $1 OR "decidedBy" = $1
    UNION SELECT "associationId"::text FROM post_republications WHERE "republishedBy" = $1
    UNION SELECT pr."associationId"::text FROM post_republications pr
            JOIN posts p ON p.id = pr."postId" WHERE p."authorId" = $1
    UNION SELECT "associationId"::text FROM booking_spaces WHERE "ownerId" = $1
    UNION SELECT s."associationId"::text FROM booking_resources r
            JOIN booking_spaces s ON s.id = r."spaceId" WHERE r."linkedUserId" = $1
    UNION SELECT s."associationId"::text FROM bookings b
            JOIN booking_resources r ON r.id = b."resourceId" JOIN booking_spaces s ON s.id = r."spaceId"
           WHERE b."holderId" = $1 OR b."bookedById" = $1 OR b."cancelledById" = $1
    UNION SELECT s."associationId"::text FROM booking_participants p
            JOIN bookings b ON b.id = p."bookingId" JOIN booking_resources r ON r.id = b."resourceId"
            JOIN booking_spaces s ON s.id = r."spaceId" WHERE p."userId" = $1
    UNION SELECT s."associationId"::text FROM booking_blocks k
            JOIN booking_resources r ON r.id = k."resourceId" JOIN booking_spaces s ON s.id = r."spaceId"
           WHERE k."createdById" = $1
    UNION SELECT s."associationId"::text FROM booking_files f
            JOIN booking_spaces s ON s.id = f."spaceId" WHERE f."uploaderId" = $1
  )
  ORDER BY a.id
  FOR NO KEY UPDATE OF a`;

/**
 * The account's LIVES, locked right after its associations and before any post is touched - the
 * order a live replay's publication and a cut take them (the live's row, then its replay post,
 * docs/wiki/live-replays.md). A replay being published for one of these lives commits BEFORE this
 * read returns, so every later statement sees its post; one asked after waits for the erasure and
 * then finds an erased broadcaster, which publishes nothing.
 */
export const ERASURE_LIVES_LOCK_SQL = `SELECT l.id FROM lives l WHERE l."broadcasterId" = $1
  ORDER BY l.id
  FOR UPDATE OF l`;

/**
 * The claims of queued comments and edits (migration 199), anonymised AFTER the scrub: every other
 * writer of a claim holds its POST first and the claim second (an edit, a withdrawal, a comment, the
 * delete of a post through its trigger), so the erasure must hold the posts naming the account's
 * claims before it touches a claim row ({@link CANDIDATE_POSTS_SQL} locks them with the posts it
 * scrubs). Run first, these updates held claim X while waiting for post Q, the delete of Q holding Q
 * while its trigger waited for X: a deadlock PostgreSQL ends by killing one of them.
 */
export const ERASURE_CLAIM_STATEMENTS: readonly ErasureStatement[] = [
  {
    label: 'comment_client_ids',
    sql: `UPDATE comment_client_ids SET "userId" = NULL WHERE "userId" = $1`,
  },
  {
    label: 'queued_edit_ids',
    sql: `UPDATE queued_edit_ids SET "userId" = NULL WHERE "userId" = $1`,
  },
];

/** Every statement, in the order {@link eraseSocialRows} runs them around the scrub. */
export const ERASURE_STATEMENTS: readonly ErasureStatement[] = [
  ...ERASURE_ROW_STATEMENTS,
  ...ERASURE_CLAIM_STATEMENTS,
  ...ERASURE_PROPOSAL_STATEMENTS,
];

/**
 * The parameters of one statement. Exactly the ones it uses: PostgreSQL refuses a bind that supplies
 * more parameters than the statement names ("bind message supplies 2 parameters, but prepared
 * statement requires 1"), so a `DELETE` that only names `$1` must not be handed `$2`.
 */
export function erasureParams(statement: ErasureStatement, userId: string): string[] {
  return statement.sql.includes('$2') ? [userId, DELETED_ACCOUNT] : [userId];
}

/**
 * The account's PINNED salon messages, read before they are deleted: every member's client keeps the
 * pin set it loaded, so each salon is told its pin is gone (`channel.pin`, pinned false) - otherwise
 * a phantom pin stays in the banner until the salon is reopened.
 */
export const ERASED_PINS_SQL = `SELECT id, "channelId" FROM channel_messages WHERE "authorId" = $1 AND pinned = true`;

/**
 * The media of the account's posts that STAY - the ones published as an association. media-service's
 * part of the erasure deletes every object the account uploaded except the `association` class, so
 * they are re-classed `association` first ({@link keptPostMediaIds}), and core-service runs the
 * media part only once the social part has completed (`ERASURE_TARGETS`' `after`).
 */
export const KEPT_POST_MEDIA_SQL = `SELECT m->>'mediaId' AS "mediaId"
    FROM posts p, jsonb_array_elements(p.images) m
   WHERE p."authorId" = $1 AND p."associationId" IS NOT NULL
     AND jsonb_typeof(p.images) = 'array'`;

// -- What the account left on OTHER people's posts, inside the JSONB columns ----------------------

/**
 * The posts whose comments or polls may hold the account, read and LOCKED for the scrub, in id order.
 * `$1` is {@link jsonStringLikePattern} - a candidate filter only; the scrub functions decide. `$3`
 * is the account itself: the posts naming one of ITS claims are locked too, though they have
 * nothing to scrub (a comment it deleted), so every claim row the erasure then writes is under its
 * post's lock ({@link ERASURE_CLAIM_STATEMENTS}).
 *
 * `FOR NO KEY UPDATE` is enough HERE: it only rewrites `comments` and `polls`, and every row it reads
 * is already held `FOR UPDATE` by {@link ERASURE_POST_LOCK_SQL} (it is that statement's subset).
 */
export const CANDIDATE_POSTS_SQL = `SELECT id, comments, polls FROM posts
  WHERE comments::text LIKE $1 OR polls::text LIKE $1 OR comments::text ILIKE $2
     OR id IN (SELECT "postId" FROM comment_client_ids WHERE "userId" = $3
               UNION SELECT "postId" FROM queued_edit_ids WHERE "userId" = $3)
  ORDER BY id
  FOR NO KEY UPDATE`;

/**
 * Writes one scrubbed post back: `$1` id, `$2` comments JSON, `$3` polls JSON - either NULL when that
 * column did not change, so an unchanged column is never rewritten from a copy. A JSON `null` is
 * refused the same way: the readers expand these columns as arrays (`jsonb_array_elements`), and a
 * `null` written there would break every one of them.
 */
export const WRITE_SCRUBBED_POST_SQL = `UPDATE posts
    SET comments = COALESCE(NULLIF($2::jsonb, 'null'::jsonb), comments),
        polls = COALESCE(NULLIF($3::jsonb, 'null'::jsonb), polls)
  WHERE id = $1`;

/**
 * EVERY post the erasure will write, locked in id order BEFORE any statement writes one. The row
 * statements rewrite other people's posts in scan order (a mention, an `@[id]` token, a reaction,
 * a replay, a deleted author's post) and the scrub then locks the candidates in id order: two
 * erasures, or an erasure and a reel-retention pass, each holding a post the other still wanted
 * could wait in a circle (`40P01`). One id-ordered `FOR UPDATE` over the union of every predicate
 * makes the order the same for everyone. `$1` is the account, `$2` {@link jsonStringLikePattern},
 * `$3` {@link mentionLikePattern}: the same predicates as the statements and
 * {@link CANDIDATE_POSTS_SQL}, which then re-locks what is already held.
 *
 * `FOR UPDATE`, NOT `FOR NO KEY UPDATE`, for every post (lead's decision, round 6): the erasure also
 * DELETEs the account's own posts later, and with the weaker lock a third transaction's `KEY SHARE`
 * (the insert of a foreign-key child on an own post: `post_space_pins`, `post_engagement_notices`,
 * `post_audiences`, `member_repost_notices`, `post_republications`) turns the row's xmax into a
 * multixact, and the later DELETE then queues for its tuple lock behind a writer that waits for
 * this very transaction: a `40P01` in theory. `FOR UPDATE` conflicts with `KEY SHARE` up front, so
 * the DELETE needs no upgrade. THE PRICE: for the erasure's duration (one transaction) no foreign-key
 * child can be inserted on those posts - the account's own posts and those naming it, to be
 * measured on dev with the prod copy. Correctness over throughput: an erasure is rare.
 *
 * COST, written down: the predicate list has no index that serves it (a `lower()` of a comma list, a
 * `position()` in the markdown, a jsonb key test, two `::text LIKE` scans), so this is ONE FULL SCAN
 * of `posts` per erasure, the same scan the row statements and the candidate read already made one
 * by one (now once). It then HOLDS the matching rows until the transaction ends: expected to be the
 * account's own posts plus those naming it (tens, a few thousand for a heavy author), to be measured
 * on dev with the prod copy. An erasure is rare; the hold is the price of the one lock order.
 */
export const ERASURE_POST_LOCK_SQL = `SELECT id FROM posts
  WHERE "authorId" = $1
     OR lower($1) = ANY(string_to_array(lower(mentions), ','))
     OR position(lower('@[' || $1 || ']') in lower(markdown)) > 0
     OR reactions ? $1
     OR (kind = 'replay' AND "liveId" IN (SELECT id FROM lives WHERE "broadcasterId" = $1))
     OR comments::text LIKE $2 OR polls::text LIKE $2 OR comments::text ILIKE $3
     OR id IN (SELECT "postId" FROM comment_client_ids WHERE "userId" = $1
               UNION SELECT "postId" FROM queued_edit_ids WHERE "userId" = $1)
  ORDER BY id
  FOR UPDATE`;

/** A stored comment. The column is `jsonb`, so the shape is open. */
type StoredComment = Record<string, any> & {
  id: string;
  userId?: string;
  parentId?: string | null;
};

/** The `@[id]` mention token of the account, matched case-insensitively with the id escaped. */
export function mentionTokenRe(userId: string): RegExp {
  const escaped = userId.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);
  return new RegExp(`@\\[${escaped}\\]`, 'gi');
}

/** The ILIKE pattern finding comments that carry the account's mention token (a candidate filter). */
export function mentionLikePattern(userId: string): string {
  return `%@[${userId.replace(/[\\%_]/g, (c) => `\\${c}`)}]%`;
}

/**
 * The comments of one post without the erased account: its own comments are removed, its likes
 * are removed from everyone else's, and a reply to a removed comment is RE-PARENTED to the nearest
 * surviving ancestor (or the top level) rather than deleted - another person's reply is theirs.
 *
 * @returns the new array, and whether anything changed (so an untouched post is not rewritten).
 */
export function scrubComments(
  comments: unknown,
  userId: string
): { comments: unknown; changed: boolean } {
  if (!Array.isArray(comments)) return { comments, changed: false };
  const all = comments as StoredComment[];
  const byId = new Map(all.map((c) => [c.id, c]));
  // A comment written AS an association belongs to it, not to its writer (the rule posts follow):
  // it stays, and only the account is let go of.
  const asAssociation = (c: StoredComment) => !!c.associationId;
  const removed = new Set(
    all.filter((c) => c.userId === userId && !asAssociation(c)).map((c) => c.id)
  );
  let changed = removed.size > 0;

  const survivingParent = (parentId: string | null | undefined): string | null => {
    let current = parentId ?? null;
    // Bounded by the number of comments, so a cycle in stored data cannot hang the erasure.
    for (let hops = 0; current && removed.has(current) && hops <= all.length; hops++) {
      current = byId.get(current)?.parentId ?? null;
    }
    return current && removed.has(current) ? null : current;
  };

  const kept = all
    .filter((c) => !removed.has(c.id))
    .map((c) => {
      let next = c;
      if (Array.isArray(c.likes) && c.likes.includes(userId)) {
        next = { ...next, likes: c.likes.filter((id: string) => id !== userId) };
        changed = true;
      }
      if (c.userId === userId && asAssociation(c)) {
        next = { ...next, userId: '' };
        changed = true;
      }
      if (c.parentId && removed.has(c.parentId)) {
        next = { ...next, parentId: survivingParent(c.parentId) };
        changed = true;
      }
      // A mention of the account inside somebody else's comment text.
      if (typeof c.text === 'string') {
        const text = c.text.replace(mentionTokenRe(userId), '@[deleted]');
        if (text !== c.text) {
          next = { ...next, text };
          changed = true;
        }
      }
      return next;
    });
  // A moderation tombstone is kept only for the replies under it: one whose last reply was the
  // account's goes too, as on any delete that empties it (`pruneEmptyTombstones`).
  const { comments: pruned, pruned: gone } = pruneEmptyTombstones(kept as RemovableComment[]);
  if (gone.length > 0) changed = true;
  return { comments: pruned, changed };
}

/**
 * The polls of one post without the erased account's votes.
 *
 * A NAMED poll loses the vote (the tally drops by one): the vote is the account's data and the poll
 * kept who cast it. An ANONYMOUS poll keeps its tally - it never recorded which option was this
 * account's, so nothing can be subtracted - and loses the account from `voters`.
 */
export function scrubPolls(polls: unknown, userId: string): { polls: unknown; changed: boolean } {
  if (!Array.isArray(polls)) return { polls, changed: false };
  let changed = false;
  const next = polls.map((poll: Record<string, any>) => {
    if (!poll || typeof poll !== 'object') return poll;
    let out = poll;
    if (Array.isArray(poll.voters) && poll.voters.includes(userId)) {
      out = { ...out, voters: poll.voters.filter((v: string) => v !== userId) };
      changed = true;
    }
    if (Array.isArray(poll.options)) {
      const options = poll.options.map((o: Record<string, any>) =>
        Array.isArray(o?.votes) && o.votes.includes(userId)
          ? { ...o, votes: o.votes.filter((v: string) => v !== userId) }
          : o
      );
      if (options.some((o: unknown, i: number) => o !== poll.options[i])) {
        out = { ...out, options };
        changed = true;
      }
    }
    if (
      poll.votesByUser &&
      typeof poll.votesByUser === 'object' &&
      Object.prototype.hasOwnProperty.call(poll.votesByUser, userId)
    ) {
      out = {
        ...out,
        votesByUser: Object.fromEntries(
          Object.entries(poll.votesByUser).filter(([voter]) => voter !== userId)
        ),
      };
      changed = true;
    }
    return out;
  });
  return { polls: next, changed };
}

/**
 * [LEGACY] A stored publication with a directory entry that prints a roster LINE and carries no
 * `members` - published by a client older than the structured roster (2026-11-14). Such a line
 * names people by NAME (or, for a member with no display name, by raw account id) and no id the
 * erasure can search: whoever left an association before erasing their account is in it too. So
 * the FIRST erasure after it blanks every such line, in every map ({@link settleCarteDirectory}).
 * A blanked line no longer matches. Written defensively: a stored document of an older schema (no
 * directory, no zones) matches nothing and fails nothing. Removal condition and count query:
 * docs/wiki/legacy-compatibility.md.
 */
const LEGACY_DIRECTORY_LINE = `(publication IS NOT NULL AND EXISTS (
    SELECT 1
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(publication #> '{directory,zones}') = 'array'
                                     THEN publication #> '{directory,zones}' ELSE '[]'::jsonb END) z,
           jsonb_array_elements(CASE WHEN jsonb_typeof(z.value -> 'assos') = 'array'
                                     THEN z.value -> 'assos' ELSE '[]'::jsonb END) a
     WHERE a.value -> 'members' IS NULL
       AND COALESCE(a.value ->> 'line', '') <> ''))`;

/**
 * Every map the erasure will write: the ones the account created (`createdBy` is anonymised by a
 * row statement), the ones whose layout or publication names its id, and the ones holding a
 * legacy directory line ({@link LEGACY_DIRECTORY_LINE}). `$1` account, `$2`
 * {@link jsonStringLikePattern}.
 */
const ERASURE_CARTES_TOUCHED = `"createdBy" = $1 OR layout::text LIKE $2 OR publication::text LIKE $2
     OR ${LEGACY_DIRECTORY_LINE}`;

/**
 * THE MAP LOCKS, TAKEN BEFORE ANY ROW STATEMENT, IN THE ORDER A PUBLISH TAKES THEM: first the
 * `spaces` row of every map the erasure will write (this statement), then those maps themselves
 * ({@link ERASURE_CARTES_LOCK_SQL}), each set ordered by id - and both before the row statements
 * delete the account's memberships, which a publish and a save read `FOR KEY SHARE` after taking
 * their space or map (`PosterService.currentMembership`, where the whole lock graph is written).
 *
 * `PosterService.publish` locks its space's row, then writes the space's previous live map, then its
 * own. Without this, the erasure's `UPDATE poster_projects SET "createdBy"` held map A while the
 * scrub waited for map B, and a publish holding the space and B waited for A (`40P01`). With it,
 * whichever of the two comes second waits on the space row holding no map. A save
 * (`PosterService.update`) locks its one map row first; for a map in this set, whichever comes
 * second waits there holding nothing.
 *
 * `FOR NO KEY UPDATE` throughout: a space row is not deleted nor its key changed (the lock a publish
 * takes), and a map's writes here change no key, so the foreign keys that point at either are not
 * blocked. A map with no space is locked by the second statement only - it can never be published.
 * Taken AFTER {@link ERASURE_ASSOCIATION_LOCK_SQL}: an association delete writes the spaces it
 * governed (`"bdeAssociationId"` is set NULL), so it too goes association first, space second.
 * A space shown by several touched maps comes back once per map; locking a row twice takes nothing.
 */
export const ERASURE_CARTE_SPACES_LOCK_SQL = `SELECT s.id FROM poster_projects p
  JOIN spaces s ON s.id = p."spaceId"
  WHERE ${ERASURE_CARTES_TOUCHED}
  ORDER BY s.id
  FOR NO KEY UPDATE OF s`;

/** The maps of {@link ERASURE_CARTE_SPACES_LOCK_SQL}, locked after their spaces, ordered by id. */
export const ERASURE_CARTES_LOCK_SQL = `SELECT id FROM poster_projects
  WHERE ${ERASURE_CARTES_TOUCHED}
  ORDER BY id
  FOR NO KEY UPDATE`;

/**
 * The maps ("Carte de la vie asso") the scrub reads: the layout or published document may name the
 * account's id (`$1`, {@link jsonStringLikePattern} - a candidate filter only,
 * {@link scrubCarteDocument} decides), or the publication holds a legacy line. Nearly always already
 * locked by {@link ERASURE_CARTES_LOCK_SQL} in the same mode, so this takes nothing new. A map that
 * came to name the account AFTER that lock - a save that read the membership before the DELETE, and
 * committed - is locked here; if a second save of that same map holds its row while waiting on the
 * deleted membership, the two wait on each other and PostgreSQL aborts one (the one interleaving
 * `PosterService.currentMembership` names: the save is retried by the editor, the erasure by
 * core-service's queue).
 */
export const CANDIDATE_CARTES_SQL = `SELECT id, layout, publication FROM poster_projects
  WHERE layout::text LIKE $1 OR publication::text LIKE $1 OR ${LEGACY_DIRECTORY_LINE}
  ORDER BY id
  FOR NO KEY UPDATE`;

/**
 * Writes one scrubbed map back: `$1` id, `$2` layout JSON, `$3` publication JSON - either NULL when
 * that document did not change, so an unchanged one is never rewritten from a copy (and a map that
 * is not live keeps its NULL publication). A rewritten publication loses its fingerprint: the
 * editor's fingerprint described the document as published, and NULL is its "unknown", which offers
 * an update and nothing else (`frontend/src/lib/carte/publishAction.ts`).
 */
export const WRITE_SCRUBBED_CARTE_SQL = `UPDATE poster_projects
  SET layout = COALESCE($2::jsonb, layout), publication = COALESCE($3::jsonb, publication),
      "publicationFingerprint" = CASE WHEN $3::jsonb IS NULL THEN "publicationFingerprint" END
  WHERE id = $1`;

/**
 * A map document (the editor's layout, or the published carte) without the erased account: every
 * list loses the entries that ARE the account's id (a bubble's `selectedBureau`) and the objects
 * whose `userId` is the account (a published member card, a directory roster member - the name and
 * role go with it). The walk is structural, not tied to one schema version, so a document saved by
 * an older editor is scrubbed the same way. It does not reach a printed directory line: that is
 * {@link settleCarteDirectory}'s, run after it on the publication.
 */
export function scrubCarteDocument(
  doc: unknown,
  userId: string
): { doc: unknown; changed: boolean } {
  let changed = false;
  const names = (v: unknown): boolean =>
    v === userId ||
    (typeof v === 'object' &&
      v !== null &&
      !Array.isArray(v) &&
      (v as Record<string, unknown>).userId === userId);
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      const kept = v.filter((item) => !names(item));
      if (kept.length !== v.length) changed = true;
      return kept.map(walk);
    }
    if (typeof v === 'object' && v !== null) {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([key, value]) => [key, walk(value)])
      );
    }
    return v;
  };
  const next = walk(doc);
  return { doc: changed ? next : doc, changed };
}

/**
 * A publication's directory made consistent after {@link scrubCarteDocument}: every association
 * with a roster (`members`) gets its printed line RE-DERIVED from what is left ({@link directoryLine},
 * the publish path's own); EVERY entry WITHOUT a roster - [LEGACY] a line published by a client
 * older than 2026-11-14, names and no ids - gets its line BLANKED, whoever it names: it cannot be
 * searched, so it is not kept past the first erasure ({@link LEGACY_DIRECTORY_LINE}). The map stays
 * live; that roster text is withheld until the next publication. `withheld` counts the blanked
 * lines, for the WARN line the caller writes.
 */
export function settleCarteDirectory(publication: unknown): {
  doc: unknown;
  changed: boolean;
  withheld: number;
} {
  const unchanged = { doc: publication, changed: false, withheld: 0 };
  if (!publication || typeof publication !== 'object') return unchanged;
  const directory = (publication as Record<string, unknown>).directory;
  if (!directory || typeof directory !== 'object') return unchanged;
  const zones = (directory as Record<string, unknown>).zones;
  if (!Array.isArray(zones)) return unchanged;
  let changed = false;
  let withheld = 0;
  const settle = (entry: unknown): unknown => {
    if (!entry || typeof entry !== 'object') return entry;
    const a = entry as Record<string, unknown>;
    if (Array.isArray(a.members)) {
      const line = directoryLine(a.members as { name: string; role: string }[]);
      if (line === a.line) return entry;
      changed = true;
      return { ...a, line };
    }
    if (a.line === undefined || a.line === null || a.line === '') return entry;
    changed = true;
    withheld += 1;
    return { ...a, line: '' };
  };
  const nextZones = zones.map((zone) => {
    if (!zone || typeof zone !== 'object') return zone;
    const z = zone as Record<string, unknown>;
    return Array.isArray(z.assos) ? { ...z, assos: z.assos.map(settle) } : zone;
  });
  if (!changed) return unchanged;
  return {
    doc: { ...publication, directory: { ...directory, zones: nextZones } },
    changed: true,
    withheld,
  };
}

/**
 * The parameters that write one candidate map back, or null when the erasure changes nothing in it
 * (the LIKE filter matched something else). An unchanged document is passed as NULL, which
 * {@link WRITE_SCRUBBED_CARTE_SQL} keeps. `withheld` is how many legacy directory lines it blanked.
 */
export function scrubbedCarteParams(
  carte: { id: string; layout: unknown; publication: unknown },
  userId: string
): { params: [string, string | null, string | null]; withheld: number } | null {
  const layout = scrubCarteDocument(carte.layout, userId);
  const scrubbed = scrubCarteDocument(carte.publication, userId);
  const settled = settleCarteDirectory(scrubbed.doc);
  const publicationChanged = scrubbed.changed || settled.changed;
  if (!layout.changed && !publicationChanged) return null;
  return {
    params: [
      carte.id,
      layout.changed ? JSON.stringify(layout.doc) : null,
      publicationChanged ? JSON.stringify(settled.doc) : null,
    ],
    withheld: settled.withheld,
  };
}

/**
 * The parameters that write one candidate post back, or null when the account left nothing on it.
 * A column that did not change is passed as NULL, which {@link WRITE_SCRUBBED_POST_SQL} keeps.
 */
export function scrubbedPostParams(
  post: { id: string; comments: unknown; polls: unknown },
  userId: string
): [string, string | null, string | null] | null {
  const c = scrubComments(post.comments, userId);
  const p = scrubPolls(post.polls, userId);
  if (!c.changed && !p.changed) return null;
  return [
    post.id,
    c.changed ? JSON.stringify(c.comments) : null,
    p.changed ? JSON.stringify(p.polls) : null,
  ];
}

/**
 * The LIKE pattern that finds every post whose comments or polls mention the account as a JSON
 * string - a candidate filter only, the scrub functions decide. LIKE metacharacters in the id are
 * escaped so an id can never widen the match.
 */
export function jsonStringLikePattern(userId: string): string {
  return `%"${userId.replace(/[\\%_]/g, (c) => `\\${c}`)}"%`;
}

/** The two things the erasure asks of its database: a write's row count, and a read's rows. */
/**
 * The query parameter core-service's erasure queue carries a successor in (core's
 * `ERASURE_SUCCESSOR_PARAM`): the account an Alumni duplicate was merged into (D52).
 */
export const ERASURE_SUCCESSOR_PARAM = 'successor';

/**
 * Every query parameter the erasure call understands. A name outside this list is REFUSED
 * ({@link unknownErasureParams}): during a deploy where core-service is ahead of this service, a
 * parameter that carries a promise (like the successor, which moves money) would otherwise be
 * ignored by a 200 that anonymised what it was meant to move. Add a name here in the same change
 * that makes the route act on it.
 */
export const ERASURE_KNOWN_PARAMS: readonly string[] = [ERASURE_SUCCESSOR_PARAM];

/** The names in an erasure call's query that {@link ERASURE_KNOWN_PARAMS} does not list. */
export function unknownErasureParams(query: unknown): string[] {
  if (query === null || typeof query !== 'object') return [];
  return Object.keys(query as Record<string, unknown>).filter(
    (k) => !ERASURE_KNOWN_PARAMS.includes(k)
  );
}

/**
 * The successor an erasure call names: null when it names none, the id when it names another live
 * account, and undefined when it is malformed (an empty or oversized string, an array, the erased
 * account itself, or an erased id) - which the route refuses, never guesses.
 */
export function erasureSuccessor(userId: string, value: unknown): string | null | undefined {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length === 0 || value.length > 255) return undefined;
  if (value === userId || isErasedAccount(value)) return undefined;
  return value;
}

/**
 * THE ALUMNI MERGE'S HALF OF THE CERCLE DELIVERIES (D52): every top-up still OWED to Le Cercle
 * (`pending`, `parked`, `failed` - anything not `delivered`) under the erased duplicate (`$1`) is
 * re-pointed to the account it was merged into (`$2`), so the next attempt names the person who
 * paid. Only the recipient changes: status, schedule and counters are the row's own, so an exhausted
 * failure (one a human may have settled by hand at Le Cercle) is not re-armed. A `delivered` row
 * records a credit that landed on the duplicate's Le Cercle balance (moved by Le Cercle's own
 * transfer): it stays, and the anonymisation below takes it. Idempotent: a replay finds nothing owed.
 */
export const MOVE_OWED_CERCLE_DELIVERIES_SQL = `UPDATE webhook_deliveries SET "userId" = $2
  WHERE "userId" = $1 AND status <> 'delivered'`;

/**
 * A transaction-scoped advisory lock keyed by an account (`$1` the account id). The erasure of an
 * account and the move of an Alumni duplicate's rows ONTO that account both take it, for the whole
 * of their transaction, so the two are ordered by the database whatever core's retries and
 * timeouts do. Nothing is held across an HTTP call: the lock lives in social's own transaction.
 */
export const ERASURE_ACCOUNT_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('social-erasure:' || $1::text, 0))`;

/**
 * The digest a COMPLETED erasure job keeps in place of the subject (core's `subjectDigest`),
 * mirrored from `libs/contracts/account-erasure-fact.json`, asserted equal by both sides' specs.
 */
export const DIGEST_SQL = `'sha256:' || encode(sha256(convert_to($1::text, 'UTF8')), 'hex')`;

/**
 * Whether the account (`$1`, its subject) is ERASED, read from the shared database (core's
 * `account_erasure_jobs` and `users`; the erasure request writes the job in the transaction that
 * deletes the account). True when an erasure is still PENDING for the subject, or a COMPLETED one
 * exists (known by its digest) and NO account was created under the same subject since its latest
 * request - a person who came back after an erasure holds a NEW account, and its rows are theirs
 * (the same rule as core's `replayAfterRestore`, which compares `createdAt` with `requestedAt`; the
 * two share the session zone, UTC in the deployed images). A target that never signed in has no
 * job, so it reads as live. A subject that is not its account's id (D54, accused elsewhere) has no
 * job under that name either: it reads as live. The journal keeps a completed job for 30 days
 * (`JOURNAL_RETENTION_DAYS`) and then purges it: past that, an erased account reads as live here, and
 * a duplicate's erasure that late moves rows onto it as it did before this check existed.
 */
export const ACCOUNT_ERASED_SQL = `SELECT (
    EXISTS (SELECT 1 FROM account_erasure_jobs WHERE "subjectId" = $1::text AND "completedAt" IS NULL)
    OR (last_request.at IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM users u WHERE u.id::text = $1::text AND u."createdAt" >= last_request.at))
  ) AS erased
  FROM (SELECT max("requestedAt") AS at FROM account_erasure_jobs
         WHERE "completedAt" IS NOT NULL AND "subjectId" = ${DIGEST_SQL}) last_request`;

/**
 * The account an erased account's OWN erasure moves its owed rows to (`$1` its subject): the
 * `successorId` of its social erasure job, pending or completed (a completed job keeps it, a pending
 * one is blanked when the successor itself is erased). Null when it has none.
 */
export const ACCOUNT_SUCCESSOR_SQL = `SELECT "successorId" FROM account_erasure_jobs
  WHERE service = 'social' AND "successorId" IS NOT NULL AND "subjectId" IN ($1::text, ${DIGEST_SQL})
  ORDER BY "requestedAt" DESC LIMIT 1`;

/**
 * The lock set of an erasure changed between the read that chose it and the locks that were taken:
 * the erasure of the successor was requested in between, so it now has a successor the transaction
 * does not hold. Thrown inside the transaction (which rolls back) and handled by
 * {@link withLockSetRestart}, never shown to a caller.
 */
export class ErasureLockSetChangedError extends Error {
  readonly code = 'ERASURE_LOCK_SET_CHANGED';
}

/** The lock set changed again on the restart: the call aborts and core's job retries it. */
export class ErasureLockSetUnstableError extends Error {
  readonly code = 'ERASURE_LOCK_SET_UNSTABLE';
}

/**
 * Runs an erasure transaction, restarting it ONCE when {@link ErasureLockSetChangedError} says its lock
 * set was stale. One restart is the bound, never a loop: a second change (possible, if rarely: a
 * blanked successor is refilled by a later request's upsert, and a newer job replaces a completed
 * one) aborts with {@link ErasureLockSetUnstableError}, a 5xx core's durable job answers by retrying
 * with fresh state.
 */
export async function withLockSetRestart<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (!(err instanceof ErasureLockSetChangedError)) throw err;
    return await run().catch((second) => {
      if (second instanceof ErasureLockSetChangedError) {
        throw new ErasureLockSetUnstableError(
          'the erasure lock set changed twice; the job retries'
        );
      }
      throw second;
    });
  }
}

/**
 * Takes the erasure locks of every account a call touches, in sorted order (so two calls naming the
 * same pair cannot wait on each other). Returns the set held.
 */
async function lockErasureAccounts(
  db: ErasureDb,
  ...accounts: Array<string | null>
): Promise<Set<string>> {
  const ids = [...new Set(accounts.filter((a): a is string => a !== null))].sort();
  for (const id of ids) await db.read(ERASURE_ACCOUNT_LOCK_SQL, [id]);
  return new Set(ids);
}

/**
 * WHAT AN ACCOUNT'S ERASURE DOES TO ITS `webhook_deliveries`, the ONE implementation: the rows still
 * owed move to the account's successor when it has one (D52), then the rest is anonymised (final
 * rows) or stamped `erasedAt` (rows still owed, settled by the send that follows). The account's own
 * social pass and a duplicate's close of an already-erased target both call it, so the two can never
 * diverge; the statement runs HERE and nowhere else in an erasure (`ERASURE_ROW_STATEMENTS` lists it
 * for the coverage map, `eraseSocialRows` leaves it out of its pass). Idempotent. Returns the rows
 * moved and the rows the statement changed, both of which the callers count.
 */
export async function eraseWebhookRows(
  db: ErasureDb,
  account: string,
  successor: string | null
): Promise<{ moved: number; closed: number }> {
  const moved = successor
    ? await db.write(MOVE_OWED_CERCLE_DELIVERIES_SQL, [account, successor])
    : 0;
  const stmt = ERASURE_ROW_STATEMENTS.find((st) => st.label === 'webhook_deliveries')!;
  const closed = await db.write(stmt.sql, erasureParams(stmt, account));
  return { moved, closed };
}

export interface ErasureDb {
  write(sql: string, params: unknown[]): Promise<number>;
  read<T>(sql: string, params: unknown[]): Promise<T[]>;
}

/** What one run of {@link eraseSocialRows} did, for the log line and the follow-ups after commit. */
export interface SocialErasureResult {
  counts: Record<string, number>;
  postsScrubbed: number;
  /** Pinned salon messages that were deleted: each salon is told its pin is gone. */
  pinsRemoved: Array<{ id: string; channelId: string }>;
  /**
   * The account's LIVE Lydia cashier rows (`removedAt` NULL) the erasure acted on. `detached`: kept
   * without the person until Lydia confirms the removal (a Tresorier or Vendeur; the caller logs it).
   * Otherwise DELETED (a Responsable): Lydia still holds that person as a cashier of that Business
   * and nothing in Canari tracks it any more - the caller reports each one at ERROR. Never the phone.
   */
  liveCashiersErased: Array<{ associationId: string; vendorToken: string; detached: boolean }>;
  /**
   * [LEGACY] The maps whose published directory had legacy lines (names, no ids) - every one,
   * whoever it names - BLANKED, and how many each: the caller WARNs once per map.
   */
  cartesWithheld: Array<{ id: string; lines: number }>;
}

/** The account's live Lydia cashier rows, read before the erasure deletes them. */
const LIVE_CASHIERS_SQL = `SELECT "associationId", "vendorToken", (role <> 'responsable') AS detached
  FROM lydia_cashiers WHERE "userId" = $1 AND "removedAt" IS NULL`;

/**
 * The media of the account's association posts, which stay with the association. Read BEFORE the
 * transaction and re-classed before it runs: the transaction anonymises those posts' author, so a
 * retry after it committed could no longer find them by the account - while a re-class that failed
 * BEFORE it simply fails the attempt, and the retry reads them again.
 */
export async function keptPostMediaIds(db: ErasureDb, userId: string): Promise<string[]> {
  return (await db.read<{ mediaId: string | null }>(KEPT_POST_MEDIA_SQL, [userId]))
    .map((r) => r.mediaId)
    .filter((id): id is string => typeof id === 'string');
}

/**
 * Runs `statements` in order on `db` (the caller's transaction) and returns the rows each one
 * changed, by label, leaving out the ones that changed nothing - the log line's `rows=`.
 */
export async function runErasureStatements(
  db: ErasureDb,
  statements: readonly ErasureStatement[],
  userId: string
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const statement of statements) {
    const affected = await db.write(statement.sql, erasureParams(statement, userId));
    if (affected > 0) counts[statement.label] = affected;
  }
  return counts;
}

/** The top-ups of an account still owed after its erasure statement: kept under its id until a send settles them. */
export const OWED_DELIVERIES_KEPT_SQL = `SELECT id FROM webhook_deliveries WHERE "userId" = $1 AND status <> 'delivered'`;

/**
 * Every row-level part of the social erasure, to be run inside ONE transaction by the caller: the
 * statements, then the scrub of other people's posts. Idempotent. The ONE implementation, run by
 * the internal route and by the integration spec against a real database.
 */
export async function eraseSocialRows(
  db: ErasureDb,
  userId: string,
  successor: string | null = null
): Promise<SocialErasureResult> {
  // Before ANY row lock: the event-slices lock (this erasure rewrites the author of decisions, which an
  // association delete or a governor change also lock).
  await db.read(EVENT_SLICES_LOCK_SQL, [EVENT_SLICES_LOCK_KEY]);
  // First of all, the account locks: the move of a duplicate's rows onto an account and that
  // account's own erasure exclude each other here, in this transaction, whichever commits first.
  //
  // The lock set is chosen from committed data (the successor's own successor, if its erasure was
  // requested) and CHECKED under the locks; a set that went stale restarts the transaction once.
  const successorsSuccessor = successor
    ? ((await db.read<{ successorId: string }>(ACCOUNT_SUCCESSOR_SQL, [successor]))[0]
        ?.successorId ?? null)
    : null;
  const held = await lockErasureAccounts(db, userId, successor, successorsSuccessor);
  let erasedSuccessorsSuccessor: string | null = null;
  if (successor) {
    erasedSuccessorsSuccessor =
      (await db.read<{ successorId: string }>(ACCOUNT_SUCCESSOR_SQL, [successor]))[0]
        ?.successorId ?? null;
    // Blanked since (none now): nothing to hold. A new one outside the set: restart, locks in order.
    if (erasedSuccessorsSuccessor !== null && !held.has(erasedSuccessorsSuccessor)) {
      throw new ErasureLockSetChangedError();
    }
    // A completed job keeps its successor, and core blanks only pending ones: the successor's
    // successor may itself be erased by now (its lock is held). Rows moved onto a dead account would
    // never be seen by a pass again, so it counts as none and they close under the successor.
    if (erasedSuccessorsSuccessor !== null) {
      const [dead] = await db.read<{ erased: boolean }>(ACCOUNT_ERASED_SQL, [
        erasedSuccessorsSuccessor,
      ]);
      if (dead?.erased) erasedSuccessorsSuccessor = null;
    }
  }
  // Before anything else: the associations, in the order an association delete takes them.
  const locked = await db.read<{ id: string }>(ERASURE_ASSOCIATION_LOCK_SQL, [userId]);
  const livesLocked = await db.read<{ id: string }>(ERASURE_LIVES_LOCK_SQL, [userId]);
  // The maps, in a publish's order (space, then map), before any row statement writes one.
  const cartesParams = [userId, jsonStringLikePattern(userId)];
  await db.read(ERASURE_CARTE_SPACES_LOCK_SQL, cartesParams);
  await db.read(ERASURE_CARTES_LOCK_SQL, cartesParams);
  // Every post it will write, in id order, before the first statement writes one.
  await db.read(ERASURE_POST_LOCK_SQL, [
    userId,
    jsonStringLikePattern(userId),
    mentionLikePattern(userId),
  ]);
  const pinsRemoved = await db.read<{ id: string; channelId: string }>(ERASED_PINS_SQL, [userId]);
  const liveCashiersErased = await db.read<{
    associationId: string;
    vendorToken: string;
    detached: boolean;
  }>(LIVE_CASHIERS_SQL, [userId]);

  // An Alumni duplicate's owed Le Cercle top-ups follow the account it was merged into (D52), in
  // THIS transaction and BEFORE the statement that anonymises `webhook_deliveries`: whatever was
  // created before the erasure follows the target, and nothing is ever owed to '[deleted]' by it.
  //
  // THE DECISION AND THE MOVE ARE ONE COMMIT, under the locks: when the successor's own erasure was
  // already requested (`ACCOUNT_ERASED_SQL`), what moved onto it gets what ITS erasure does
  // (`eraseWebhookRows(successor, its own successor)`: owed rows move on to the account it was merged
  // into, the rest is anonymised) - the same function its own pass calls, so the two cannot diverge.
  // Otherwise the successor's own erasure, which takes the same lock, comes after this commit and
  // finds the moved rows. LIMIT: one level. A successor's successor that is itself erased counts as
  // none (the rows close under the successor); a chain longer than that is not followed.
  const own = await eraseWebhookRows(db, userId, successor);
  let erasedSuccessor: { moved: number; closed: number } | null = null;
  if (successor) {
    const [fact] = await db.read<{ erased: boolean }>(ACCOUNT_ERASED_SQL, [successor]);
    if (fact?.erased) {
      erasedSuccessor = await eraseWebhookRows(db, successor, erasedSuccessorsSuccessor);
    }
  }
  // The webhook statement already ran above (once, in `eraseWebhookRows`): this pass leaves it out.
  const counts = await runErasureStatements(
    db,
    ERASURE_ROW_STATEMENTS.filter((st) => st.label !== 'webhook_deliveries'),
    userId
  );
  if (own.closed > 0) counts.webhook_deliveries = own.closed;
  if (successor) counts.webhook_deliveries_moved = own.moved;
  if (erasedSuccessor) {
    // The erased successor's rows: what moved on to ITS successor, and what was closed under it.
    counts.webhook_deliveries_erased_successor_moved = erasedSuccessor.moved;
    counts.webhook_deliveries_erased_successor_closed = erasedSuccessor.closed;
  }
  // What the statement above left: top-ups still owed, kept under the account's id so they are
  // delivered, and RECORDED in the counts (the route logs them) rather than dropped.
  const keptOwed = await db.read<{ id: string }>(OWED_DELIVERIES_KEPT_SQL, [userId]);
  if (keptOwed.length > 0) counts.webhook_deliveries_owed_kept = keptOwed.length;
  // In the log line's `rows=`: how many associations the erasure held while it ran.
  if (locked.length > 0) counts.associations_locked = locked.length;
  if (livesLocked.length > 0) counts.lives_locked = livesLocked.length;

  // Comments, likes and poll votes need the structure, so the candidates are read and locked.
  let postsScrubbed = 0;
  const candidates = await db.read<{ id: string; comments: unknown; polls: unknown }>(
    CANDIDATE_POSTS_SQL,
    [jsonStringLikePattern(userId), mentionLikePattern(userId), userId]
  );
  for (const post of candidates) {
    const params = scrubbedPostParams(post, userId);
    if (!params) continue;
    await db.write(WRITE_SCRUBBED_POST_SQL, params);
    postsScrubbed += 1;
  }
  // The claims of its queued comments and edits, under the post locks taken just above.
  Object.assign(counts, await runErasureStatements(db, ERASURE_CLAIM_STATEMENTS, userId));
  // The maps naming the account: its cards and roster entries leave the published carte and the
  // layouts, its roster lines are re-derived, and EVERY legacy line of every map is
  // withheld (names, no ids: it cannot be scrubbed).
  let cartesScrubbed = 0;
  const cartesWithheld: Array<{ id: string; lines: number }> = [];
  const cartes = await db.read<{ id: string; layout: unknown; publication: unknown }>(
    CANDIDATE_CARTES_SQL,
    [jsonStringLikePattern(userId)]
  );
  for (const carte of cartes) {
    const scrub = scrubbedCarteParams(carte, userId);
    if (!scrub) continue;
    await db.write(WRITE_SCRUBBED_CARTE_SQL, scrub.params);
    cartesScrubbed += 1;
    if (scrub.withheld > 0) cartesWithheld.push({ id: carte.id, lines: scrub.withheld });
  }
  if (cartesScrubbed > 0) counts.cartes_scrubbed = cartesScrubbed;
  // Proposals LAST, after every post lock: the order every acceptance takes (`lockPostRow`).
  Object.assign(counts, await runErasureStatements(db, ERASURE_PROPOSAL_STATEMENTS, userId));
  return { counts, postsScrubbed, pinsRemoved, liveCashiersErased, cartesWithheld };
}
