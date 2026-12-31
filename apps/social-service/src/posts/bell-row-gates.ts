import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { bdeHasNoAssoManagerSql } from '../associations/association-request-decision-sql';
import { eventHasManagerSql, holdsBdeAgendaRightOverSql } from '../spaces/bde';
import {
  eventHasUnmanagedPendingSliceSql,
  holdsAgendaRightOverEventSql,
} from '../spaces/event-slices';
import { communityModeratesNicknameReportSql } from '../channels/community-nicknames';
import { associationVisibleToViewerSql, eventVisibleToViewerSql } from '../spaces/reader-spaces';
import { staleOpenAskedSql } from '../forms/stale-open-forms';
import { cashNoticeFormLiveSql, cashWaitingSql } from '../forms/cash-pending-notice';
import { HELD_BUSINESSES_SQL } from '../associations/lydia-account-bridge';
import type { NotificationType } from '../push/notification-client-floor';
import {
  isGlobalAdminSql,
  alumniDuplicatePendingSql,
  profileCorrectionPendingSql,
  reportNoticeOwedSql,
} from '../admin-queues/admin-queue-sql';
import { UUID_SHAPE, asUuidSql } from '../common/sql-uuid';

/** Re-exported for the bell's other readers (`post-notifications.service.ts`). */
export { UUID_SHAPE, asUuidSql };

/**
 * WHAT ONE KIND OF BELL ROW IS RE-ASKED AGAINST WHEN IT IS READ:
 * - `'post'`: its `postId` is a post's, and the row is shown while its reader still sees that post
 *   (`POST_BOUND_NOTIFICATION_TYPES`, `bellRowShownSql`);
 * - `'birthday'`: shown while its reader may still read the member's date (`birthdayRowShownSql`);
 * - `'reader'`: about the reader's OWN account, booking, payment or live - nothing the reader can lose
 *   the right to read while the row exists (each entry below says why);
 * - a function: the row names something ELSE - an association queue, an event, a form, a booking
 *   space - and its SQL is the predicate that row is shown under NOW (`targetBoundRowShownSql`).
 */
export type BellRowGate = 'post' | 'birthday' | 'reader' | ((row: BellRowRefs) => string);

/** The SQL expressions a target gate reads from bell row `n`. */
export interface BellRowRefs {
  /** The reader, `n."recipientId"`. */
  reader: string;
  /** `n."postId"` as a uuid, NULL when it has no uuid's shape (fail closed: no row matches it). */
  target: string;
  /** `n.meta`, the row's structured facts (a jsonb). */
  meta: string;
}

/**
 * Bell reader `reader` holds `flag` in association `association` through their OWN membership row -
 * the member tier `listFlagHolders` and `holdersOf` read when they chose the recipients, so a row is
 * shown exactly while its reader would be chosen again.
 *
 * A SCALAR aggregate on the `(associationId, userId)` unique key, never an `EXISTS`: the planner may
 * turn an `EXISTS` correlated by plain equalities into a hashed subplan, which reads every flag
 * holder of the whole table once per kind met on the page - a scan whose cost grows with the
 * estate, not with the reader (measured 2026-11-14, posts.md). A scalar subquery is never hashed:
 * each row costs one probe of the unique index. `bit_or` rather than the bare column, so the
 * expression stays defined over any number of rows instead of failing the whole bell.
 */
function holdsFlagSql(
  association: string,
  reader: string,
  flag: AssociationPermissionFlag
): string {
  return `((COALESCE((SELECT bit_or(bell_role.permissions) FROM association_members bell_role
      WHERE bell_role."associationId" = ${association} AND bell_role."userId" = ${reader}), 0)
      & ${flag}) <> 0)`;
}

/**
 * Bell reader `reader` holds `MODERATE` in SOME association - any membership row, of any kind. The
 * coarse half of the report notice's gate (`admin_report` below): one scalar over the `userId` index,
 * never the scope tree, for the reason `holdsFlagSql` gives. A bit held in a club, where it grants
 * nothing, answers true as well: the gate only has to drop the reader who moderates NOWHERE.
 */
function holdsModerateAnywhereSql(reader: string): string {
  return `((COALESCE((SELECT bit_or(bell_mod.permissions) FROM association_members bell_mod
      WHERE bell_mod."userId" = ${reader}), 0) & ${AssociationPermissionFlag.MODERATE}) <> 0)`;
}

/**
 * Bell reader `reader` holds EVERY bit of `flags` in `association`: the same `bit_or` over the
 * reader's rows there as {@link holdsFlagSql}, and as the recipients were chosen
 * (`refundersOfBusiness`), so a row is shown exactly while its reader would be told again.
 */
function holdsAllFlagsSql(association: string, reader: string, flags: number): string {
  return `((COALESCE((SELECT bit_or(bell_role.permissions) FROM association_members bell_role
      WHERE bell_role."associationId" = ${association} AND bell_role."userId" = ${reader}), 0)
      & ${flags}) = ${flags})`;
}

/**
 * Bell reader `reader` is a manager of form alias `f` as a notice addresses them
 * (`formManagerRecipients`): a `MANAGE_FORMS` holder of an association's form, the owner of a
 * personal one.
 */
function formManagerAsMemberSql(f: string, reader: string): string {
  return `(CASE WHEN ${f}."associationId" IS NULL THEN ${f}."ownerId" = ${reader}
      ELSE ${holdsFlagSql(`${f}."associationId"`, reader, AssociationPermissionFlag.MANAGE_FORMS)} END)`;
}

/** A row addressed to the holders of `flag` in the association its `postId` names. */
const roleInTarget =
  (flag: AssociationPermissionFlag) =>
  ({ reader, target }: BellRowRefs): string =>
    holdsFlagSql(target, reader, flag);

/**
 * A row told to who may VALIDATE the events of the association its `postId` names
 * (`notifyEventValidatorsOfProposal`): the BDE agenda right over it (`holdsBdeAgendaRightOverSql`,
 * the predicate the recipients were read with), or a platform administrator while NO event manager
 * holds it (`eventHasManagerSql`, owner 2026-12-16: where a manager exists the event is theirs, so
 * the administrator's row clears). The administrator is read as a scalar on the primary key, for
 * the reason `holdsFlagSql` gives.
 */
function eventValidatorSql({ reader, target, meta }: BellRowRefs): string {
  const admin = `COALESCE((SELECT bool_or(bell_admin.admin) FROM users bell_admin WHERE bell_admin.id = ${reader}), false)`;
  const event = asUuidSql(`(${meta}->>'eventId')`);
  // WP-E: a row that NAMES its event (`meta.eventId`) is asked per SLICE of that event - the governors
  // of ITS spaces, a co-organiser's included, and the platform admin while a pending slice has no
  // manager. A row written before it carried one (a first proposal of an older build) is asked per
  // association, as before.
  return `(CASE WHEN ${event} IS NOT NULL THEN EXISTS (SELECT 1 FROM association_calendar_events bell_slice_ev
        WHERE bell_slice_ev.id = ${event}
          AND (${holdsAgendaRightOverEventSql(reader, 'bell_slice_ev')}
            OR (${admin} AND ${eventHasUnmanagedPendingSliceSql('bell_slice_ev')})))
    ELSE (${holdsBdeAgendaRightOverSql(reader, target)}
      OR (${admin} AND NOT ${eventHasManagerSql(target)})) END)`;
}

/**
 * A row told to an event's PARTIES (`notifyEventReopenedParties`): the `PROPOSE_EVENT` holders of
 * the organiser its `postId` names, and of each ACCEPTED co-organiser of the event `meta.eventId`
 * names. A row written before `meta.eventId` names no event, so only the organiser's holders keep
 * it - fail closed, as a malformed post-bound row is.
 */
function eventPartySql(row: BellRowRefs): string {
  const event = asUuidSql(`(${row.meta}->>'eventId')`);
  return `(${holdsFlagSql(row.target, row.reader, AssociationPermissionFlag.PROPOSE_EVENT)}
    OR EXISTS (SELECT 1 FROM association_calendar_event_co_owners bell_party
      WHERE bell_party.event_id = ${event}
        AND ${holdsFlagSql('bell_party.association_id', row.reader, AssociationPermissionFlag.PROPOSE_EVENT)}))`;
}

/** The row recorded, when it was written, that it REPLACED its reader's party notice. */
function toldAsPartySql(row: BellRowRefs): string {
  return `(${row.meta}->>'toldAsParty') = 'true'`;
}

/**
 * A row written to the VALIDATORS: shown while its reader holds the validator's right - or, for a row
 * that REPLACED its reader's party notice (`meta.toldAsParty`, written by
 * `notifyEventValidatorsOfProposal` on a reopening, where the writer drops the validators from the
 * parties), while they hold a party's right (`eventPartySql`), since the party notice they were not
 * sent would still be shown. Every other validators' row - a first proposal, a row written before
 * the flag - follows the validator's right alone (fail closed).
 */
function validatorRowSql(row: BellRowRefs): string {
  return `(${eventValidatorSql(row)} OR (${toldAsPartySql(row)} AND ${eventPartySql(row)}))`;
}

/** The SQL expressions of bell row `n` the gates read (`BellRowRefs`). */
function bellRowRefs(n: string): BellRowRefs {
  return { reader: `${n}."recipientId"`, target: asUuidSql(`${n}."postId"`), meta: `${n}.meta` };
}

/**
 * Bell row `n`, a validators' row that replaced its reader's party notice, is admitted NOW by the
 * party's right alone: its reader no longer validates. Such a row is served as the party notice it
 * replaced (`PostNotificationsService.getNotifications`), so it never opens the validation queue
 * its reader can no longer open.
 */
export function validatorRowServedAsPartySql(n: string): string {
  const row = bellRowRefs(n);
  return `(${toldAsPartySql(row)} AND NOT ${eventValidatorSql(row)})`;
}

/**
 * THE BELL'S GATE FOR EVERY KIND, exhaustive over `NotificationType` so a new kind does not compile
 * until it says what its row is re-asked against (audit of 2026-11-14: the rows bound to no post were
 * re-asked against nothing, so an event's or a form's title outlived its reader's right to it for the
 * rows' whole 90-day life). docs/wiki/frontend/modules/posts.md, "The bell re-checks what a row
 * points at".
 */
export const BELL_ROW_GATE: Readonly<Record<NotificationType, BellRowGate>> = {
  comment: 'post',
  reply: 'post',
  reaction: 'post',
  mention: 'post',
  association_post: 'post',
  followed_post: 'post',
  association_repost: 'post',
  member_repost: 'post',
  repost_personal_requested: 'post',
  repost_personal_accepted: 'post',
  repost_personal_refused: 'post',
  friend_reaction: 'post',
  friend_comment: 'post',
  campus_trend: 'post',
  birthday: 'birthday',
  // A proposal to an association is told to its `POST_AS_ASSO` holders (`holdersOf`); `postId` is
  // the receiving association's queue.
  repost_proposed: roleInTarget(AssociationPermissionFlag.POST_AS_ASSO),
  coorganise_proposed: roleInTarget(AssociationPermissionFlag.POST_AS_ASSO),
  // What a calendar manager did with an event, told to the organiser's `PROPOSE_EVENT` holders.
  event_validated: roleInTarget(AssociationPermissionFlag.PROPOSE_EVENT),
  event_updated: roleInTarget(AssociationPermissionFlag.PROPOSE_EVENT),
  event_deleted: roleInTarget(AssociationPermissionFlag.PROPOSE_EVENT),
  event_rejected: roleInTarget(AssociationPermissionFlag.PROPOSE_EVENT),
  event_proposed: validatorRowSql,
  event_pending: eventPartySql,
  // A validated event whose SPACES changed (an audience, a reach, a governor, a new space): told to the parties.
  event_pending_spaces: eventPartySql,
  // A partner accepted an event still waiting for validation: told to the parties, like a reopening.
  event_coorganiser_accepted: eventPartySql,
  // Told to the validators (`meta.audience = 'validators'`) and to the parties, under one type.
  event_pending_coorganiser: (row) =>
    `(CASE WHEN ${row.meta}->>'audience' = 'validators'
      THEN ${validatorRowSql(row)} ELSE ${eventPartySql(row)} END)`,
  // An event's opening, told to its organiser's followers: shown while the event is on the agenda
  // (validated, organiser not archived - the opening's own `targetLive`) and its reader sees it.
  event_open: ({ reader, target }) => `EXISTS (SELECT 1 FROM association_calendar_events bell_ev
      JOIN associations bell_ev_asso ON bell_ev_asso.id = bell_ev."associationId"
      WHERE bell_ev.id = ${target} AND bell_ev.status = 'validated' AND NOT bell_ev_asso.archived
        AND ${eventVisibleToViewerSql('bell_ev', reader)})`,
  // A booking space's opening, told to followers of a LISTED space with no audience (L25): shown
  // while it is still that, and listed to its reader (`listedSpaces`' predicate).
  booking_open: ({ reader, target }) => `EXISTS (SELECT 1 FROM booking_spaces bell_space
      JOIN associations bell_space_asso ON bell_space_asso.id = bell_space."associationId"
      WHERE bell_space.id = ${target} AND NOT bell_space_asso.archived
        AND bell_space.discoverability = 'listed'
        AND (bell_space.audience IS NULL OR bell_space.audience = 'null'::jsonb)
        AND ${associationVisibleToViewerSql('bell_space."associationId"', reader)})`,
  // A new booking, told to the manager of its space who opted in (2026-12-13): shown while the
  // booking exists and its reader still manages the space - a personal space's owner, or the
  // `MANAGE_BOOKINGS` holder of its association (the tier `bookingManagers` chose them from).
  booking_new: ({ reader, target }) => `EXISTS (SELECT 1 FROM bookings bell_bk
      JOIN booking_resources bell_res ON bell_res.id = bell_bk."resourceId"
      JOIN booking_spaces bell_sp ON bell_sp.id = bell_res."spaceId"
      WHERE bell_bk.id = ${target}
        AND (CASE WHEN bell_sp."associationId" IS NULL THEN bell_sp."ownerId" = ${reader}
             ELSE ${holdsFlagSql('bell_sp."associationId"', reader, AssociationPermissionFlag.MANAGE_BOOKINGS)} END))`,
  // A paid answer over capacity, told to the form's owner and its `MANAGE_FORMS` holders.
  form_paid_over_capacity: ({ reader, target }) => `EXISTS (SELECT 1 FROM forms bell_form
      WHERE bell_form.id = ${target} AND (bell_form."ownerId" = ${reader}
        OR ${holdsFlagSql('bell_form."associationId"', reader, AssociationPermissionFlag.MANAGE_FORMS)}))`,
  // Told to an association's payout managers and shop managers (`listFlagHolders`).
  lydia_payments_active: roleInTarget(AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT),
  lydia_payments_paused: roleInTarget(AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT),
  delegation_revoked: roleInTarget(AssociationPermissionFlag.MANAGE_PRODUCTS),
  delegation_receiver_not_ready: roleInTarget(AssociationPermissionFlag.MANAGE_PRODUCTS),
  delegation_resumed: roleInTarget(AssociationPermissionFlag.MANAGE_PRODUCTS),
  // The reader's own: a fixed sentence about an opening they asked for or follow (no title).
  form_reminder: 'reader',
  // The reader's own cash answer about to expire: told to the one who answered, nobody else.
  form_cash_expiring: 'reader',
  // The reader's own balance to pay: told to the one who answered, nobody else.
  form_balance_due: 'reader',
  // The reader's own answer, promoted from the waiting list: told to the one who answered.
  form_waitlist_promoted: 'reader',
  form_waitlist_promoted_payment_due: 'reader',
  // The reader's own bookings: what happened to THEIR place - a removal is the very thing told.
  booking_cancelled: 'reader',
  booking_withdrawn: 'reader',
  booking_added: 'reader',
  booking_reminder: 'reader',
  // The reader's own reminder, asked for by them: always shown (a gone event is the tap's 404).
  event_reminder: 'reader',
  booking_changed: 'reader',
  booking_removed: 'reader',
  // The reader's own profile, follow, payment, cashier enrolment and live.
  profile_correction_applied: 'reader',
  profile_correction_refused: 'reader',
  alumni_merge_done: 'reader',
  // The answer to the reader's own association request (owner, 2026-12-24): told to who asked.
  association_request_decided: 'reader',
  follow_request: 'reader',
  follow_accepted: 'reader',
  lydia_refund_issued: 'reader',
  lydia_cashier_added: 'reader',
  lydia_responsable_handed_over: 'reader',
  live_cut: 'reader',
  live_suspended: 'reader',
  live_withdrawn: 'reader',
  live_reinstated: 'reader',
  // A moderation act on the reader's own content or account (decision 14): the very thing told.
  moderation_notice: 'reader',
  // A new item in a global admin's queue (owner, 2026-11-18): shown while its reader is STILL a
  // global admin and the item STILL waits - so it clears for every admin the moment one of them
  // handles it (applied, refused, reviewed, dismissed), from the queue's own state, nothing else.
  admin_profile_correction: ({ reader, target }) => `(${isGlobalAdminSql(reader)}
    AND EXISTS (SELECT 1 FROM profile_correction_requests bell_pcr
      WHERE bell_pcr.id = ${target} AND ${profileCorrectionPendingSql('bell_pcr')}))`,
  // A report's notice to its regulators (owner, 2026-12-01): shown while it is OWED (a report it
  // announced still waits, `reportNoticeOwedSql`) AND its reader is a global admin or still holds
  // `MODERATE` somewhere. The SCOPE is not re-asked: the row exists only because the announce chose
  // its reader through the queue's scope (`REPORT_REGULATORS_SQL`), and `/admin/moderation` applies
  // that scope itself to every list and every act. A moderator who loses `MODERATE` everywhere loses
  // the row; one whose scope merely shrinks keeps it until the report is handled - accepted, the row
  // carries no content (it names nothing but "a report waits") and opens a queue that no longer
  // lists what is out of reach. The scope tree per row was a correlated scan of posts and comments
  // (review of #4347; admin.md, "Pending counts and the admin notices").
  admin_report: ({ reader, target }) => `((${isGlobalAdminSql(reader)}
      OR ${holdsModerateAnywhereSql(reader)})
    AND ${reportNoticeOwedSql(target, 'admin_report')})`,
  // A reported community NICKNAME, told to that community's moderators (owner, 2026-12-01): shown
  // while it is owed AND its reader still moderates that community and it is not their own case
  // (`communityModeratesNicknameReportSql`, the predicate that chose them) - so one moderator's clear
  // or dismissal takes it off every bell, and a moderator who loses the grant loses it. When no
  // moderator of the community could judge it, the ADMINS were told instead, by their own
  // `admin_report`: this type is never theirs.
  community_nickname_report: ({
    reader,
    target,
  }) => `(${reportNoticeOwedSql(target, 'community_nickname_report')}
    AND EXISTS (SELECT 1 FROM content_reports bell_nrep WHERE bell_nrep.id = ${target}
      AND ${communityModeratesNicknameReportSql('bell_nrep', reader)}))`,
  // An Alumni duplicates notice is ONE row for a batch: keyed on the batch's first duplicate, naming
  // every one in `meta.duplicateUuids`. It stays while ANY of them still waits for an attachment
  // and is gone from every admin bell once none does. A row with no batch in its meta names the one
  // duplicate it is keyed on.
  admin_alumni_duplicate: ({ reader, target, meta }) => `(${isGlobalAdminSql(reader)}
    AND EXISTS (SELECT 1 FROM alumni_duplicate_flags bell_adf
      WHERE bell_adf."duplicateUuid" = ANY(
          ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(${meta}->'duplicateUuids') = 'array'
            THEN ${meta}->'duplicateUuids' ELSE '[]'::jsonb END)::uuid)
          || ARRAY[(${target})::uuid])
        AND ${alumniDuplicatePendingSql('bell_adf')}))`,
  // A stored Lydia credential Lydia refuses (owner, 2026-12-23): ONE row per refusal, to every global
  // admin, kept while the credential it names (`meta.subject`: a Provider kind or a Business vendor
  // token) is STILL refused - a key replaced or a later check that passes takes it off every bell.
  admin_lydia_credential_refused: ({ reader, meta }) => `(${isGlobalAdminSql(reader)}
    AND (EXISTS (SELECT 1 FROM lydia_platform_credentials bell_lpc
          WHERE bell_lpc.kind = ${meta}->>'subject' AND bell_lpc."lastCheckResult" = 'refused')
      OR EXISTS (SELECT 1 FROM lydia_business_key_status bell_lbs
          WHERE bell_lbs."vendorToken" = ${meta}->>'subject' AND bell_lbs."lastCheckResult" = 'refused')))`,
  // The question put to a form left open (owner, 2026-11-21): shown to the recipients the sweep
  // chose (`formManagerRecipients`: the MANAGE_FORMS holders of an association's form, the owner of a
  // personal one) while the question is STILL put - the form open, asked, not answered by a close,
  // a date or "Garder ouvert" (`staleOpenAskedSql`) - and only the row of the CURRENT question: it
  // names the `staleAskedAt` it was written for (`meta.askedAt`), so a form closed, reopened and
  // asked again does not bring back the rows of the first question.
  form_stale_open: ({ reader, target, meta }) => `EXISTS (SELECT 1 FROM forms bell_form
      WHERE bell_form.id = ${target} AND ${staleOpenAskedSql('bell_form')}
        AND bell_form."staleAskedAt" = (${meta}->>'askedAt')::timestamptz
        AND ${formManagerAsMemberSql('bell_form', reader)})`,
  // The refund owed on a payment over capacity, told to who can make it (owner, 2026-12-01): `postId`
  // is the association whose Business TOOK the payment, and the row is shown while its reader holds
  // there both rights a refund asks (`REFUNDER_FLAGS`), the answer is still owed one - refunded,
  // or promoted from the waiting list, it leaves every refunder's bell - and the association still
  // holds the Business that took it (a Business handed elsewhere takes its refunds with it).
  form_paid_over_capacity_refund: ({ reader, target, meta }) => `(${holdsAllFlagsSql(
    target,
    reader,
    AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT | AssociationPermissionFlag.MANAGE_PRODUCTS
  )}
    AND EXISTS (SELECT 1 FROM submissions bell_sub
      WHERE bell_sub.id = ${asUuidSql(`(${meta}->>'submissionId')`)}
        AND bell_sub."paymentStatus" = 'paid_over_capacity'
        AND EXISTS (SELECT 1 FROM ${HELD_BUSINESSES_SQL} bell_held
          WHERE bell_held."associationId" = ${target}
            AND btrim(bell_held."vendorToken") = btrim(bell_sub."lydiaVendorToken"))))`,
  // A payment delegation request (owner, 2026-12-01), told to the RECEIVER's `MANAGE_PRODUCTS`
  // holders (`postId`): shown while the request its row names (`meta.childId`, `meta.requestedAt`)
  // is still pending - accepted, refused, cancelled or replaced, it is gone from every bell.
  delegation_requested: ({ reader, target, meta }) => `(${holdsFlagSql(
    target,
    reader,
    AssociationPermissionFlag.MANAGE_PRODUCTS
  )}
    AND EXISTS (SELECT 1 FROM associations bell_child
      WHERE bell_child.id = ${asUuidSql(`(${meta}->>'childId')`)}
        AND bell_child."paymentParentAssociationId" = ${target}
        AND bell_child."paymentDelegationStatus" = 'pending'
        AND bell_child."paymentDelegationRequestedAt" = (${meta}->>'requestedAt')::timestamptz))`,
  // A student's association request, told to its BDE's MANAGE_ASSO holders (or the platform admins
  // when that BDE has none): shown while the request (`postId`) still waits AND its reader may still
  // decide it - a holder of MANAGE_ASSO in the request's BDE, or a platform admin where that BDE has
  // none (the rescue). The SAME rule as the decision queue and `mayDecide`: a bare platform-admin
  // flag grants nothing inside an association (`bdeHasNoAssoManagerSql` is their one fragment).
  association_request_pending: ({ reader, target }) => `EXISTS (SELECT 1
      FROM association_creation_requests bell_acr
      WHERE bell_acr.id = ${target} AND bell_acr.status = 'pending'
        AND (${holdsFlagSql('bell_acr."bdeId"', reader, AssociationPermissionFlag.MANAGE_ASSO)}
          OR (${isGlobalAdminSql(reader)} AND ${bdeHasNoAssoManagerSql('bell_acr."bdeId"')})))`,
  // The cash answers waiting for a form's managers (owner, 2026-12-01): shown to the managers the
  // sweep chose (`formManagerRecipients`) while the row names the form's CURRENT notice
  // (`meta.toldAt`) and cash still waits (`cashWaitingSql`) - the queue emptied, the form deleted
  // or its association archived, it clears.
  form_cash_pending: ({ reader, target, meta }) => `EXISTS (SELECT 1 FROM forms bell_form
      WHERE bell_form.id = ${target} AND ${cashNoticeFormLiveSql('bell_form')}
        AND bell_form."cashPendingToldAt" = (${meta}->>'toldAt')::timestamptz
        AND ${cashWaitingSql('bell_form')}
        AND ${formManagerAsMemberSql('bell_form', reader)})`,
};

/** The kinds whose row names something other than a post, re-asked by `targetBoundRowShownSql`. */
export const TARGET_BOUND_NOTIFICATION_TYPES: readonly NotificationType[] = (
  Object.keys(BELL_ROW_GATE) as NotificationType[]
).filter((type) => typeof BELL_ROW_GATE[type] === 'function');

/**
 * Bell row `n` is not target-bound, or the predicate of what it names admits its reader NOW
 * (`BELL_ROW_GATE`): ONE CASE over the row's type, so each row runs its own kind's correlated
 * subquery and nothing else, inside the bell's single statement (`bellPageQuery`, the index walk that
 * stops with the page). A row that fails is not served, so not counted unread either; it is left to
 * the 90-day sweep, exactly as a post-bound row.
 */
export function targetBoundRowShownSql(n: string): string {
  const row = bellRowRefs(n);
  const arms = TARGET_BOUND_NOTIFICATION_TYPES.map((type) => {
    const gate = BELL_ROW_GATE[type] as (refs: BellRowRefs) => string;
    return `WHEN '${type}' THEN ${gate(row)}`;
  });
  return `(CASE ${n}.type ${arms.join('\n    ')} ELSE true END)`;
}
