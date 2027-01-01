import type { PostNotification } from './api';
import type { AppPath } from '$lib/utils/internalPath';
import { BOOKINGS_HREF } from '$lib/bookings/routes';
import { isUuidLike } from '$lib/utils/uuidShape';
import { formResponsesRoute } from '$lib/forms/responsesLink';

/**
 * The author's inbox of republication requests (D38b) - where a `repost_personal_requested`
 * notification and its push (`fr.emse.canari://republication-requests`) both land.
 */
export const REPUBLICATION_REQUESTS_ROUTE = '/notifications/requests' satisfies AppPath;

/**
 * The reader's inbox of follow requests (WP-F4) - where a `follow_request` notification and its push
 * (`fr.emse.canari://follow-requests`) both land.
 */
export const FOLLOW_REQUESTS_ROUTE = '/notifications/follow-requests' satisfies AppPath;

/**
 * The three global-admin queues a notice announces a new item in (owner, 2026-11-18; the Alumni
 * duplicates, 2026-11-26) - where an `admin_profile_correction` / `admin_report` /
 * `admin_alumni_duplicate` row and its push (`fr.emse.canari://admin-...`) land.
 */
export const ADMIN_PROFILE_CORRECTIONS_ROUTE = '/admin/profile-corrections' satisfies AppPath;
/** See {@link ADMIN_PROFILE_CORRECTIONS_ROUTE}. */
export const ADMIN_MODERATION_ROUTE = '/admin/moderation' satisfies AppPath;
/** See {@link ADMIN_PROFILE_CORRECTIONS_ROUTE}. */
export const ADMIN_ALUMNI_DUPLICATES_ROUTE = '/admin/alumni-duplicates' satisfies AppPath;
/** Where an `admin_lydia_credential_refused` row lands: Admin > Plateforme > Paiements > Identifiants. */
export const ADMIN_LYDIA_CREDENTIALS_ROUTE =
  '/admin/platform/payments/credentials' satisfies AppPath;

/**
 * The help page a new Lydia cashier is sent to (enrolment lot 3): what Lydia Pro is, what the role
 * allows, and what to do with Lydia's SMS. Also linked from the association's "Caissiers" section.
 */
export const LYDIA_PRO_HELP_ROUTE = '/help/lydia-pro' satisfies AppPath;

/**
 * The query parameter naming the comment a post link opens at - written by the server into a
 * comment push (`socialDeepLink` in social-service), by the bell for a row a comment wrote, and read
 * by the post page.
 */
export const POST_COMMENT_PARAM = 'comment';

/** The query parameter naming the EVENT the agenda opens at, written into a notice or push link. */
export const CALENDAR_EVENT_PARAM = 'event';

/**
 * The agenda, opened at one event when one is named - the one spelling shared by the bell
 * (`notificationHref`) and a notification tap (`appRouteForDeepLink`). The page asks the server for
 * the event (its visibility is the server's, never the link's), moves to its month and opens its
 * detail; an event the reader cannot see or that is gone leaves the agenda with a short message.
 */
export function calendarHref(eventId?: string | null): AppPath {
  // Only an id the server can parse: anything else is the plain agenda, never a 400 on arrival.
  return eventId && isUuidLike(eventId)
    ? `/calendar?${CALENDAR_EVENT_PARAM}=${encodeURIComponent(eventId)}`
    : '/calendar';
}

/** The event id a stored notice names in its `meta` (written by the server), or null for an older row. */
function metaEventId(meta: PostNotification['meta']): string | null {
  const id = meta?.eventId;
  return typeof id === 'string' && id !== '' ? id : null;
}

/**
 * Whether a navigation reached a post page that was ALREADY on screen: it left from and arrived at
 * the same path (the same post, the same URL pushed again included). The navigation that MOUNTS the
 * page comes from elsewhere (or from nowhere, on a cold start), so it is never counted: counting it
 * would fire the card's focus watcher on mount, after the card captured its starting value.
 */
export function isRepeatNavigationToSamePage(nav: {
  from: { url: { pathname: string } } | null;
  to: { url: { pathname: string } } | null;
}): boolean {
  return nav.from !== null && nav.to !== null && nav.from.url.pathname === nav.to.url.pathname;
}

/**
 * A post's page, opened at one comment when one is named - the one spelling shared by the bell
 * (`notificationHref`) and a notification tap (`appRouteForDeepLink`), so the two land alike.
 */
export function postHref(postId: string, commentId?: string | null): AppPath {
  const route: AppPath = `/posts/${encodeURIComponent(postId)}`;
  return commentId ? `${route}?${POST_COMMENT_PARAM}=${encodeURIComponent(commentId)}` : route;
}

/**
 * WHERE A NOTIFICATION GOES WHEN IT IS OPENED - the one answer, for both surfaces.
 *
 * The bell dropdown and `/notifications` render the same rows and, until this existed, each decided
 * the destination for itself with its own copy of the same ternary. That is the divergence that
 * comes free with a second copy: the row's own body text had already been through it once, reading
 * `@Marie` on the page and `@[a3f2...]` in the dropdown, and a destination is worse - one surface
 * silently sends a reader somewhere the other does not.
 *
 * WHAT `postId` HOLDS DEPENDS ON THE TYPE, which is why this is a switch and not a template. For a
 * post notification it is a post; for a form reminder it is a form; for the agenda's six it is the
 * ASSOCIATION the event belongs to, because a pending event has no page of its own until it is
 * validated. The event itself is named in `meta.eventId` (and in `postId` for `event_open`), so a
 * notice about an event that still exists opens THAT event in the agenda (`calendarHref`); a refusal
 * or a deletion has no detail to open and a row stored before the id was written names none - both
 * keep the plain agenda, never a guess by title. The validators' rows open the queue, where acting
 * happens. Whether the reader may see the event is decided by the server when the agenda asks.
 */
export function notificationHref(
  notif: Pick<PostNotification, 'type' | 'postId' | 'meta' | 'commentId'>
): AppPath | null {
  switch (notif.type) {
    // The member's own cash answer about to expire opens the same form page, where the answer is.
    case 'form_reminder':
    case 'form_cash_expiring':
    case 'form_balance_due':
    // A waiting answer became a registration: the form page shows it, with its payment when due.
    case 'form_waitlist_promoted':
    case 'form_waitlist_promoted_payment_due':
      return `/forms/${notif.postId}`;
    // A payment landed on a full form (`postId` is the FORM): its manager is sent to that form's
    // responses, where the paid-over-capacity answer is, not to the page that answers the form.
    case 'form_paid_over_capacity':
    // The question put to a form left open (`postId` is the FORM): the same page, whose row for
    // that form carries the three answers (close, keep open, set a date).
    case 'form_stale_open':
    // The cash answers waiting for their validation (`postId` is the FORM): the same page, where
    // the answers waiting for cash are validated.
    case 'form_cash_pending':
      return formResponsesRoute(notif.postId);
    // A calendar manager was told an event is waiting: send them where they can validate it, not to
    // the month view where a pending event is a grey square among thirty.
    case 'event_proposed':
      return '/admin/agenda';
    // A student's association request waits for the BDE's managers: the decision queue.
    case 'association_request_pending':
      return '/admin/association-requests';
    // The answer to the reader's own request: the page that lists their requests.
    case 'association_request_decided':
      return '/associations/request';
    // The proposer was told what happened to theirs. A refusal or a deletion leaves no event to
    // open: the agenda shows it gone.
    case 'event_rejected':
    case 'event_deleted':
      return '/calendar';
    // A validated or updated event, one sent back to the queue by a date change, and a partner's
    // acceptance of an event still waiting: the event is still there, and the row names it.
    case 'event_validated':
    case 'event_updated':
    case 'event_pending':
    case 'event_pending_spaces':
    case 'event_coorganiser_accepted':
      return calendarHref(metaEventId(notif.meta));
    // The same type reaches the organiser, the partners AND the validators; the validators' row
    // (meta.audience, written with the push's 'proposed' action) opens the validation queue like
    // an event proposal, everybody else the event.
    case 'event_pending_coorganiser':
      return notif.meta?.audience === 'validators'
        ? '/admin/agenda'
        : calendarHref(metaEventId(notif.meta));
    // The answer to a profile correction request: `postId` holds the REQUEST's id, which has no page
    // of its own - the profile is where the corrected data, or the request's state, is shown.
    case 'profile_correction_applied':
    case 'profile_correction_refused':
    // An admin's merge of the reader's old account into their Alumni one completed (D48): `postId`
    // holds the MERGE's id, which has no page - the profile shows the merged data.
    case 'alumni_merge_done':
      return '/profile';
    // An association refunded the reader (Lydia refunds, lot 4): their purchases, where the payment
    // now reads as refunded. `postId` is the association's id, which that page does not need.
    case 'lydia_refund_issued':
      return '/account/purchases';
    // The association's proposal queue is reached by SLUG, which this synchronous function cannot
    // look up: `resolveNotificationHref` owns these two.
    // A member was added as a Lydia cashier: the page saying what Lydia Pro is and what to do next.
    // The heir of a Lydia Responsable hand-over: the same page - the role is held in Lydia Pro.
    case 'lydia_cashier_added':
    case 'lydia_responsable_handed_over':
      return LYDIA_PRO_HELP_ROUTE;
    case 'repost_proposed':
    case 'coorganise_proposed':
    case 'lydia_payments_active':
    case 'lydia_payments_paused':
    case 'delegation_revoked':
    case 'delegation_receiver_not_ready':
    case 'delegation_resumed':
    // A delegation request (`postId` is the RECEIVER) and a refund owed (`postId` is the association
    // that TOOK the payment): sections of that association, reached by its slug.
    case 'delegation_requested':
    case 'form_paid_over_capacity_refund':
      return null;
    // D38b: the author was asked to let an association carry a personal post. Their inbox is where
    // the answer is given; `postId` is the post, which the inbox row links to.
    case 'repost_personal_requested':
      return REPUBLICATION_REQUESTS_ROUTE;
    // A person asks to follow the reader (WP-F4): the inbox where it is answered. `postId` is the
    // ASKER's id, never a post.
    case 'follow_request':
      return FOLLOW_REQUESTS_ROUTE;
    // The person the reader asked accepted: their profile. `postId` is that person's id.
    case 'follow_accepted':
      return `/profile/${encodeURIComponent(notif.postId)}`;
    // A followed person's birthday: their profile, where the reader can wish it. `postId` is that
    // person's id (docs/wiki/birthdays.md).
    case 'birthday':
      return `/profile/${encodeURIComponent(notif.postId)}`;
    // The types whose `postId` IS a post.
    case 'comment':
    case 'reply':
    case 'reaction':
    case 'mention':
    case 'association_post':
    case 'followed_post':
    case 'association_repost':
    // WP-F6: a person the reader follows reposted the post.
    case 'member_repost':
    // Engagement WP-9: a person the reader follows reacted to or commented on the post.
    case 'friend_reaction':
    case 'friend_comment':
    // Engagement WP-10: a post of the reader's space took off.
    case 'campus_trend':
    // D38b: the proposer was told the author's answer - the post shows it (carried, or not).
    case 'repost_personal_accepted':
    case 'repost_personal_refused':
      // A row a comment wrote (a comment, a reply, a mention in a comment, a friend's comment)
      // names it since migration 132, and opens the post AT that comment, as its push does.
      return postHref(notif.postId, notif.commentId);
    // A live a moderator cut (`postId` is the live, deleted when it ended): the row tells the
    // broadcaster and goes nowhere - there is no page of a live that no longer exists. The same for
    // the right to broadcast suspended or withdrawn (WP-L8b; `postId` is the member's own id).
    case 'live_cut':
    case 'live_suspended':
    case 'live_withdrawn':
    case 'live_reinstated':
      return null;
    // A moderation notice (decision 14): a hidden post opens, READ-ONLY, for the person whose it is
    // (`meta.openable`, written by the server only for that case); a deleted post or comment, or a
    // mute, has nothing to open - `postId` is then a gone post or an account.
    case 'moderation_notice':
      return notif.meta?.openable === true ? postHref(notif.postId, null) : null;
    // The bookings' notices (WP-N): `postId` is the BOOKING, which has no page of its own - the
    // reader's bookings are listed on Reservations (a cancelled one there too, marked).
    case 'booking_cancelled':
    case 'booking_withdrawn':
    case 'booking_added':
    case 'booking_reminder':
    case 'booking_changed':
    case 'booking_removed':
    case 'booking_new':
      return BOOKINGS_HREF;
    // The openings told to an association's followers (engagement WP-4): `postId` is the booking
    // SPACE, which Reservations lists; for an event it is the EVENT, which the agenda shows.
    case 'booking_open':
      return BOOKINGS_HREF;
    case 'event_open':
      return calendarHref(notif.postId);
    // The reminder before an event the reader joined (owner, 2026-12-24): `postId` is the EVENT.
    case 'event_reminder':
      return calendarHref(notif.postId);
    // A new item in a global admin's queue (owner, 2026-11-18): `postId` is the REQUEST or the
    // REPORT, which has no page of its own - the queue is where it is handled. The row is served only
    // while the item waits, so a tap never lands on an item already handled by another admin.
    case 'admin_profile_correction':
      return ADMIN_PROFILE_CORRECTIONS_ROUTE;
    case 'admin_report':
      return ADMIN_MODERATION_ROUTE;
    // A reported community NICKNAME told to that community's moderators (owner, 2026-12-01): they act
    // in the community's "Modifier les pseudos", which no route opens, so the row is its own content -
    // seen on the list, which its push opens.
    case 'community_nickname_report':
      return null;
    case 'admin_alumni_duplicate':
      return ADMIN_ALUMNI_DUPLICATES_ROUTE;
    // A stored Lydia credential Lydia refuses (owner, 2026-12-23): `postId` is the association or the
    // Provider kind, which has no page of its own - the credentials screen lists every account.
    case 'admin_lydia_credential_refused':
      return ADMIN_LYDIA_CREDENTIALS_ROUTE;
    // A type this build does not know has an id of unknown meaning. The old default sent it to
    // `/posts/<id>`, a dead link for anything that is not a post.
    default:
      return null;
  }
}

/**
 * Every notification type this build can render and route. `NotificationRow` and `notificationHref`
 * both reason about exactly this set (a test walks every member through both), so a type outside it is one NEITHER can show or open.
 */
export const KNOWN_NOTIFICATION_TYPES: ReadonlySet<string> = new Set([
  'comment',
  'reply',
  'reaction',
  'mention',
  'form_reminder',
  'form_paid_over_capacity',
  'form_paid_over_capacity_refund',
  'form_cash_expiring',
  'form_balance_due',
  'form_cash_pending',
  'form_stale_open',
  'form_waitlist_promoted',
  'form_waitlist_promoted_payment_due',
  'association_post',
  'followed_post',
  'association_repost',
  'member_repost',
  'friend_reaction',
  'friend_comment',
  'campus_trend',
  'repost_proposed',
  'coorganise_proposed',
  'repost_personal_requested',
  'repost_personal_accepted',
  'repost_personal_refused',
  'event_proposed',
  'event_validated',
  'event_rejected',
  'event_updated',
  'event_deleted',
  'event_pending',
  'event_pending_coorganiser',
  'event_pending_spaces',
  'event_coorganiser_accepted',
  'profile_correction_applied',
  'profile_correction_refused',
  'alumni_merge_done',
  'association_request_pending',
  'association_request_decided',
  'live_cut',
  'live_suspended',
  'live_withdrawn',
  'live_reinstated',
  'moderation_notice',
  'follow_request',
  'follow_accepted',
  'birthday',
  'booking_cancelled',
  'booking_withdrawn',
  'booking_added',
  'booking_reminder',
  'booking_changed',
  'booking_removed',
  'booking_new',
  'booking_open',
  'event_open',
  'event_reminder',
  'lydia_payments_active',
  'lydia_payments_paused',
  'lydia_cashier_added',
  'lydia_responsable_handed_over',
  'lydia_refund_issued',
  'delegation_revoked',
  'delegation_receiver_not_ready',
  'delegation_resumed',
  'delegation_requested',
  'admin_profile_correction',
  'admin_report',
  'admin_alumni_duplicate',
  'community_nickname_report',
  'admin_lydia_credential_refused',
]);

/** Whether this build knows how to render and route a notification of this type. */
export function isKnownNotificationType(type: string): boolean {
  return KNOWN_NOTIFICATION_TYPES.has(type);
}

/** Types already reported, so a list of fifty rows of one new type logs ONE line. */
const reportedUnknownTypes: Record<string, true> = {};

/**
 * Says, once per type, that a notification of a type this build does not know reached the screen.
 * A newer server can send one to an older client; the row stays neutral and unlinked, and this line
 * is what tells a reader of the log WHY - never a silent swallow.
 */
export function reportUnknownNotificationType(type: string): void {
  if (reportedUnknownTypes[type]) return;
  reportedUnknownTypes[type] = true;
  console.warn(`[notifications] unknown notification type "${type}": shown neutral, no link`);
}

/**
 * The notification types whose `postId` names an ASSOCIATION BY ID, and whose page is reached by
 * slug - so the destination needs one lookup `notificationHref` cannot make synchronously.
 * `repost_proposed` (D38) and `coorganise_proposed` (D39) send their acceptors to the one proposal
 * queue (section key `collaborations`; the old `republications` segment redirects to it).
 */
const ASSOCIATION_QUEUE_TYPES: Record<
  string,
  string | ((meta: PostNotification['meta']) => string)
> = {
  repost_proposed: 'collaborations',
  coorganise_proposed: 'collaborations',
  // An association's Lydia payments became active / were paused: its collection section (the Lydia account).
  lydia_payments_active: 'collection',
  lydia_payments_paused: 'collection',
  // An entity collecting through a payment delegation (a list) was paused or resumed: its
  // collection section, where it picks a receiver (`/associations/<slug>/edit` of a list forwards
  // to the list route, section kept).
  delegation_revoked: 'collection',
  delegation_receiver_not_ready: 'collection',
  delegation_resumed: 'collection',
  // A payment delegation request, told to the RECEIVER: its delegation section, where it is
  // accepted or refused (owner, 2026-12-01); both halves of the old delegation page live in collection.
  delegation_requested: 'collection',
  // A refund owed on a payment over capacity, told to who can make it: the purchases of the
  // association that took the payment, where "Rembourser" is - or, for a delegate's payment
  // (`meta.delegated`), the collection section, where that delegate's payments are listed.
  form_paid_over_capacity_refund: (meta) => (meta?.delegated === true ? 'collection' : 'sales'),
};

/**
 * WHERE A NOTIFICATION GOES, including the types that need the association's slug first.
 *
 * `lookupSlug` resolves an association id to its slug (`getAssociation`); it is a parameter so the
 * routing stays testable without a network. Null means the type has no destination. A lookup that fails REJECTS - the caller says the
 * notification could not be opened, rather than sending the reader somewhere else.
 */
export async function resolveNotificationHref(
  notif: Pick<PostNotification, 'type' | 'postId' | 'meta' | 'commentId'>,
  lookupSlug: (associationId: string) => Promise<string>
): Promise<AppPath | null> {
  const queue = ASSOCIATION_QUEUE_TYPES[notif.type];
  if (!queue) return notificationHref(notif);
  const section = typeof queue === 'function' ? queue(notif.meta) : queue;
  const slug = await lookupSlug(notif.postId);
  return `/associations/${encodeURIComponent(slug)}/edit/${section}`;
}
