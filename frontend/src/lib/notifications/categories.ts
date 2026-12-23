/**
 * THE NOTIFICATION CATEGORIES A USER MAY SWITCH OFF - the client's mirror of the server's closed set.
 *
 * The server (`apps/chat-delivery-service/src/services/push-category.ts`) is the authority: it
 * decides before it sends, so a muted category costs no push at all. This list exists so the
 * settings screen can draw the switches and so this client's OWN local notifications (raised from a
 * WebSocket frame, where no push is involved) obey the same set. `categories.contract.test.ts` reads
 * the server file and fails when the two lists drift, because no compiler spans a service boundary.
 */
export const NOTIFICATION_CATEGORIES = [
  'messages',
  'channels',
  'posts',
  'comments',
  'mentions',
  'reactions',
  'events',
  'forms',
  'follows',
  'bookings',
  'birthdays',
  'suggestions',
  'moderation',
  'booking_managers',
  'referent_activity',
  'gallery',
] as const;

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/**
 * THE CATEGORIES WHOSE PUSH IS OFF UNTIL THE ACCOUNT TURNS IT ON (owner, "Deux niveaux",
 * 2026-11-11): the server's `OPT_IN_CATEGORIES`, pinned by the contract test. Such a category has TWO
 * switches: the category itself - "Suggestions dans l'app", ON by default (the follow suggestions,
 * the suggested posts of Pour toi, the trend rows of the bell) - and its push, OFF until turned on.
 * Each is switched off in one gesture (principle 3); the push never outlives the app switch.
 */
export const OPT_IN_CATEGORIES: readonly NotificationCategory[] = [
  'suggestions',
  'booking_managers',
  'gallery',
];

/**
 * The opt-in categories with ONE switch, the push's: there is nothing in the app to switch off
 * separately, so the settings screen draws the push switch alone (`booking_managers`, decision
 * 2026-12-13: a manager is told of a booking made on a space they manage, once they turned it on).
 */
export const PUSH_ONLY_CATEGORIES: readonly NotificationCategory[] = [
  'booking_managers',
  'gallery',
];

/**
 * The categories the GENERAL notification settings do not draw, because their switch lives in the
 * place that concerns them (owner, 2026-12-19): `referent_activity`, the neutral "new activity" push
 * of a VSS referent, is switched on the referents' home page, ON until switched off (owner, 2026-12-23, an ordinary opt-out category) (`/vss/referents`) - a screen only a
 * referent reaches - so the settings everyone opens say nothing of the scheme. The server and the
 * store still know the category; only the settings section skips it.
 */
export const SWITCHED_ELSEWHERE_CATEGORIES: readonly NotificationCategory[] = ['referent_activity'];

/** True when `value` is one of the closed set. */
export function isNotificationCategory(value: unknown): value is NotificationCategory {
  return (
    typeof value === 'string' && (NOTIFICATION_CATEGORIES as readonly string[]).includes(value)
  );
}

/**
 * Which switch governs a message notification raised locally for `conversationKey`: a community
 * salon (`channel_<uuid>`) is `channels`, every MLS conversation is `messages`. The same split the
 * server makes between a `type: 'channel'` push and a `type: 'message'` one.
 */
export function categoryOfConversation(conversationKey: string): NotificationCategory {
  return conversationKey.startsWith('channel_') ? 'channels' : 'messages';
}
