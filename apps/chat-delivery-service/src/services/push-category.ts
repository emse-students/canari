import { keysKnownBy } from '../utils/app-version';

/**
 * THE CATEGORIES A USER MAY SWITCH OFF, AND WHICH PUSH BELONGS TO WHICH - the one place either is written.
 *
 * A category is a property of the PUSH, never of a client: the server decides before it sends, so a
 * muted category costs no FCM/APNs message at all and no client has to remember to filter. The
 * frontend mirrors the id list (`frontend/src/lib/notifications/categories.ts`) and a contract test
 * reads this file to pin the two together, because no compiler spans a service boundary.
 *
 * The ids are a CLOSED set and the persisted value is the set of DISABLED ones, so a new category
 * ships ON for every account with no migration - "everything on" is the default by construction -
 * EXCEPT the {@link OPT_IN_CATEGORIES}, which are off until the account turns them on (migration 047).
 */
export const NOTIFICATION_CATEGORIES = [
  /** 1-to-1 and group MLS conversations. */
  'messages',
  /** Messages in community salons (the per-salon level in social-service still applies first). */
  'channels',
  /** An association's publication, or one by someone the reader follows - a post or a live. */
  'posts',
  /** A comment, or a reply to the reader's comment. */
  'comments',
  /** The reader was @-mentioned in a post or a comment. */
  'mentions',
  /** A reaction to the reader's message or post. */
  'reactions',
  /** Calendar events: proposed, validated, rejected, updated, deleted, pending. */
  'events',
  /** Form openings and reminders, and a payment that landed on a full form (to its managers). */
  'forms',
  /** Someone asks to follow the reader, or accepted the reader's request (WP-F4). */
  'follows',
  /**
   * The reader's bookings (WP-N, Q-R15): a cancellation, a participant who left, being added to
   * one, the reminder before a slot. Off, the bell still lists them - only the push is not sent.
   */
  'bookings',
  /**
   * The birthday of a person the reader follows, told on the morning of the day (owner, 2026-11-08,
   * docs/wiki/birthdays.md): a category of its own, because the owner asked that it can be switched
   * off on its own. Off, the bell still lists it - only the push is not sent.
   */
  'birthdays',
  /**
   * EVERY SUGGESTION, ONE SWITCH, OFF UNTIL TURNED ON (owner, 2026-11-10, "Nos principes"; docs/wiki/
   * engagement.md, "Aligned with the charter"): the campus-trend push and bell row, the follow
   * suggestions and the suggested posts of Pour toi - social-service reads the same switch before it
   * writes or serves any of them. Independent of `posts`, because it is news about accounts the
   * reader does not follow. A build older than the switch draws none for it; it is also too old to be
   * sent a trend at all (social-service's client floor).
   */
  'suggestions',
  /**
   * THE NOTICE OF A MODERATION ACT (owner, 2026-11-15, decision 14; charter principles 3 and 6): which
   * place hid or deleted the reader's content or muted them. ON by default, switched off in one
   * gesture, and it has NO PUSH - nothing here files a content key under it: social-service writes
   * the bell row only while the switch is on (`MODERATION_CATEGORY`, `noticeFromJournal`).
   */
  'moderation',
  /**
   * A NEW BOOKING ON A SPACE THE READER MANAGES (owner, 2026-12-13; charter principle 3, decision
   * docs/wiki/decisions/2026-12-13/a-new-booking-can-notify-its-managers.md): ONE switch, OFF until
   * the account turns it on - the account's `"enabledCategories"` lists it. social-service writes
   * the bell row and the push only for an account that did (`recipientsOptedIn`).
   */
  'booking_managers',
  /**
   * THE NEUTRAL "NEW ACTIVITY" PUSH OF A REFERENT (owner, 2026-12-19; charter principle 3, docs/wiki/
   * vss-referents-space.md): ONE switch, ON until the account switches it off (owner, 2026-12-23: a
   * plain opt-out category, `"disabledCategories"`), PUSH ONLY - nothing is written to the bell. The id is never in a payload and never says what the activity is; the switch
   * is drawn on the referents' home page and nowhere in the general notification settings.
   */
  'referent_activity',
  /**
   * NEW PHOTOS OF THE READER ON MIGALLERY (owner, 2026-11-07: the gallery notice is opt-in; docs/wiki/
   * migallery-notices.md): ONE switch, OFF until the account turns it on, PUSH ONLY - nothing is
   * written to the bell. The sentence is fixed and carries no count, no album and no photo.
   */
  'gallery',
] as const;

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/**
 * THE CATEGORIES WHOSE PUSH IS OFF UNTIL THE ACCOUNT TURNS IT ON (owner, 2026-11-10, "Nos
 * principes", and "Deux niveaux", 2026-11-11). Two switches per such category:
 * - `"disabledCategories"` lists it when the account switched the category OFF altogether - for
 *   `suggestions`, "Suggestions dans l'app" (on by default: the carousel, "Suivez aussi...", the
 *   suggested posts of Pour toi, the trend rows of the bell);
 * - `"enabledCategories"` (migration 047) lists it when the account turned its PUSH on.
 * It is pushed only when both say so; an account with no row is never pushed one. social-service's
 * `push/notification-category.ts` names the same list, and its spec reads this file to pin them.
 */
export const OPT_IN_CATEGORIES: readonly NotificationCategory[] = [
  'suggestions',
  'booking_managers',
  'gallery',
];

/** True for a category that is off until the account turns it on ({@link OPT_IN_CATEGORIES}). */
export function isOptInCategory(category: NotificationCategory): boolean {
  return OPT_IN_CATEGORIES.includes(category);
}

/** The account's two stored switch sets, unknown ids dropped; `enabled` holds opt-in ids only. */
export interface StoredSwitches {
  /** The categories switched off altogether (for an opt-in one: in the app too). */
  disabled: NotificationCategory[];
  /** The opt-in categories whose PUSH was turned on. */
  enabled: NotificationCategory[];
}

/** Reads a row's two columns (`null` for an account that never saved: nothing off, no push on). */
export function storedSwitches(
  row: { disabledCategories?: unknown; enabledCategories?: unknown } | null
): StoredSwitches {
  const list = (value: unknown): NotificationCategory[] =>
    (Array.isArray(value) ? (value as unknown[]) : []).filter(isNotificationCategory);
  const disabled = new Set(list(row?.disabledCategories));
  const enabled = new Set(list(row?.enabledCategories).filter(isOptInCategory));
  return {
    disabled: NOTIFICATION_CATEGORIES.filter((c) => disabled.has(c)),
    enabled: NOTIFICATION_CATEGORIES.filter((c) => enabled.has(c)),
  };
}

/**
 * THE CATEGORIES NOT PUSHED TO AN ACCOUNT, from its stored row: every category it switched off,
 * plus every opt-in category whose push it has not turned on. The ONE push-side reading of the two
 * columns in this service.
 */
export function effectiveDisabledCategories(
  row: { disabledCategories?: unknown; enabledCategories?: unknown } | null
): NotificationCategory[] {
  const { disabled, enabled } = storedSwitches(row);
  const off = new Set(disabled);
  for (const category of OPT_IN_CATEGORIES) if (!enabled.includes(category)) off.add(category);
  return NOTIFICATION_CATEGORIES.filter((c) => off.has(c));
}

/**
 * THE FIRST BUILD WHOSE SETTINGS SCREEN NAMES EACH CATEGORY (`null` = every admitted build), read
 * from the release tags (`frontend/src/lib/notifications/categories.ts` at each tag). A build below a
 * category's floor cannot draw its switch, so its save cannot be a choice about it: the PUT keeps
 * what is stored for every category the caller cannot name (`categoriesNameableBy`). A NEW CATEGORY
 * TAKES THE VERSION OF THE RELEASE THAT ADDS ITS SWITCH - the record type makes a missing one a
 * compile error. Twin rule of social-service's `notification-client-floor.ts` (docs/wiki/
 * legacy-compatibility.md, "The client floor of every notification type").
 */
export const CATEGORY_MIN_CLIENT: Readonly<Record<NotificationCategory, string | null>> = {
  messages: null,
  channels: null,
  posts: null,
  comments: null,
  mentions: null,
  reactions: null,
  events: null,
  forms: null,
  follows: '1.5.1',
  bookings: '1.5.1',
  birthdays: '1.6.9',
  suggestions: '1.6.10',
  // `1.9.0` and not an alpha: `appVersionAtLeast` ignores a pre-release suffix BY DESIGN (a `1.6.10-alpha.1`
  // build names suggestions, because that alpha drew the switch - pinned by the controller spec), so
  // no floor can separate `1.9.0-alpha.3` from `1.9.0`. The closest deterministic answer: the floor is
  // the release's core version. The three earlier 1.9.0 alphas (testers' dev track) draw no switch, and
  // a save from one of them keeps the stored choice only until its next write; from the first alpha
  // that draws it (the one that ships this change) every build names the category.
  moderation: '1.9.0',
  booking_managers: '1.10.2',
  referent_activity: '1.12.0',
  gallery: '1.12.1',
};

/** The categories a caller running `clientVersion` can name (undefined = a build up to 1.6.9). */
export function categoriesNameableBy(clientVersion: string | undefined): NotificationCategory[] {
  return keysKnownBy(CATEGORY_MIN_CLIENT, clientVersion);
}

/** True when `value` is one of the closed set - the only thing a write may name. */
export function isNotificationCategory(value: unknown): value is NotificationCategory {
  return (
    typeof value === 'string' && (NOTIFICATION_CATEGORIES as readonly string[]).includes(value)
  );
}

/** What `contentKey` (social-service `PushContentKey`) files under. */
const CATEGORY_BY_CONTENT_KEY: Readonly<Record<string, NotificationCategory>> = {
  social_mention: 'mentions',
  social_reply: 'comments',
  social_comment: 'comments',
  social_reaction: 'reactions',
  social_association_post: 'posts',
  social_followed_post: 'posts',
  // The republication and co-organisation notices had NO entry, so `categoryOfDataPush` answered null
  // and no switch could ever silence them (2026-10-08 audit): a republished post is a post notice, a
  // repost proposal is a post matter, and a co-organisation proposal is an agenda one.
  social_association_repost: 'posts',
  // WP-F6: a member's repost is a post notice too.
  social_member_repost: 'posts',
  social_repost_proposed: 'posts',
  // D38b: an association asks an author to republish their personal post - a post matter.
  social_repost_personal_requested: 'posts',
  social_coorganise_proposed: 'events',
  // A live started by a member the reader follows, or by an association whose audience includes the
  // reader (WP-L7; widened 2026-11-07, docs/wiki/engagement.md): a publication like that account's
  // posts, so the switch that silences those posts silences its lives too.
  social_live_started: 'posts',
  // Engagement (docs/wiki/engagement.md, L30): an account the reader follows reacted to or commented
  // on a post (WP-9) - news about somebody else's post, so the switch that silences posts silences it.
  social_friend_reaction: 'posts',
  social_friend_comment: 'posts',
  // A post of the reader's space took off (WP-10): a SUGGESTION, its own switch since 2026-11-10
  // (owner). social-service's `CAPPED_PUSH_TYPES` reads the same category before it counts the daily
  // cap; its contract spec pins the three keys.
  social_campus_trend: 'suggestions',
  social_campus_trend_photo: 'suggestions',
  social_campus_trend_video: 'suggestions',
  social_live_mention: 'mentions',
  // A follow request and its acceptance (WP-F4): a category of their own, which the settings screen
  // draws a switch for. Off, the request still waits in the inbox - only the push is not sent.
  social_follow_request: 'follows',
  social_follow_accepted: 'follows',
  // A followed person's birthday: its own switch (owner, 2026-11-08). A build older than the switch
  // draws none for it, which is the cost of the switch the owner asked for: on by default for all.
  social_birthday: 'birthdays',
  // A new person asks to join a conversation the reader is in (chat-delivery's own key, not
  // social-service's): a conversation matter, so the switch for messages silences it.
  chat_join_ask: 'messages',
  form_opening_soon: 'forms',
  form_open: 'forms',
  // A payment landed on a full form, told to its managers: a form matter, filed under the EXISTING
  // id on purpose - a new id would be a category older clients cannot draw a switch for.
  form_paid_over_capacity: 'forms',
  form_paid_over_capacity_waitlisted: 'forms',
  // A waiting answer promoted to a registration (owner, 2026-11-23): its one push, same EXISTING id.
  form_waitlist_promoted: 'forms',
  form_waitlist_promoted_payment_due: 'forms',
  // An association's Lydia payments became active or were paused, told to its payout managers: a
  // money matter, filed under the same EXISTING id as the form payment above (a new id would be a
  // category older clients cannot draw a switch for).
  lydia_payments_active: 'forms',
  lydia_payments_paused: 'forms',
  // A payer refunded by an association (Lydia refunds, lot 4): a money matter, same EXISTING id.
  lydia_refund_issued: 'forms',
  // A delegate (a list) paused or resumed by its receiver: a money matter, same EXISTING id.
  delegation_revoked: 'forms',
  delegation_receiver_not_ready: 'forms',
  delegation_resumed: 'forms',
  event_proposed: 'events',
  event_validated: 'events',
  event_rejected: 'events',
  event_updated: 'events',
  event_deleted: 'events',
  event_pending: 'events',
  event_pending_coorganiser: 'events',
  event_pending_spaces: 'events',
  event_coorganiser_accepted: 'events',
  // The bookings' four (WP-N): a category of their own (Q-R15), drawn by the settings screen.
  social_booking_cancelled: 'bookings',
  social_booking_withdrawn: 'bookings',
  social_booking_added: 'bookings',
  social_booking_reminder: 'bookings',
  social_booking_changed: 'bookings',
  social_booking_removed: 'bookings',
  social_booking_new: 'booking_managers',
  // The neutral push of the referents' space (owner, 2026-12-19): a category no payload names.
  social_quiet_activity: 'referent_activity',
  // MiGallery has new photos of the reader (N1, docs/wiki/migallery-notices.md): an opt-in category.
  social_gallery_new_photos: 'gallery',
  // The openings told to an association's followers (engagement WP-4): a booking space that opens
  // is a bookings matter, an event published on the agenda an events one - the EXISTING ids, which
  // the settings screen already draws (a new id would be a switch older clients cannot draw).
  social_booking_open: 'bookings',
  social_event_open: 'events',
  social_event_reminder: 'events',
};

/**
 * The category a non-MLS push (`/internal/push/notify`, `mls/notify-reaction`) belongs to, or null
 * when it belongs to none and must always go out.
 *
 * NULL IS A DECISION, NOT A GAP: `channel_read` is a silent read-state frame, `call_ring` /
 * `call_ring_end` must ring whatever the reader prefers about chat, and the MLS control frames are
 * the machinery that keeps the account decryptable. None of them is "a notification" in the sense a
 * setting means, and filtering one would break a conversation rather than quiet it.
 *
 * The same decision for `social_live_cut`, `social_live_suspended`, `social_live_withdrawn` and `social_live_reinstated`
 * (WP-L8b), deliberately absent from the map: a moderation sanction on the reader's own account is
 * not a feed the reader chose, and the switch that quiets the posts of the people they follow must
 * not hide that their right to broadcast was suspended.
 */
export function categoryOfDataPush(data: Record<string, string>): NotificationCategory | null {
  if (data.silent === 'true') return null;
  if (data.reaction === 'true') return 'reactions';
  const byKey = data.contentKey ? CATEGORY_BY_CONTENT_KEY[data.contentKey] : undefined;
  if (byKey) return byKey;
  switch (data.type) {
    case 'channel':
      return 'channels';
    case 'form_reminder':
      return 'forms';
    default:
      return null;
  }
}

/**
 * The KIND a `[SOCIAL_PUSH] sent` line names, so a count of one kind of push is one `grep` away.
 *
 * A reaction to a MESSAGE rides on `type: social` without being one (`mls/notify-reaction`), so its
 * `type` cannot name it: it is `message_reaction`, distinct from `social_reaction`, the content key
 * of a reaction to a POST. Without it the share of message reactions a device actually draws could
 * not be measured against the ones sent (2026-11-17). Otherwise the content key, else the type.
 */
export function pushKindOf(data: Record<string, string>): string {
  if (data.reaction === 'true') return 'message_reaction';
  return data.contentKey || data.type || 'none';
}
