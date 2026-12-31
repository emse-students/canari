import { clientVersionAtLeast } from '../common/client-version';
import { LIVE_MIN_CLIENT_VERSION } from '../lives/live-client-version';
import type { PushContentKey } from './push-content';

/**
 * NEVER SEND A NOTIFICATION TO A CLIENT TOO OLD TO RENDER IT (owner, 2026-11-10).
 *
 * What it costs when nothing says so: `1.6.9` deployed campus trends at 15:49 UTC and every phone
 * still on `1.6.8` drew the new bell rows as "Une notification que cette version de l'application
 * ne peut pas afficher" - a sentence no server change can take back. A build knows exactly the
 * types it was built with (`KNOWN_NOTIFICATION_TYPES` in the frontend, the native `contentKey`
 * tables), so the server must know the FIRST build that knows each one, and compare it with the
 * build the reader runs:
 *
 * - **the bell** (`GET /api/posts/notifications`): the client names its build in
 *   `X-Canari-Client-Version` (`common/client-version.ts`) and the read serves only the rows whose
 *   type's floor it meets ({@link notificationTypesRenderableBy});
 * - **the push**: every push leaves through `PushService.notifyContent`, which writes its content
 *   key's floor ({@link PUSH_KEY_MIN_CLIENT}) as `minAppVersion`; chat-delivery skips each device
 *   whose REGISTERED build (`key_package.deviceAppVersion`) is below it.
 *
 * ADDING A TYPE: give it its floor here - the first release whose build draws it - in the same pull
 * request that adds it to the client. Nothing else is needed, and both maps are ALLOWLISTS that a
 * test holds against the client: `notification-client-floor.spec.ts` fails when a type of the
 * frontend's `KNOWN_NOTIFICATION_TYPES` has no floor here (or one here is unknown to the client),
 * and the compiler fails when a `PushContentKey` has none, or when `createNotification(s)` is handed
 * a type that is not a key of {@link NOTIFICATION_TYPE_MIN_CLIENT}.
 * docs/wiki/legacy-compatibility.md, "Checklist - a NEW notification type".
 */

/**
 * The build a reader is assumed to run when the notifications read names NONE. Every build up to
 * `1.6.9` reads the bell without the header (the header joins the read in `1.6.10`), so a headerless
 * read is one of them - and the types it was served before this rule existed (every floor up to
 * `1.6.9`) stay served to it, as they were: hiding a follow request from a `1.6.9` phone to protect
 * an older one would take away what the reader already has. EVERY TYPE ADDED FROM NOW ON carries a
 * floor above this, so no headerless read ever receives one. It is a FACT about the builds, never a
 * setting: it never moves.
 */
export const HEADERLESS_CLIENT_VERSION = '1.6.9';

/**
 * The first build that honours `quiet` on a post's one live notification (owner, 2026-11-14;
 * docs/wiki/engagement.md, "The owner's decision of 2026-11-14"). A QUIET update carries it as its
 * floor: a build before it ignores `quiet` and `collapseId` and would ring every comment, uncapped,
 * so it is sent the alerts only - its notification shows the first event, the bell holds them all.
 * The version the change is planned for (`1.7.0`); a patch release in between carrying the code only
 * loses the silent updates, never an alert.
 */
export const POST_ACTIVITY_QUIET_MIN_CLIENT_VERSION = '1.7.0';

/**
 * The first build that draws and composes the two admin queue notices (owner, 2026-11-18): the bell
 * types `admin_profile_correction` / `admin_report` and their push keys.
 */
export const ADMIN_QUEUE_NOTICE_MIN_CLIENT_VERSION = '1.7.1';

/**
 * The first build that draws the reminder before an event a person joined (`event_reminder`, owner,
 * 2026-12-24, docs/wiki/event-participation.md) and carries its native push tables.
 */
export const EVENT_REMINDER_MIN_CLIENT_VERSION = '1.12.4';

/**
 * The first build that draws the notice of a validated event whose SPACES changed
 * (`event_pending_spaces`, reform F7, docs/wiki/event-slice-validation.md): the version it is planned for.
 */
export const EVENT_PENDING_SPACES_MIN_CLIENT_VERSION = '1.12.6';

/** The first build that draws the balance notice (`form_balance_due`, G-DEPOSIT): the version it is planned for. */
export const FORM_BALANCE_DUE_MIN_CLIENT_VERSION = '1.12.6';

/**
 * The first build that draws the Alumni duplicate notice (`admin_alumni_duplicate`) and opens its
 * deep-link host: the third admin queue notice.
 */
export const ALUMNI_DUPLICATE_NOTICE_MIN_CLIENT_VERSION = '1.8.3';

/**
 * The first build that draws a reported community nickname's notice to that community's moderators
 * (`community_nickname_report`, owner, 2026-12-01) and composes its push key. A moderator on an older
 * build is told nothing until they update: their community still reaches the report through "Modifier
 * les pseudos", and the admins are the recourse only for a community with no moderator at all.
 */
export const COMMUNITY_NICKNAME_REPORT_MIN_CLIENT_VERSION = '1.8.5';

/**
 * The first build that draws the question put to a form left open (`form_stale_open`, owner,
 * 2026-11-21): the bell row and the card of the managers' list.
 */
export const FORM_STALE_OPEN_MIN_CLIENT_VERSION = '1.8.0';

/**
 * The first build that knows the waiting list (owner, 2026-11-23, `forms/waitlist.ts`): the bell row
 * and the push key of a promotion, and the fill page that asks to join the list.
 */
export const FORM_WAITLIST_MIN_CLIENT_VERSION = '1.8.0';

/**
 * The first build that draws the notice of a co-organisation accepted on an event still waiting for
 * validation (`event_coorganiser_accepted`, WP-COORG-ACCEPT-NOTICE): the bell row and the push key.
 */
export const COORGANISER_ACCEPTED_MIN_CLIENT_VERSION = '1.8.2';

/**
 * The first build that draws the three payment-queue notices (owner, 2026-12-01): the refund owed to
 * who can make it (`form_paid_over_capacity_refund`), a payment delegation request told to its
 * receiver (`delegation_requested`) and the cash answers waiting for a form's managers
 * (`form_cash_pending`). Bell rows only - the refund notice's push is the organiser alert's existing
 * key - so no push key of their own.
 */
export const PAYMENT_QUEUE_NOTICE_MIN_CLIENT_VERSION = '1.8.5';

/**
 * The first build that draws a moderation notice (`moderation_notice`, owner, 2026-11-15, decision 14)
 * and opens one's own hidden post read-only. A bell row only: no push, so no push key.
 */
export const MODERATION_NOTICE_MIN_CLIENT_VERSION = '1.9.0';

/**
 * The first build that draws the notice an alumnus gets when an admin's merge of their old account
 * completes (`alumni_merge_done`, 2026-12-11). Its bell row is drawn from here.
 */
export const ALUMNI_MERGE_DONE_MIN_CLIENT_VERSION = '1.10.1';

/**
 * The first build whose native push tables carry `social_alumni_merge_done` (2026-12-26). A build
 * below it would show the key as an unknown one, so its push is withheld (its bell row still shows
 * from {@link ALUMNI_MERGE_DONE_MIN_CLIENT_VERSION}).
 */
export const ALUMNI_MERGE_DONE_PUSH_MIN_CLIENT_VERSION = '1.12.4';

/**
 * The first build that draws the two association-request notices (owner, 2026-12-24): a request
 * waiting for the BDE's managers (`association_request_pending`) and its answer to the requester
 * (`association_request_decided`). Bell rows only: no push, so no push key.
 */
export const ASSOCIATION_REQUEST_NOTICE_MIN_CLIENT_VERSION = '1.12.4';

/**
 * The first build that draws the notice told to the global admins when Lydia refuses a stored
 * credential (`admin_lydia_credential_refused`, owner, 2026-12-23). A bell row only: no push, so no
 * push key. An older build draws the neutral unknown-type row, a wrong sentence no server change can
 * take back, so the row is held back from it.
 */
export const LYDIA_CREDENTIAL_REFUSED_MIN_CLIENT_VERSION = '1.12.3';

/** The first build that draws a campus trend as a suggestion rather than as a person (2026-11-10). */
export const CAMPUS_TREND_MIN_CLIENT_VERSION = '1.6.10';

/**
 * THE FIRST BUILD THAT DRAWS EACH BELL TYPE, `null` for a type every admitted build draws (known by
 * `1.2.9`, the `minClientVersion` floor of 2026-10-29). Read from the release tags
 * (`KNOWN_NOTIFICATION_TYPES` of each `frontend/src/lib/posts/notificationTarget.ts`) on 2026-11-10.
 */
export const NOTIFICATION_TYPE_MIN_CLIENT = {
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
  profile_correction_applied: null,
  profile_correction_refused: null,
  alumni_merge_done: ALUMNI_MERGE_DONE_MIN_CLIENT_VERSION,
  association_request_pending: ASSOCIATION_REQUEST_NOTICE_MIN_CLIENT_VERSION,
  association_request_decided: ASSOCIATION_REQUEST_NOTICE_MIN_CLIENT_VERSION,
  repost_personal_requested: '1.3.1',
  repost_personal_accepted: '1.3.1',
  repost_personal_refused: '1.3.1',
  live_cut: '1.3.1',
  form_paid_over_capacity: '1.4.0',
  live_suspended: '1.4.0',
  live_withdrawn: '1.4.0',
  // The lift of a withdrawal (1.7.0): the first build that draws it.
  // The floor compares the core version only (`1.7.0-alpha.N` counts as 1.7.0): tester builds below
  // alpha 9 pass it without drawing the type - accepted, testers only.
  live_reinstated: '1.7.0',
  follow_request: '1.5.1',
  follow_accepted: '1.5.1',
  booking_cancelled: '1.5.1',
  booking_withdrawn: '1.5.1',
  booking_added: '1.5.1',
  booking_reminder: '1.5.1',
  lydia_payments_active: '1.5.3',
  lydia_payments_paused: '1.5.3',
  lydia_refund_issued: '1.5.3',
  member_repost: '1.6.0',
  lydia_cashier_added: '1.6.0',
  event_pending_coorganiser: '1.6.3',
  event_pending_spaces: EVENT_PENDING_SPACES_MIN_CLIENT_VERSION,
  booking_changed: '1.6.3',
  booking_removed: '1.6.3',
  // A new booking told to the managers who opted in (owner, 2026-12-13): first drawn by 1.10.2.
  booking_new: '1.10.2',
  delegation_revoked: '1.6.3',
  delegation_receiver_not_ready: '1.6.3',
  delegation_resumed: '1.6.3',
  friend_reaction: '1.6.9',
  friend_comment: '1.6.9',
  birthday: '1.6.9',
  booking_open: '1.6.9',
  event_open: '1.6.9',
  // The reminder before an event the reader joined (owner, 2026-12-24): first drawn by 1.12.4.
  event_reminder: EVENT_REMINDER_MIN_CLIENT_VERSION,
  // `1.6.9` knew the type and drew it as a PERSON ("Quelqu'un", an "UI" avatar, a colon followed by
  // nothing): the first build that draws it as a suggestion is the floor.
  campus_trend: CAMPUS_TREND_MIN_CLIENT_VERSION,
  // A new item in a global admin's queue (owner, 2026-11-18): the first build that draws it.
  admin_profile_correction: ADMIN_QUEUE_NOTICE_MIN_CLIENT_VERSION,
  admin_report: ADMIN_QUEUE_NOTICE_MIN_CLIENT_VERSION,
  admin_alumni_duplicate: ALUMNI_DUPLICATE_NOTICE_MIN_CLIENT_VERSION,
  // A reported nickname, told to its community's moderators (owner, 2026-12-01).
  community_nickname_report: COMMUNITY_NICKNAME_REPORT_MIN_CLIENT_VERSION,
  // A stored Lydia credential Lydia refuses, told to the global admins (owner, 2026-12-23).
  admin_lydia_credential_refused: LYDIA_CREDENTIAL_REFUSED_MIN_CLIENT_VERSION,
  // The heir of a Lydia Responsable hand-over (2026-11-20): the first build that draws it. The
  // `1.7.2` pre-releases already out do not, and a floor compares the version core only.
  lydia_responsable_handed_over: '1.7.3',
  // The member's one notice before their cash hold expires (owner decision of 2026-11-21): the
  // first build that draws it, the version it is planned for.
  form_cash_expiring: '1.8.0',
  // The member's one notice before the balance of a payment in two times is due (G-DEPOSIT): a bell row only.
  form_balance_due: FORM_BALANCE_DUE_MIN_CLIENT_VERSION,
  // The question put to a form left open (owner, 2026-11-21): the first build that draws it. A bell
  // row only, no push, so no push key.
  form_stale_open: FORM_STALE_OPEN_MIN_CLIENT_VERSION,
  event_coorganiser_accepted: COORGANISER_ACCEPTED_MIN_CLIENT_VERSION,
  // The one notice of the waiting list, a promotion (owner, 2026-11-23): the first build that draws it.
  form_waitlist_promoted: FORM_WAITLIST_MIN_CLIENT_VERSION,
  // The same promotion on a paid online form, whose place is held for the payment (`payment_due`).
  form_waitlist_promoted_payment_due: FORM_WAITLIST_MIN_CLIENT_VERSION,
  // The payment queues (owner, 2026-12-01): the first build that draws them.
  form_paid_over_capacity_refund: PAYMENT_QUEUE_NOTICE_MIN_CLIENT_VERSION,
  delegation_requested: PAYMENT_QUEUE_NOTICE_MIN_CLIENT_VERSION,
  form_cash_pending: PAYMENT_QUEUE_NOTICE_MIN_CLIENT_VERSION,
  // The person told which place moderated their content or account (decision 14).
  moderation_notice: MODERATION_NOTICE_MIN_CLIENT_VERSION,
} as const satisfies Readonly<Record<string, string | null>>;

/** A type a bell row may carry: one whose floor is declared above, and nothing else. */
export type NotificationType = keyof typeof NOTIFICATION_TYPE_MIN_CLIENT;

/** The notices that are a push and never a bell row: a live does not outlive its moment (L3). */
export const PUSH_ONLY_NOTIFICATION_TYPES = ['live_started', 'live_mention'] as const;

/** One of {@link PUSH_ONLY_NOTIFICATION_TYPES}. */
export type PushOnlyNotificationType = (typeof PUSH_ONLY_NOTIFICATION_TYPES)[number];

/**
 * THE FIRST BUILD WHOSE NATIVE TABLES (`CanariFirebaseMessagingService.kt`, `canari_push.mm`, the
 * NSE) COMPOSE EACH PUSH KEY, `null` for a key every admitted build composes. Read from the release
 * tags on 2026-11-10. A device below a key's floor would show the server's French sentence - or,
 * for a live, open a route its build answers with a 404 - so it is not rung at all.
 */
export const PUSH_KEY_MIN_CLIENT: Readonly<Record<PushContentKey, string | null>> = {
  social_mention: null,
  social_reply: null,
  social_comment: null,
  social_reaction: null,
  social_association_post: null,
  social_followed_post: null,
  social_association_repost: null,
  social_repost_proposed: null,
  social_coorganise_proposed: null,
  form_opening_soon: null,
  form_open: null,
  event_proposed: null,
  event_validated: null,
  event_rejected: null,
  event_updated: null,
  event_deleted: null,
  event_pending: null,
  social_repost_personal_requested: '1.3.1',
  // The lives floor, stricter than the key: a build below it answers every /lives route with a 404.
  social_live_started: LIVE_MIN_CLIENT_VERSION,
  social_live_cut: '1.4.0',
  social_live_suspended: '1.4.0',
  social_live_withdrawn: '1.4.0',
  social_live_reinstated: '1.7.0',
  form_paid_over_capacity: '1.4.0',
  // The waiting list's variant of the organiser alert: its native strings ship with the list.
  form_paid_over_capacity_waitlisted: FORM_WAITLIST_MIN_CLIENT_VERSION,
  form_waitlist_promoted: FORM_WAITLIST_MIN_CLIENT_VERSION,
  form_waitlist_promoted_payment_due: FORM_WAITLIST_MIN_CLIENT_VERSION,
  social_follow_request: '1.5.1',
  social_follow_accepted: '1.5.1',
  social_booking_cancelled: '1.5.1',
  social_booking_withdrawn: '1.5.1',
  social_booking_added: '1.5.1',
  social_booking_reminder: '1.5.1',
  lydia_payments_active: '1.5.3',
  lydia_payments_paused: '1.5.3',
  lydia_refund_issued: '1.5.3',
  social_member_repost: '1.6.0',
  social_booking_changed: '1.6.3',
  social_booking_removed: '1.6.3',
  social_booking_new: '1.10.2',
  social_quiet_activity: '1.12.0',
  social_gallery_new_photos: '1.12.1',
  delegation_revoked: '1.6.3',
  delegation_receiver_not_ready: '1.6.3',
  delegation_resumed: '1.6.3',
  event_pending_coorganiser: '1.6.3',
  event_pending_spaces: EVENT_PENDING_SPACES_MIN_CLIENT_VERSION,
  event_coorganiser_accepted: COORGANISER_ACCEPTED_MIN_CLIENT_VERSION,
  social_friend_reaction: '1.6.9',
  social_friend_comment: '1.6.9',
  social_live_mention: '1.6.9',
  social_birthday: '1.6.9',
  social_booking_open: '1.6.9',
  social_event_open: '1.6.9',
  social_event_reminder: EVENT_REMINDER_MIN_CLIENT_VERSION,
  // `1.6.9` composed "Une publication fait réagir votre espace"; "Suggestion : ..." is `1.6.10`'s.
  social_campus_trend: CAMPUS_TREND_MIN_CLIENT_VERSION,
  social_campus_trend_photo: CAMPUS_TREND_MIN_CLIENT_VERSION,
  social_campus_trend_video: CAMPUS_TREND_MIN_CLIENT_VERSION,
  social_admin_profile_correction: ADMIN_QUEUE_NOTICE_MIN_CLIENT_VERSION,
  social_admin_report: ADMIN_QUEUE_NOTICE_MIN_CLIENT_VERSION,
  social_admin_alumni_duplicate: ALUMNI_DUPLICATE_NOTICE_MIN_CLIENT_VERSION,
  social_alumni_merge_done: ALUMNI_MERGE_DONE_PUSH_MIN_CLIENT_VERSION,
  social_community_nickname_report: COMMUNITY_NICKNAME_REPORT_MIN_CLIENT_VERSION,
};

/**
 * The data key a push carries its floor in. chat-delivery reads and REMOVES it before the send
 * (`MIN_APP_VERSION_DATA_KEY` in its `utils/app-version.ts`; a spec pins the two spellings).
 */
export const MIN_APP_VERSION_DATA_KEY = 'minAppVersion';

/**
 * The bell types a reader running `clientVersion` can draw: every type whose floor it meets. A read
 * that names no build is {@link HEADERLESS_CLIENT_VERSION}; one that names an unreadable build is
 * served the types every admitted build draws (`null` floors) and nothing else - fail closed.
 */
export function notificationTypesRenderableBy(
  clientVersion: string | undefined
): NotificationType[] {
  const version = clientVersion ?? HEADERLESS_CLIENT_VERSION;
  return (Object.keys(NOTIFICATION_TYPE_MIN_CLIENT) as NotificationType[]).filter((type) => {
    const floor: string | null = NOTIFICATION_TYPE_MIN_CLIENT[type];
    return floor === null || clientVersionAtLeast(version, floor) === true;
  });
}
