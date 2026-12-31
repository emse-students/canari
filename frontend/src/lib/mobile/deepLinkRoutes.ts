import { MOBILE_APP_PROTOCOL } from './appSiteAssociation';
import type { OwnLink } from './ownSchemeLink';
import {
  CALENDAR_EVENT_PARAM,
  calendarHref,
  ADMIN_ALUMNI_DUPLICATES_ROUTE,
  ADMIN_MODERATION_ROUTE,
  ADMIN_PROFILE_CORRECTIONS_ROUTE,
  FOLLOW_REQUESTS_ROUTE,
  POST_COMMENT_PARAM,
  REPUBLICATION_REQUESTS_ROUTE,
  postHref,
} from '$lib/posts/notificationTarget';
import { formResponsesRoute } from '$lib/forms/responsesLink';
import type { AppPath } from '$lib/utils/internalPath';
import { BOOKINGS_HREF } from '$lib/bookings/routes';
import { ecosystemTapRoute, ecosystemTapTarget } from '$lib/navigation/ecosystemTap';

/**
 * The app route behind a `fr.emse.canari://<host>[/<id>]` link that opens a PAGE - the table a
 * notification tap lands through, kept apart from the hook that listens so it can be tested.
 *
 * The hosts are the ones the server writes into a social push (`socialDeepLink` in social-service)
 * and the ones Android and iOS build natively: `post/<id>`, `form/<id>`, `posts`, `calendar`,
 * `admin-agenda`, `live/<id>`, `republication-requests` (D38b), `follow-requests` (WP-F4),
 * `notifications` (WP-L8b), `bookings` (WP-N), `activity` (the referents' neutral push, 2026-12-19), `mail[/<conversation>]` (a new mail, lot 4), `ecosystem/<site>?dest=` (the MiGallery new-photos push), `admin-profile-corrections`, `admin-moderation` and `admin-alumni-duplicates`
 * (the global admins' queue notices, 2026-11-18) and
 * `form-responses/<id>` (the organiser alert for a payment over capacity). `posts` is what a payload
 * naming nothing falls back to on the server, and it has no id; the two agenda hosts and
 * `republication-requests` mirror `notificationHref` (the in-app bell).
 *
 * Returns null for a host this table does not own (chat, callback, payment and open have their own
 * handling) or for a host that needs an id and has none, so the caller can log instead of guessing.
 */
export function appRouteForDeepLink(u: OwnLink): AppPath | null {
  const id = decodeURIComponent(u.pathname.replace(/^\//, ''));
  switch (u.name) {
    case 'post': {
      if (!id) return null;
      // A comment, reply or mention push names the comment: the post page scrolls to it.
      return postHref(id, u.searchParams.get(POST_COMMENT_PARAM));
    }
    case 'form':
      return id ? `/forms/${encodeURIComponent(id)}` : null;
    // The organiser alert (a payment landed on a full form): that form's responses on the list.
    case 'form-responses':
      return id ? formResponsesRoute(id) : null;
    case 'posts':
      return '/posts';
    // An event notice names its event (`?event=`): the agenda opens it. A build that predates the
    // query lands on the agenda, which is what the host always meant.
    case 'calendar':
      return calendarHref(u.searchParams.get(CALENDAR_EVENT_PARAM));
    case 'admin-agenda':
      return '/admin/agenda';
    // "X est en live" (WP-L7): the live's own page, `/lives/<id>` - the same route its share link
    // opens. A payload naming no id lands on the feed, where the LIVE card is.
    case 'live':
      return id ? `/lives/${encodeURIComponent(id)}` : '/posts';
    // D38b: a request to let an association carry a personal post - the author's inbox.
    case 'republication-requests':
      return REPUBLICATION_REQUESTS_ROUTE;
    // WP-F4: a person asks to follow the reader - the inbox where it is answered.
    case 'follow-requests':
      return FOLLOW_REQUESTS_ROUTE;
    // WP-L8b: a notice whose subject has no page - a live moderators cut (deleted at its end), a
    // suspension or a withdrawal of the right to broadcast. Its row on the list says it.
    case 'notifications':
      return '/notifications';
    // WP-N: a booking cancelled, left, made for the reader, or about to start - Reservations,
    // where the reader's bookings are listed.
    case 'bookings':
      return BOOKINGS_HREF;
    // The neutral "new activity" push of a referent (owner, 2026-12-19): the host names nothing of
    // where it leads - a lock screen reads the link - and this is the one place that knows: the
    // referents' home. Floored at 1.12.0 with its key (`social_quiet_activity`).
    case 'activity':
      return '/vss/referents';
    // A new item in a global admin's queue (owner, 2026-11-18): the queue, where it is handled.
    case 'admin-profile-corrections':
      return ADMIN_PROFILE_CORRECTIONS_ROUTE;
    // The MiGallery "new photos" push (`fr.emse.canari://ecosystem/migallery?dest=/mes-photos`): the
    // sibling site's page, opened signed in by the route. A site or a path off the registry's
    // allowlist is no route (null: the tap lands on the notifications list, said by the caller).
    case 'ecosystem': {
      const target = ecosystemTapTarget(id, u.searchParams.get('dest'));
      return target ? ecosystemTapRoute(target.site.id, target.dest) : null;
    }
    case 'admin-moderation':
      return ADMIN_MODERATION_ROUTE;
    case 'admin-alumni-duplicates':
      return ADMIN_ALUMNI_DUPLICATES_ROUTE;
    // A new mail (lot 4, docs/wiki/mail-client-transport.md): its conversation in the Mail tab, or the
    // inbox when the notice named none. The page writes it ({@link mailAppLink}); the native builder carries it.
    case 'mail':
      return id ? `/mail/${encodeURIComponent(id)}` : '/mail';
    default:
      return null;
  }
}

/**
 * The association id behind a `fr.emse.canari://proposals/<associationId>` link - the tap of a
 * republication or co-organisation PROPOSAL push - or null for any other URL.
 *
 * It is not in {@link appRouteForDeepLink} because its page is reached by SLUG: the caller resolves
 * the id with `getAssociation` (`resolveNotificationHref`, the same path the notifications page
 * takes) before it can name a route.
 */
export function proposalQueueAssociationId(u: OwnLink): string | null {
  if (u.name !== 'proposals') return null;
  const id = decodeURIComponent(u.pathname.replace(/^\//, ''));
  return id || null;
}

/**
 * The app link a new-mail notification opens: the conversation in the Mail tab, or the inbox when the
 * message names no conversation. Read back by {@link appRouteForDeepLink}.
 */
export function mailAppLink(conversationId: string | null): string {
  return conversationId
    ? `${MOBILE_APP_PROTOCOL}//mail/${encodeURIComponent(conversationId)}`
    : `${MOBILE_APP_PROTOCOL}//mail`;
}
