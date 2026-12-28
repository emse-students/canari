/**
 * The `target` naming a person's follow-request inbox (WP-F4), and the deep-link host for it: the tap
 * of a `follow_request` push. A build older than the inbox does not own the host and lands on the
 * notifications list (the hook's unknown-host branch), where the request's row is.
 */
export const FOLLOW_REQUESTS_TARGET = 'follow-requests';

/** The `target` naming a person's republication requests page (D38b), and the deep-link host for it. */
export const REPUBLICATION_REQUESTS_TARGET = 'republication-requests';

/**
 * The `target` naming the reader's own notifications list, and the deep-link host for it: the tap of
 * a notice whose subject has no page - a live moderators cut (deleted when it ended), a suspension or
 * a withdrawal of the right to broadcast (WP-L8b). The row on that list is what says it.
 */
export const NOTIFICATIONS_TARGET = 'notifications';

/**
 * The `target` naming ONE FORM'S RESPONSES, and the deep-link host for it: the tap of the organiser
 * alert (a payment landed on a full form, `form_paid_over_capacity`). The responses are an accordion
 * on the forms list, not a page, so the app opens `/forms?responses=<formId>` - a form's own
 * `form/<id>` link opens the page that ANSWERS it, which is not where a refund is decided.
 */
export const FORM_RESPONSES_TARGET = 'form-responses';

/**
 * The `target` naming the reader's Reservations page (WP-N), and the deep-link host for it: the tap
 * of a bookings notice - a cancellation, a withdrawal, an addition, a reminder. The page lists the
 * reader's bookings, the cancelled ones included, so every notice lands where its booking is.
 */
export const BOOKINGS_TARGET = 'bookings';

/**
 * The `target` naming the NEUTRAL "new activity" landing, and the deep-link host for it: the tap of
 * `social_quiet_activity` (owner, 2026-12-19). The name says nothing of where it leads - the link is
 * in the payload, which a lock screen, FCM and APNs can read - and the app resolves it to the
 * referents' home (`appRouteForDeepLink`). Floored at 1.12.0 with its key.
 */
export const ACTIVITY_TARGET = 'activity';

/**
 * The `target` naming the MiGallery "new photos" push's tap, and the deep-link host for it: the app
 * opens `/ecosystem/migallery?dest=/mes-photos`, which opens the site signed in through the sign-in
 * handoff. A typed target, from a closed set - the site and the path are written HERE, never taken
 * from a payload. A build that predates the host lands on the notifications list (unknown-host
 * branch), where the row is; the Android manifest and `tauri.conf.json` declare the host.
 */
export const GALLERY_TAP_TARGET = 'ecosystem';

/** The link {@link GALLERY_TAP_TARGET} writes: MiGallery's "mes photos", `dest` URL-encoded. */
export const GALLERY_TAP_LINK = 'fr.emse.canari://ecosystem/migallery?dest=%2Fmes-photos';

/**
 * The `target`s naming the three global-admin queues a notice announces an item in (owner, 2026-11-18),
 * and the deep-link hosts for them: the profile corrections (`/admin/profile-corrections`), the
 * moderation reports (`/admin/moderation`) and the Alumni duplicates (`/admin/alumni-duplicates`). Floored at the build that owns the hosts, so no
 * device is sent a host it cannot open: `ADMIN_QUEUE_NOTICE_MIN_CLIENT_VERSION` (1.7.1) for the first
 * two, `ALUMNI_DUPLICATE_NOTICE_MIN_CLIENT_VERSION` (1.8.3) for the Alumni duplicates.
 */
export const ADMIN_PROFILE_CORRECTIONS_TARGET = 'admin-profile-corrections';
/** See {@link ADMIN_PROFILE_CORRECTIONS_TARGET}. */
export const ADMIN_MODERATION_TARGET = 'admin-moderation';
/** See {@link ADMIN_PROFILE_CORRECTIONS_TARGET}: the Alumni duplicates (`/admin/alumni-duplicates`). */
export const ADMIN_ALUMNI_DUPLICATES_TARGET = 'admin-alumni-duplicates';

/** The admin queue targets, a closed set: a host is written only for one of these. */
const ADMIN_QUEUE_TARGETS: readonly string[] = [
  ADMIN_PROFILE_CORRECTIONS_TARGET,
  ADMIN_MODERATION_TARGET,
  ADMIN_ALUMNI_DUPLICATES_TARGET,
];

/**
 * WHERE A SOCIAL PUSH GOES WHEN IT IS TAPPED, as a deep link the SERVER writes.
 *
 * A tap is handled natively and the two platforms used to disagree about what it needed. Android
 * built the link from `postId` / `formId` itself; iOS opens `userInfo["deepLink"]` and nothing else,
 * and the notification service extension never wrote one for a post or a form - so on an iPhone the
 * tap launched the app and left it where it was. One field the server fills is one implementation:
 * both platforms already prefer an explicit `deepLink` over anything they derive.
 *
 * The routes mirror `notificationHref` in the frontend (the in-app bell): a form reminder opens its
 * form, an event proposal opens the validation queue, every other agenda notice opens the calendar,
 * and a post notice opens the post. The hosts are resolved by `appRouteForDeepLink` in the frontend.
 *
 * @param data - The flat push data the caller built (`postId`, `commentId`, `formId`, `action`,
 *   `associationId`, `queueAssociationId`, `liveId`).
 */
export function socialDeepLink(data: Record<string, string>): string {
  const formId = data.formId;
  // Before the plain form link: the organiser alert carries the form too, and must open its
  // RESPONSES rather than the page that answers it. A typed target, from a closed set.
  if (formId && data.target === FORM_RESPONSES_TARGET) {
    return `fr.emse.canari://${FORM_RESPONSES_TARGET}/${encodeURIComponent(formId)}`;
  }
  if (formId) return `fr.emse.canari://form/${encodeURIComponent(formId)}`;
  // The agenda's six notices carry `action` and the ASSOCIATION, never a post: a pending event has no
  // page of its own, so a proposal goes to the queue where it is acted on and the rest to the agenda.
  if (data.action) {
    if (data.action === 'proposed') return 'fr.emse.canari://admin-agenda';
    // A notice whose event still exists names it: the agenda opens that event (`?event=`, a query so
    // a build that predates it still lands on the agenda). A refused or deleted one names none.
    return data.eventId
      ? `fr.emse.canari://calendar?event=${encodeURIComponent(data.eventId)}`
      : 'fr.emse.canari://calendar';
  }
  // A republication or co-organisation PROPOSAL: its `postId` is the receiving association, and the
  // page that matters is that association's proposal queue, which the app reaches by slug (see
  // `proposalQueueAssociationId` in the frontend). Without this the push landed on the feed.
  if (data.queueAssociationId) {
    return `fr.emse.canari://proposals/${encodeURIComponent(data.queueAssociationId)}`;
  }
  // A live started (WP-L7): the live itself - the app opens `/lives/<id>` (`appRouteForDeepLink`).
  // A build below the lives floor has no such route, which is why the live keys' client floor
  // (`notification-client-floor.ts`) asks chat-delivery to skip devices known to run one.
  if (data.liveId) return `fr.emse.canari://live/${encodeURIComponent(data.liveId)}`;
  // A request to the AUTHOR to republish their personal post (D38b): their own requests page, where
  // the answer is given. A TYPED target, from a closed set - never a path the payload names.
  if (data.target === REPUBLICATION_REQUESTS_TARGET) {
    return `fr.emse.canari://${REPUBLICATION_REQUESTS_TARGET}`;
  }
  // A follow request (WP-F4): the inbox where it is answered. Before `postId`, which a follow notice
  // carries as the ASKER's id - a `post/<id>` link would open a post that does not exist.
  if (data.target === FOLLOW_REQUESTS_TARGET) {
    return `fr.emse.canari://${FOLLOW_REQUESTS_TARGET}`;
  }
  // A notice with no page of its own (a cut live, a suspension, a withdrawal): the notifications
  // list, where its row says it. Before `postId`, which such a notice carries as the live's id or
  // the member's - a `post/<id>` link would open a post that does not exist.
  if (data.target === NOTIFICATIONS_TARGET) {
    return `fr.emse.canari://${NOTIFICATIONS_TARGET}`;
  }
  // A new item in a global admin's queue: the queue itself, where it is handled.
  if (data.target && ADMIN_QUEUE_TARGETS.includes(data.target)) {
    return `fr.emse.canari://${data.target}`;
  }
  // A bookings notice (WP-N): Reservations. Before `postId`, which such a notice never carries as
  // a post - its row's id is the BOOKING's.
  if (data.target === BOOKINGS_TARGET) {
    return `fr.emse.canari://${BOOKINGS_TARGET}`;
  }
  // The neutral "new activity" of a referent: a typed target, from a closed set.
  if (data.target === ACTIVITY_TARGET) {
    return `fr.emse.canari://${ACTIVITY_TARGET}`;
  }
  // The MiGallery new-photos push: a fixed link (site and path written here, never the payload's).
  if (data.target === GALLERY_TAP_TARGET) return GALLERY_TAP_LINK;
  const postId = data.postId;
  if (postId) {
    const post = `fr.emse.canari://post/${encodeURIComponent(postId)}`;
    // A comment, a reply or a mention in a comment opens the post AT that comment: the app scrolls
    // to it (`?comment=`, read by `appRouteForDeepLink` and the post page). A query rather than a
    // path segment, so a build that predates it still opens the post.
    return data.commentId ? `${post}?comment=${encodeURIComponent(data.commentId)}` : post;
  }
  return 'fr.emse.canari://posts';
}
