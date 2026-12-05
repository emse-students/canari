import { m } from '$lib/paraglide/messages';

/**
 * THE LABEL OF A POST PAGE'S BACK LINK, NAMED AFTER WHERE THE ARROW REALLY GOES (owner report,
 * 2026-12-03: a post opened from a conversation said "Retour aux publications").
 *
 * `origin` is `backOriginSection` of the entry (`navigation/backToOrigin.ts`): the section of the
 * page Back returns to, or null when the arrow follows the structural link to the feed (a cold open,
 * a push, a shared link, a reload). A section with no name of its own gets the plain "Retour": it is
 * still true, where a feed label would not be.
 */
export function postBackLabel(origin: string | null): string {
  switch (origin) {
    case null:
    case 'posts':
      return m.post_back_to_feed();
    case 'chat':
      return m.post_back_to_conversation();
    case 'communities':
      return m.post_back_to_community();
    case 'notifications':
      return m.post_back_to_notifications();
    default:
      return m.common_back();
  }
}
