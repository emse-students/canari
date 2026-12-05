/**
 * THE SYSTEM ACTOR'S PICTURE - ONE DERIVATION (owner, 2026-12-01).
 *
 * A bell row, a post, a notice or a push written by the SYSTEM carries the actor id `system` and the
 * name "Canari". That id is not a user: no photo exists for it, so a generic avatar fell through to
 * the initials of the word "Canari" - "CA" - on the form-left-open question and on every other
 * system-originated row (Lydia notices, admin queues, campus trends). The system actor's face is the
 * Canari mark, and every surface asks THIS module whether an id is the system's rather than
 * re-spelling `'system'` (`systemActorAvatar.guard.test.ts` fails on a second spelling or on an
 * initials avatar fed the word "Canari").
 *
 * The id itself is the chat's `SYSTEM_SENDER_ID` (one sentinel for "nobody, the app"); the server
 * spells it `SYSTEM_ACTOR_ID` in `post-notifications.service.ts`.
 */
import { SYSTEM_SENDER_ID, isSystemSender } from '$lib/utils/chat/messageOrder';

/** The actor id of a system-originated item. */
export const SYSTEM_ACTOR_ID = SYSTEM_SENDER_ID;

/** The Canari mark (the one drawing every icon comes from), served from the static root. */
export const CANARI_MARK_SRC = '/favicon.svg';

/** The same mark as a raster, for a web `Notification` icon (browsers draw PNG, not always SVG). */
export const CANARI_NOTIFICATION_ICON_SRC = '/favicon.png';

/** The system actor's display name, for the accessible label only - never for initials. */
export const SYSTEM_ACTOR_LABEL = 'Canari';

/** Does this actor or user id name the system, whose face is the Canari mark and never initials? */
export function isSystemActorId(id: string | null | undefined): boolean {
  return typeof id === 'string' && isSystemSender(id.trim());
}
