import { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { NotificationType } from './notification-client-floor';

const logger = new Logger('NotificationCategory');

/**
 * THE READER'S NOTIFICATION SWITCHES, AS SOCIAL-SERVICE READS THEM - chat-delivery's
 * `notification_preference` (migrations 028 and 047 there), the same database on every estate.
 *
 * chat-delivery decides the PUSH (`services/push-category.ts`); this file decides what social-service
 * WRITES and SERVES under the same switches (docs/wiki/engagement.md, "Aligned with the charter"):
 * - TWO READINGS. In the app, a category is off when `"disabledCategories"` lists it - for
 *   "Suggestions" that is "Suggestions dans l'app", ON by default (owner, "Deux niveaux",
 *   2026-11-11: the carousel, "Suivez aussi...", the suggested posts of Pour toi, the trend rows of
 *   the bell). Its PUSH is opt-in ({@link OPT_IN_CATEGORIES}): pushed only when also listed in
 *   `"enabledCategories"`. Principle 3: each suggestion is switched off in one gesture.
 * - THE BELL is gated for suggestion and engagement content ONLY ({@link BELL_ROW_GATE}); a notice
 *   that asks the reader to act, or answers their own request, is always written.
 *
 * A spec reads chat-delivery's file to pin the opt-in list and the category ids to it: no compiler
 * spans a service boundary.
 */

/** chat-delivery's `OPT_IN_CATEGORIES`: never PUSHED until the account turns the push on. */
export const OPT_IN_CATEGORIES = ['suggestions', 'booking_managers', 'gallery'] as const;

/**
 * A NEW BOOKING TOLD TO THE PEOPLE WHO MANAGE ITS SPACE (owner, 2026-12-13, docs/wiki/decisions/
 * 2026-12-13/a-new-booking-can-notify-its-managers.md, charter principle 3). OFF until the account
 * turns it on, and a SINGLE switch: the bell row and the push are both written only for an account
 * whose `"enabledCategories"` lists it (`recipientsOptedIn`), so one gesture silences both.
 */
export const BOOKING_MANAGERS_CATEGORY = 'booking_managers';

/**
 * THE NEUTRAL "NEW ACTIVITY" TOLD TO A VSS DOSSIER'S REFERENTS (owner, 2026-12-19, charter principle 3,
 * docs/wiki/vss-referents-space.md). ON until the account switches it off (owner, 2026-12-23: opt-out,
 * so a referent who never chose is told; an explicit off is a `"disabledCategories"` entry), a SINGLE
 * switch and PUSH ONLY: nothing is written to the bell, and the id appears in no payload.
 */
export const REFERENT_ACTIVITY_CATEGORY = 'referent_activity';

/**
 * THE NEW PHOTOS OF THE READER ON MIGALLERY (N1, docs/wiki/migallery-notices.md). OFF until the account
 * turns it on, a SINGLE switch and PUSH ONLY: nothing is written to the bell.
 */
export const GALLERY_CATEGORY = 'gallery';

/** The category of every suggestion: in the app on by default, its push opt-in. */
export const SUGGESTIONS_CATEGORY = 'suggestions';

const OPT_IN_SQL = OPT_IN_CATEGORIES.map((c) => `'${c}'`).join(', ');

/**
 * A SQL boolean: category `category` (a SQL text expression - a parameter or a quoted literal) is
 * switched OFF IN THE APP for the account `user` - its row lists it in `"disabledCategories"`. An
 * account with no row has every category on. What the bell's writes and the suggestion surfaces ask.
 */
export function inAppCategoryOffSql(user: string, category: string): string {
  return `EXISTS (SELECT 1 FROM notification_preference nc_p
                   WHERE nc_p."userId" = ${user} AND nc_p."disabledCategories" ? ${category})`;
}

/**
 * A SQL boolean: category `category` is NOT PUSHED to the account `user` - off in the app, or an
 * opt-in category whose push the row does not list in `"enabledCategories"` (so an account with no
 * row is pushed no opt-in category). chat-delivery's `effectiveDisabledCategories`, in SQL: what the
 * daily push cap asks before it counts a push.
 */
export function pushCategoryOffSql(user: string, category: string): string {
  return `(${inAppCategoryOffSql(user, category)}
     OR (${category} IN (${OPT_IN_SQL})
         AND NOT EXISTS (SELECT 1 FROM notification_preference nc_e
                          WHERE nc_e."userId" = ${user} AND nc_e."enabledCategories" ? ${category})))`;
}

/**
 * `recipients` minus every reader who has NOT turned `category` on - an opt-in category with a single
 * switch (`BOOKING_MANAGERS_CATEGORY`): the account's `"enabledCategories"` lists it and its
 * `"disabledCategories"` does not. An account with no row is not kept. THROWS on a failed read, like
 * {@link recipientsWithCategoryOn}: the caller's own log names the notice, and writing every row
 * anyway would send what nobody asked for.
 */
export async function recipientsOptedIn(
  manager: Pick<EntityManager, 'query'>,
  category: string,
  recipients: readonly string[]
): Promise<string[]> {
  if (recipients.length === 0) return [];
  const rows: { userId: string }[] = await manager.query(
    `SELECT "userId" FROM notification_preference
      WHERE "userId" = ANY($1::varchar[]) AND "enabledCategories" ? $2::text
        AND NOT "disabledCategories" ? $2::text`,
    [[...recipients], category]
  );
  const on = new Set(rows.map((row) => row.userId));
  const kept = recipients.filter((id) => on.has(id));
  logger.debug(`[NOTIFY] category=${category}: ${kept.length} of ${recipients.length} opted in`);
  return kept;
}

/**
 * `recipients` minus every reader who switched `category` off (its `"disabledCategories"` lists it): the
 * reading of a category that is ON by default. An account with no row is kept. THROWS on a failed read:
 * the caller then tells nobody rather than everybody.
 */
export async function recipientsNotSwitchedOff(
  manager: Pick<EntityManager, 'query'>,
  category: string,
  recipients: readonly string[]
): Promise<string[]> {
  if (recipients.length === 0) return [];
  const rows: { r: string }[] = await manager.query(
    `SELECT r FROM unnest($1::varchar[]) r WHERE NOT ${inAppCategoryOffSql('r', '$2::text')}`,
    [[...recipients], category]
  );
  const on = new Set(rows.map((row) => row.r));
  const kept = recipients.filter((id) => on.has(id));
  logger.debug(
    `[NOTIFY] category=${category}: ${kept.length} of ${recipients.length} not switched off`
  );
  return kept;
}

/**
 * THE CATEGORY OF THE NOTICE OF A MODERATION ACT (charter, principles 1, 3 and 6): on by default, its
 * own switch in the settings, NO PUSH - the notice is in the bell and nowhere else. Switched off, no
 * notice is written; the act and its journal row are unaffected (moderation-and-blocking.md).
 */
export const MODERATION_CATEGORY = 'moderation';

/** A SQL boolean: the account `user` has "Suggestions dans l'app" on (the default). */
export function suggestionsOnSql(user: string): string {
  return `NOT ${inAppCategoryOffSql(user, `'${SUGGESTIONS_CATEGORY}'`)}`;
}

/**
 * Whether `userId` has "Suggestions dans l'app" on. A read that fails answers NO, said at WARN: a
 * page without suggestions is still a whole page, and showing one the reader switched off is what
 * the switch exists to prevent.
 */
export async function suggestionsOn(
  manager: Pick<EntityManager, 'query'>,
  userId: string
): Promise<boolean> {
  try {
    const rows: { enabled: boolean }[] = await manager.query(
      `SELECT ${suggestionsOnSql('$1::varchar')} AS enabled`,
      [userId]
    );
    return rows[0]?.enabled === true;
  } catch (e: unknown) {
    logger.warn(
      `[SUGGESTIONS] switch read failed for ${userId.slice(0, 8)} - no suggestion served: ${String(e)}`
    );
    return false;
  }
}

/**
 * THE CATEGORY EACH BELL TYPE'S PUSH FILES UNDER, the one chat-delivery applies (through the type's
 * content keys), or `null` for a type no switch governs: moderation of the reader's own account, the
 * answer to the reader's own request, a correction of their profile, an admin report. Pinned to
 * chat-delivery's filing by the spec. The BELL reads {@link BELL_ROW_GATE}, not this.
 */
export const NOTIFICATION_TYPE_CATEGORY: Readonly<Record<NotificationType, string | null>> = {
  comment: 'comments',
  reply: 'comments',
  reaction: 'reactions',
  mention: 'mentions',
  form_reminder: 'forms',
  association_post: 'posts',
  followed_post: 'posts',
  association_repost: 'posts',
  repost_proposed: 'posts',
  coorganise_proposed: 'events',
  event_proposed: 'events',
  event_validated: 'events',
  event_rejected: 'events',
  event_updated: 'events',
  event_deleted: 'events',
  event_pending: 'events',
  event_pending_coorganiser: 'events',
  event_pending_spaces: 'events',
  event_coorganiser_accepted: 'events',
  event_open: 'events',
  event_reminder: 'events',
  profile_correction_applied: null,
  profile_correction_refused: null,
  alumni_merge_done: null,
  association_request_pending: null,
  association_request_decided: null,
  repost_personal_requested: 'posts',
  repost_personal_accepted: null,
  repost_personal_refused: null,
  live_cut: null,
  live_suspended: null,
  live_withdrawn: null,
  live_reinstated: null,
  moderation_notice: MODERATION_CATEGORY,
  form_paid_over_capacity: 'forms',
  // No push at all (`cash-reminder.ts`): nothing chat-delivery files, so no category governs it.
  form_cash_expiring: null,
  form_balance_due: null,
  // The one push of the waiting list (a promotion): a form matter, under the EXISTING id.
  form_waitlist_promoted: 'forms',
  form_waitlist_promoted_payment_due: 'forms',
  lydia_payments_active: 'forms',
  lydia_payments_paused: 'forms',
  lydia_refund_issued: 'forms',
  lydia_cashier_added: null,
  lydia_responsable_handed_over: null,
  delegation_revoked: 'forms',
  delegation_receiver_not_ready: 'forms',
  delegation_resumed: 'forms',
  follow_request: 'follows',
  follow_accepted: 'follows',
  booking_cancelled: 'bookings',
  booking_withdrawn: 'bookings',
  booking_added: 'bookings',
  booking_reminder: 'bookings',
  booking_changed: 'bookings',
  booking_removed: 'bookings',
  // The opt-in is enforced ONLY where `booking_new` is written, `BookingNotificationsService.requested`
  // (through `recipientsOptedIn`): the bell and the push gates do not re-read it, so any second
  // writer of `booking_new` must go through `recipientsOptedIn` too.
  booking_new: BOOKING_MANAGERS_CATEGORY,
  booking_open: 'bookings',
  member_repost: 'posts',
  friend_reaction: 'posts',
  friend_comment: 'posts',
  birthday: 'birthdays',
  campus_trend: SUGGESTIONS_CATEGORY,
  // An item waiting in a global admin's queue: operational, no switch silences it.
  admin_profile_correction: null,
  admin_report: null,
  admin_alumni_duplicate: null,
  community_nickname_report: null,
  admin_lydia_credential_refused: null,
  form_stale_open: null,
  // The payment queues (owner, 2026-12-01). The refund notice's push is the organiser alert's own
  // key (`form_paid_over_capacity`, filed under `forms` by chat-delivery); the two others are never
  // pushed - no switch governs a bell row that asks its reader to act.
  form_paid_over_capacity_refund: null,
  delegation_requested: null,
  form_cash_pending: null,
};

/**
 * WHICH BELL ROWS A SWITCH MAY WITHHOLD - ONE ALLOWLIST (review of #3329, P2). A category switched
 * off stops its PUSH (chat-delivery); in the BELL it withholds ONLY suggestion and engagement
 * content - what the app volunteers to bring the reader back: a trend, a followed person's
 * activity, a birthday. NEVER a notice that asks the reader to act (a payment over capacity, paused
 * payments, a delegation not ready, a repost or an event awaiting their answer), the answer to their
 * own request (an event validated or rejected, a repost accepted or refused), one addressed to them
 * (a comment, a reaction, a mention), nor what they subscribed to. `null` = always written. A
 * `Record` over every type: a new type does not compile until it is classified, and the spec pins
 * the gated list.
 */
export const BELL_ROW_GATE: Readonly<Record<NotificationType, string | null>> = {
  // Suggestion and engagement content: withheld while its category is off in the app.
  campus_trend: SUGGESTIONS_CATEGORY,
  friend_reaction: 'posts',
  friend_comment: 'posts',
  birthday: 'birthdays',
  // The one notice ABOUT the reader that a switch withholds: principle 3 (one gesture) and 6. Written by
  // `noticeFromJournal`, which asks `inAppCategoryOffSql` itself - the act's own transaction.
  moderation_notice: MODERATION_CATEGORY,
  // Everything else is always written.
  comment: null,
  reply: null,
  reaction: null,
  mention: null,
  form_reminder: null,
  association_post: null,
  followed_post: null,
  association_repost: null,
  repost_proposed: null,
  coorganise_proposed: null,
  event_proposed: null,
  event_validated: null,
  event_rejected: null,
  event_updated: null,
  event_deleted: null,
  event_pending: null,
  event_pending_coorganiser: null,
  event_pending_spaces: null,
  event_coorganiser_accepted: null,
  event_open: null,
  event_reminder: null,
  profile_correction_applied: null,
  profile_correction_refused: null,
  alumni_merge_done: null,
  association_request_pending: null,
  association_request_decided: null,
  repost_personal_requested: null,
  repost_personal_accepted: null,
  repost_personal_refused: null,
  live_cut: null,
  live_suspended: null,
  live_withdrawn: null,
  live_reinstated: null,
  form_paid_over_capacity: null,
  form_cash_expiring: null,
  form_balance_due: null,
  form_waitlist_promoted: null,
  form_waitlist_promoted_payment_due: null,
  lydia_payments_active: null,
  lydia_payments_paused: null,
  lydia_refund_issued: null,
  lydia_cashier_added: null,
  lydia_responsable_handed_over: null,
  delegation_revoked: null,
  delegation_receiver_not_ready: null,
  delegation_resumed: null,
  follow_request: null,
  follow_accepted: null,
  booking_cancelled: null,
  booking_withdrawn: null,
  booking_added: null,
  booking_reminder: null,
  booking_changed: null,
  booking_removed: null,
  booking_new: null,
  booking_open: null,
  member_repost: null,
  admin_profile_correction: null,
  admin_report: null,
  admin_alumni_duplicate: null,
  community_nickname_report: null,
  admin_lydia_credential_refused: null,
  form_stale_open: null,
  form_paid_over_capacity_refund: null,
  delegation_requested: null,
  form_cash_pending: null,
};

/**
 * `recipients` minus every reader who switched off, in the app, the category that gates `type`'s bell
 * row ({@link BELL_ROW_GATE}). One statement; an always-written type answers every recipient
 * untouched. THROWS on a failed read: the caller's write then fails as a failed insert would, and its
 * own log names the notice - writing every row anyway would put back what the reader turned off.
 */
export async function recipientsWithCategoryOn(
  manager: Pick<EntityManager, 'query'>,
  type: NotificationType,
  recipients: readonly string[]
): Promise<string[]> {
  const category = BELL_ROW_GATE[type];
  if (!category || recipients.length === 0) return [...recipients];
  const rows: { r: string }[] = await manager.query(
    `SELECT r FROM unnest($1::varchar[]) r WHERE NOT ${inAppCategoryOffSql('r', '$2::text')}`,
    [recipients, category]
  );
  const on = new Set(rows.map((row) => row.r));
  const kept = recipients.filter((id) => on.has(id));
  if (kept.length < recipients.length) {
    logger.debug(
      `[NOTIFY] type=${type}: no bell row for ${recipients.length - kept.length} of ${recipients.length} (category ${category} off)`
    );
  }
  return kept;
}
