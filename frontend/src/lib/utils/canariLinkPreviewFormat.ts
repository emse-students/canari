import type { PostEntity, PostMediaRef } from '$lib/posts/api';
import { markdownToPlainText, truncateForMeta } from '$lib/seo/text';
import { m } from '$lib/paraglide/messages';
import { inAppPathFromHref } from '$lib/utils/publicAppUrl';
import { CALENDAR_EVENT_PARAM } from '$lib/posts/notificationTarget';
import { routeIconFor, routeNameFor, type LinkIconKey } from '$lib/utils/canariLinkRoutes';
import { isUuidLike } from '$lib/utils/uuidShape';

/**
 * The badge shown on an in-app card that has nothing more specific to say than "this
 * goes to Canari" - the counterpart of the HOST chip an external card carries. A brand
 * name, so it is deliberately not localized.
 */
export const CANARI_BADGE_LABEL = 'Canari';

/** Resolved metadata for an in-app Canari link (chat / post preview cards). */
export interface CanariLinkPreview {
  kind: 'post' | 'form' | 'association' | 'profile' | 'route' | 'game' | 'event' | 'live' | 'space';
  /** The amber chip: the KIND of thing linked to, never a repeat of {@link title}. */
  categoryLabel: string;
  title: string;
  subtitle?: string;
  /**
   * The section's glyph, drawn on the thumbnail tile when the target has no picture of its own: a
   * page named for its section shows that section's icon, never the Canari logo every card wore.
   */
  icon?: LinkIconKey | null;
  /** Public image URL (form banner, association logo) - shown as the small thumbnail. */
  imageUrl?: string | null;
  /**
   * The person whose photo is the thumbnail. An ID and never a URL: an avatar URL carries the
   * viewer's token, so the tile builds it at the draw (`CanariLinkPreviewMedia`). A cached card
   * would otherwise keep a URL built before a token was held, or one of a past day.
   */
  avatarUserId?: string | null;
  /**
   * What to draw when {@link imageUrl} is null or fails to load: the initials of `name` on the
   * shared avatar placeholder (communities), instead of the Canari logo. `seed` keeps the colour.
   */
  placeholder?: { seed: string; name: string } | null;
  /**
   * The post's OWN first image, still encrypted (mediaId/key/iv) - never a URL, unlike
   * {@link imageUrl}. Rendered as a full-width banner BELOW the logo/text row, by the same
   * authenticated decrypt path a post uses in its own feed. Never sent anywhere unauthenticated
   * (unlike the external Open Graph card, which has no access to the CEK and falls back to the
   * association logo alone).
   */
  postImage?: PostMediaRef | null;
  /**
   * The post itself when it is a REEL, null otherwise: a reel's card opens it straight in the
   * reels viewer rather than on its page (user, 2026-10-23). It is the post the reader's OWN
   * session read, so the viewer shows exactly what this reader may see.
   */
  reelPost?: PostEntity | null;
}

export type CanariLinkTarget =
  | { kind: 'post'; postId: string }
  | { kind: 'form'; formId: string }
  | { kind: 'guest-form'; formId: string }
  | { kind: 'association'; slug: string }
  | { kind: 'profile'; userId: string }
  | { kind: 'community-invite'; token: string }
  | { kind: 'group-invite'; token: string }
  /** `/games/player/<userId>`: a player's minesweeper page. */
  | { kind: 'game-player'; userId: string }
  /** `/games/replay/<scoreId>` and `/games/profile/<scoreId>`: one game, read by a global admin. */
  | { kind: 'game-score'; scoreId: string; view: 'replay' | 'profile' }
  /** `/calendar?event=<uuid>`: one agenda event (the link a notification and a push carry). */
  | { kind: 'calendar-event'; eventId: string }
  | { kind: 'live'; liveId: string }
  | { kind: 'booking-space'; spaceId: string }
  | { kind: 'route'; label: string; icon: LinkIconKey | null };

/**
 * Parses an in-app href into a fetch target, or null when the route is not supported.
 */
export function parseCanariLinkTarget(href: string): CanariLinkTarget | null {
  const path = inAppPathFromHref(href);
  if (!path) return null;

  const pathname = path.split(/[?#]/)[0] || '/';
  const post = pathname.match(/^\/posts\/([^/]+)$/);
  if (post) return { kind: 'post', postId: post[1] };

  const form = pathname.match(/^\/forms\/([^/]+)$/);
  if (form) return { kind: 'form', formId: form[1] };

  // The guest address of a public form: the one a post or a chat carries, since a form that takes
  // guest answers is SHARED by it (`formSharePath`). It names the same form as `/forms/<id>`.
  const guestForm = pathname.match(/^\/f\/([^/]+)$/);
  if (guestForm) return { kind: 'guest-form', formId: guestForm[1] };

  // The association itself and the public sections of its page (`/associations/<slug>/calendar`):
  // the same entity seen from inside. The EDIT pages are a manager's screen, named by the route.
  const asso = pathname.match(
    /^\/(?:associations|lists)\/([^/]+)(?:\/(?:posts|calendar|members|shop|partnerships))?$/
  );
  if (asso && asso[1] !== 'new') return { kind: 'association', slug: asso[1] };

  const profile = pathname.match(/^\/profile\/([^/]+)$/);
  if (profile) return { kind: 'profile', userId: profile[1] };

  const communityInvite = pathname.match(/^\/c\/join\/([^/]+)$/);
  if (communityInvite) return { kind: 'community-invite', token: communityInvite[1] };

  const groupInvite = pathname.match(/^\/g\/join\/([^/]+)$/);
  if (groupInvite) return { kind: 'group-invite', token: groupInvite[1] };

  const player = pathname.match(/^\/games\/player\/([^/]+)$/);
  if (player) return { kind: 'game-player', userId: player[1] };

  const gameScore = pathname.match(/^\/games\/(replay|profile)\/([^/]+)$/);
  if (gameScore && isUuidLike(gameScore[2])) {
    return {
      kind: 'game-score',
      scoreId: gameScore[2],
      view: gameScore[1] as 'replay' | 'profile',
    };
  }

  // The agenda names an event in its address (`?event=<uuid>`); anything else there is the agenda.
  if (pathname === '/calendar') {
    const eventId = new URLSearchParams(path.split('#')[0].split('?')[1] ?? '')
      .get(CALENDAR_EVENT_PARAM)
      ?.trim();
    if (eventId && isUuidLike(eventId)) return { kind: 'calendar-event', eventId };
  }

  const live = pathname.match(/^\/lives\/([^/]+)$/);
  if (live) return { kind: 'live', liveId: live[1] };

  // `manage` and `edit` are a manager's screens: named by the route, never by the space.
  const space = pathname.match(/^\/bookings\/spaces\/([^/]+)$/);
  if (space && isUuidLike(space[1])) return { kind: 'booking-space', spaceId: space[1] };

  // A page the app names gets its own name and its section's icon; one it does not know keeps the
  // generic word and no icon (`canariLinkRoutes.coverage.test.ts` keeps that list empty).
  return {
    kind: 'route',
    label: routeNameFor(pathname) ?? m.link_label_generic(),
    icon: routeIconFor(pathname),
  };
}

/** Display name for a post author (association or user). */
export function postAuthorDisplayName(post: PostEntity): string {
  if (post.association?.name) return post.association.name;
  const first = post.authorFirstName?.trim();
  const last = post.authorLastName?.trim();
  if (first && last) return `${first} ${last}`;
  if (first) return first;
  if (last) return last;
  if (post.authorDisplayName?.trim()) return post.authorDisplayName.trim();
  return post.authorId ?? m.post_author_fallback();
}

/** Short title line from post markdown. */
export function postPreviewTitle(post: PostEntity): string {
  const plain = markdownToPlainText(post.markdown);
  if (!plain) return m.shared_post_no_text();
  return truncateForMeta(plain, 100);
}
