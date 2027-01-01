import type { EntityManager } from 'typeorm';
import {
  PUSH_KEY_MIN_CLIENT,
  type NotificationType,
  type PushOnlyNotificationType,
} from '../push/notification-client-floor';
import type { PushContentKey } from '../push/push-content';
import { pushCategoryOffSql } from '../push/notification-category';

/**
 * THE GLOBAL DAILY PUSH CAP (engagement WP-8; owner, 2026-11-10: "on y est allés un peu fort";
 * docs/wiki/engagement.md, "The noise budget - a daily cap from a counter row").
 *
 * Beyond {@link ENGAGEMENT_DAILY_PUSH_CAP} non-essential pushes per person per Paris day, the rest
 * stay in the in-app bell with no push. WHAT IS COUNTED IS ONE TABLE, {@link PUSH_BUDGET}: every
 * notification type, classified - the discoveries count (trends, member reposts, followed
 * accounts' posts, openings), comments and reactions on your own post are collapsed per post
 * instead (2026-11-14), and everything a person needs or asked for does not count (messages and calls never pass here, bookings, follow requests, mentions and
 * replies, moderation and organiser workflow, birthdays, association posts).
 *
 * DURABLE STATE, NOT A TIMER: one counter row per (person, Paris date read from the DATABASE - L6),
 * incremented by the one statement below; a new day is a new row and nothing resets anything. The
 * daily notifications GC deletes rows older than {@link ENGAGEMENT_PUSH_DAYS_KEPT} days.
 */

/**
 * How many counted pushes one person receives per Paris day: 3 (owner, 2026-11-10), down from the
 * 5 that capped campus trends alone, now that the cap spans every engagement-only kind.
 */
export const ENGAGEMENT_DAILY_PUSH_CAP = 3;

/** How many days of counter rows the daily GC keeps. */
export const ENGAGEMENT_PUSH_DAYS_KEPT = 7;

/**
 * Friends' activity (WP-9): an account the reader follows reacted to a post they see. No longer
 * written (owner, 2026-11-10: the trend names the friends instead); the type stays for the rows
 * already in bells and for the clients that draw them.
 */
export const FRIEND_REACTION_NOTIFICATION = 'friend_reaction';
/** Friends' activity (WP-9): an account the reader follows commented. No longer written, as above. */
export const FRIEND_COMMENT_NOTIFICATION = 'friend_comment';
/** A campus trend (WP-10): a post of the reader's space took off. */
export const CAMPUS_TREND_NOTIFICATION = 'campus_trend';

/**
 * Where a type stands against the daily cap. A COUNTED type names the content keys its push is
 * sent under and the notification category chat-delivery files them under - the cap reads that
 * category before counting (a reader who switched it off is never pushed, so never spends a unit),
 * and a contract test pins it against chat-delivery's `push-category.ts` through EACH key.
 */
export type PushBudget =
  | { counted: false; onePerPost?: false }
  /**
   * Direct engagement on the reader's OWN post (owner, 2026-11-14): never counted, never dropped by
   * a budget, and ONE live notification per post, alerting only when the post had no unread row
   * (`post-activity-notice.ts`).
   */
  | { counted: false; onePerPost: true }
  | { counted: true; contentKeys: readonly PushContentKey[]; category: string };

const FREE: PushBudget = { counted: false };
const ONE_PER_POST: PushBudget = { counted: false, onePerPost: true };
const counted = (category: string, ...contentKeys: PushContentKey[]): PushBudget => ({
  counted: true,
  contentKeys,
  category,
});

/**
 * EVERY NOTIFICATION TYPE, CLASSIFIED (owner, 2026-11-10) - a `Record` over the whole union, so a
 * new type does not compile until it is placed here, and a test asserts the same at run time.
 *
 * COUNTED - the DISCOVERIES (the lead's list, shown to the owner on 2026-11-10, narrowed by the
 * owner on 2026-11-14): campus trends, member reposts, followed accounts' posts, booking and event
 * openings, and friends' activity (no longer written).
 *
 * ONE PER POST - comments and reactions on the reader's own post (owner, 2026-11-14: "Tout ce qui me
 * concerne directement doit m'être notifié"): never counted; one notification per post, updated in
 * place, alerting only when the post had no unread bell row (`post-activity-notice.ts`).
 *
 * NOT COUNTED, the owner's list: bookings (reminders and changes), follow requests and acceptances,
 * direct mentions and replies, moderation and the organiser workflow, BIRTHDAYS, ASSOCIATION POSTS
 * (and their reposts) - and messages and calls, which chat-delivery sends and never pass here.
 * The lead's placements, written in engagement.md: a live STARTING is not counted (it is worth only
 * in its moment, and an account's bell already reduces it), nor a FORM opening (the reader asked
 * for that reminder by pressing "Me rappeler"); a repost or co-organisation PROPOSED is workflow.
 */
export const PUSH_BUDGET: Readonly<
  Record<NotificationType | PushOnlyNotificationType, PushBudget>
> = {
  // Counted: engagement-only.
  campus_trend: counted(
    'suggestions',
    'social_campus_trend',
    'social_campus_trend_photo',
    'social_campus_trend_video'
  ),
  member_repost: counted('posts', 'social_member_repost'),
  followed_post: counted('posts', 'social_followed_post'),
  booking_open: counted('bookings', 'social_booking_open'),
  event_open: counted('events', 'social_event_open'),
  friend_reaction: counted('posts', 'social_friend_reaction'),
  friend_comment: counted('posts', 'social_friend_comment'),
  // One per post: comments and reactions on the reader's own post (owner, 2026-11-14).
  comment: ONE_PER_POST,
  reaction: ONE_PER_POST,
  // Not counted: addressed to the reader, asked for by them, or the owner's exceptions.
  reply: FREE,
  mention: FREE,
  live_mention: FREE,
  association_post: FREE,
  association_repost: FREE,
  birthday: FREE,
  live_started: FREE,
  form_reminder: FREE,
  follow_request: FREE,
  follow_accepted: FREE,
  booking_cancelled: FREE,
  booking_withdrawn: FREE,
  booking_added: FREE,
  booking_reminder: FREE,
  event_reminder: FREE,
  booking_changed: FREE,
  booking_removed: FREE,
  booking_new: FREE,
  // Not counted: moderation, the organiser and manager workflow, payments.
  repost_proposed: FREE,
  coorganise_proposed: FREE,
  event_proposed: FREE,
  event_validated: FREE,
  event_rejected: FREE,
  event_updated: FREE,
  event_deleted: FREE,
  event_pending: FREE,
  event_pending_coorganiser: FREE,
  event_pending_spaces: FREE,
  event_coorganiser_accepted: FREE,
  profile_correction_applied: FREE,
  profile_correction_refused: FREE,
  alumni_merge_done: FREE,
  association_request_pending: FREE,
  association_request_decided: FREE,
  repost_personal_requested: FREE,
  repost_personal_accepted: FREE,
  repost_personal_refused: FREE,
  live_cut: FREE,
  live_suspended: FREE,
  live_withdrawn: FREE,
  live_reinstated: FREE,
  // A moderation notice (decision 14): a bell row, never pushed.
  moderation_notice: FREE,
  form_paid_over_capacity: FREE,
  form_cash_expiring: FREE,
  form_balance_due: FREE,
  form_waitlist_promoted: FREE,
  form_waitlist_promoted_payment_due: FREE,
  lydia_payments_active: FREE,
  lydia_payments_paused: FREE,
  lydia_refund_issued: FREE,
  lydia_cashier_added: FREE,
  lydia_responsable_handed_over: FREE,
  delegation_revoked: FREE,
  delegation_receiver_not_ready: FREE,
  delegation_resumed: FREE,
  // An item waiting in a global admin's queue (owner, 2026-11-18): workflow, never counted.
  admin_profile_correction: FREE,
  admin_report: FREE,
  admin_alumni_duplicate: FREE,
  // A reported nickname waiting for its community's moderators (owner, 2026-12-01): workflow too.
  community_nickname_report: FREE,
  // A Lydia credential Lydia refuses, told to the global admins (owner, 2026-12-23): a bell row only.
  admin_lydia_credential_refused: FREE,
  // The question put to a form left open (owner, 2026-11-21): a bell row, never pushed.
  form_stale_open: FREE,
  // The payment queues (owner, 2026-12-01): a refund owed, a request and a queue to handle.
  form_paid_over_capacity_refund: FREE,
  delegation_requested: FREE,
  form_cash_pending: FREE,
};

/**
 * The counted types, read off {@link PUSH_BUDGET} - the cap's allowlist: their content keys, their
 * category, and the FLOOR of their keys (`PUSH_KEY_MIN_CLIENT`; every key of one type shares it, a
 * spec asserts so), which chat-delivery applies AFTER the claim - so the claim applies it first,
 * and a reader with no device able to show the push never spends a unit on it.
 */
export const CAPPED_PUSH_TYPES: ReadonlyMap<
  string,
  { contentKeys: readonly PushContentKey[]; category: string; floor: string | null }
> = new Map(
  Object.entries(PUSH_BUDGET).flatMap(([type, budget]) =>
    budget.counted
      ? [
          [
            type,
            {
              contentKeys: budget.contentKeys,
              category: budget.category,
              floor: PUSH_KEY_MIN_CLIENT[budget.contentKeys[0]] ?? null,
            },
          ] as const,
        ]
      : []
  )
);

/**
 * A device's build as `major.minor.patch`, NULL when it was never reported or does not parse - read
 * exactly as chat-delivery's `appVersionAtLeast` reads it (a suffix after `-` or `+` ignored), so the
 * claim and the send agree on which device is too old. POSIX classes, no backslash: this text sits
 * in a template literal, where a backslash would be eaten.
 */
const DEVICE_CORE_SQL = `substring(kp."deviceAppVersion" from '^[[:space:]]*([0-9]+[.][0-9]+[.][0-9]+)[[:space:]]*([-+].*)?$')`;

/**
 * The one statement of a capped fan-out: for every DISTINCT recipient (a fan-out that names a
 * reader twice would make `ON CONFLICT DO UPDATE` touch one row twice, which PostgreSQL refuses), in
 * ONE lock order (two concurrent fan-outs over overlapping readers can then never deadlock, and the
 * row lock orders them on each shared reader, so the cap is exact), skipping a reader who switched
 * the type's category off (`pushCategoryOffSql`: chat-delivery's `notification_preference` in the same
 * database, an opt-in category such as Suggestions not pushed until its push is turned on - they are
 * never pushed, so they must not spend the budget), and skipping a reader with no device able to
 * show the push - when the type has a floor (`$4`), chat-delivery drops the tokens of devices KNOWN
 * to run an older build (`key_package."deviceAppVersion"`), keeping a device of unknown build, so
 * this asks the same of the same tables before a unit is spent - one unit of today's budget is taken
 * while it lasts.
 *
 * IT ANSWERS EVERY RECIPIENT WITH ITS CAUSE (2026-11-14: one line lumped the three together, so a
 * withheld comment on dev could not say which it was): `off` the category, `noDevice` the floor,
 * `claimed` a unit taken, and otherwise the cap - with `pushedToday`, the counter as this statement
 * read it (a concurrent claim may have moved it since; never lower than what this one saw).
 *
 * `$1` the recipients, `$2` the cap, `$3` the category, `$4` the floor (NULL for none).
 */
export const CLAIM_ENGAGEMENT_PUSHES_SQL = `WITH ids AS (
  SELECT DISTINCT r FROM unnest($1::varchar[]) r
), judged AS (
  SELECT ids.r,
         ${pushCategoryOffSql('ids.r', '$3::text')} AS off,
         ($4::text IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM push_token pt
             LEFT JOIN key_package kp ON kp."userId" = pt."userId" AND kp."deviceId" = pt."deviceId"
            WHERE pt."userId" = ids.r
              AND (${DEVICE_CORE_SQL} IS NULL
                   OR string_to_array(${DEVICE_CORE_SQL}, '.')::int[] >= string_to_array($4::text, '.')::int[]))) AS "noDevice"
    FROM ids
), claimed AS (
  INSERT INTO engagement_push_days ("userId", day, pushed)
  SELECT r, (now() AT TIME ZONE 'Europe/Paris')::date, 1
    FROM judged
   WHERE NOT off AND NOT "noDevice"
   ORDER BY r
  ON CONFLICT ("userId", day) DO UPDATE SET pushed = engagement_push_days.pushed + 1
    WHERE engagement_push_days.pushed < $2::int
  RETURNING "userId"
)
SELECT j.r AS "userId", j.off, j."noDevice", (c."userId" IS NOT NULL) AS claimed,
       (SELECT e.pushed FROM engagement_push_days e
         WHERE e."userId" = j.r AND e.day = (now() AT TIME ZONE 'Europe/Paris')::date) AS "pushedToday"
  FROM judged j LEFT JOIN claimed c ON c."userId" = j.r`;

/** Days a `campus_trend_weeks` row is kept after its week ends (register C7, the privacy policy). */
export const CAMPUS_TREND_WEEKS_KEPT = 14;

/**
 * The daily GC's statement, counted: the daily push counters older than
 * {@link ENGAGEMENT_PUSH_DAYS_KEPT} days, and the weekly campus-trend counters (migration 163)
 * {@link CAMPUS_TREND_WEEKS_KEPT} days after their week ENDED (`week` is its Monday, so the week ends
 * on `week + 7`, and the row goes on day `week + 7 + 14`) - the trend's week claim reads only the
 * current week.
 */
export const PRUNE_ENGAGEMENT_PUSH_DAYS_SQL = `WITH gone AS (
  DELETE FROM engagement_push_days
   WHERE day < (now() AT TIME ZONE 'Europe/Paris')::date - ${ENGAGEMENT_PUSH_DAYS_KEPT}
  RETURNING 1),
gone_weeks AS (
  DELETE FROM campus_trend_weeks
   WHERE week + 7 <= (now() AT TIME ZONE 'Europe/Paris')::date - ${CAMPUS_TREND_WEEKS_KEPT}
  RETURNING 1)
SELECT ((SELECT count(*) FROM gone) + (SELECT count(*) FROM gone_weeks))::int AS n`;

/** Deletes the counter rows the cap and the trend's week claim no longer read; answers how many. */
export async function pruneEngagementPushDays(
  manager: Pick<EntityManager, 'query'>
): Promise<number> {
  const rows: { n: number }[] = await manager.query(PRUNE_ENGAGEMENT_PUSH_DAYS_SQL);
  return rows[0]?.n ?? 0;
}

/** What one claim decided, per recipient, by cause - each cause logged on its own line. */
export interface EngagementClaim {
  /** The readers who got a unit: these may be pushed. */
  allowed: Set<string>;
  /** Readers who switched the type's category off: never pushed, never counted. */
  categoryOff: string[];
  /** Readers with no device able to show the type's push (its floor): never counted. */
  noDevice: string[];
  /** Readers past the cap, with today's counter as the claim read it (null: a concurrent first row). */
  capped: { userId: string; pushedToday: number | null }[];
}

/**
 * Takes one unit of today's budget for each of `recipients` who still has one, has not switched
 * `category` off and has a device able to show a push of `floor`; answers who may be pushed, and why
 * each other one may not. One statement, whatever the fan-out's size.
 */
export async function claimEngagementPushes(
  manager: Pick<EntityManager, 'query'>,
  recipients: readonly string[],
  category: string,
  floor: string | null = null
): Promise<EngagementClaim> {
  const claim: EngagementClaim = { allowed: new Set(), categoryOff: [], noDevice: [], capped: [] };
  if (recipients.length === 0) return claim;
  const rows: {
    userId: string;
    off: boolean;
    noDevice: boolean;
    claimed: boolean;
    pushedToday: number | null;
  }[] = await manager.query(CLAIM_ENGAGEMENT_PUSHES_SQL, [
    recipients,
    ENGAGEMENT_DAILY_PUSH_CAP,
    category,
    floor,
  ]);
  for (const row of rows) {
    if (row.off) claim.categoryOff.push(row.userId);
    else if (row.noDevice) claim.noDevice.push(row.userId);
    else if (row.claimed) claim.allowed.add(row.userId);
    else claim.capped.push({ userId: row.userId, pushedToday: row.pushedToday });
  }
  return claim;
}

/** The types collapsed per post (`PUSH_BUDGET`'s ONE PER POST): comments and reactions on your post. */
export const ONE_PER_POST_TYPES: readonly NotificationType[] = Object.entries(PUSH_BUDGET)
  .filter(([, budget]) => 'onePerPost' in budget && budget.onePerPost === true)
  .map(([type]) => type as NotificationType);
