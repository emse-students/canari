/**
 * THE RETENTION DURATIONS AS THE CLIENT READS THEM (owner, 2026-11-14: "the privacy policy renders the
 * values in force from the same source, so they can never disagree"; docs/wiki/retention-settings.md).
 *
 * The values are the server's: `GET /api/version` publishes `retention` from `platform_config`
 * (core migrations 025 and 057), the same columns social-service and media-service read when they stamp the
 * expiry of a new item. The privacy policy and the live texts render them.
 *
 * {@link RETENTION_DEFAULTS} is the value each column is CREATED with - the one the code applied before
 * the setting existed - and is what a page shows only when no server answer was ever read on this
 * device (first launch offline, or a server older than the field), saying so
 * ({@link retentionInForce}). `retentionSettingsAgree.test.ts` holds it to the migration.
 */
/** The durations, in days, as `/api/version`'s `retention` carries them. */
export interface RetentionDays {
  /** A feed CanaReel, from its publication. */
  reelDays: number;
  /** A live replay, from the live's end. */
  liveReplayDays: number;
  /** A CanaReel sent in a conversation, from its upload. */
  chatReelDays: number;
  /** A file sent in a conversation, from its last download. */
  idleFileDays: number;
  /** A salon message, from its creation (never below a year: the seed floor). Stamped by a database trigger. */
  channelMessageDays: number;
  /** The client-id trace of a deleted salon message, from its deletion. */
  channelTombstoneDays: number;
  /** An in-app notification, from its creation. */
  notificationDays: number;
  /** An opening reminder, from its opening instant. */
  openingReminderDays: number;
  /** A handled content report, from its handling (never below 90). */
  handledReportDays: number;
  /** A live staff cut, from the cut (never below 90). */
  liveCutDays: number;
  /** A booking or a booking block, from the end of its slot. */
  bookingDays: number;
  /** An undelivered conversation message, from its sending (never below 90: the device liveness window). */
  queuedMessageDays: number;
  /** An MLS commit kept for catch-up replay, from its recording (never below 90). */
  commitLogDays: number;
}

/** The value each column is created with (core migrations 025 and 057). */
export const RETENTION_DEFAULTS: Readonly<RetentionDays> = {
  reelDays: 365,
  liveReplayDays: 3,
  chatReelDays: 30,
  idleFileDays: 90,
  channelMessageDays: 365,
  channelTombstoneDays: 30,
  notificationDays: 90,
  openingReminderDays: 30,
  handledReportDays: 90,
  liveCutDays: 90,
  bookingDays: 365,
  queuedMessageDays: 90,
  commitLogDays: 365,
};

const KEYS = Object.keys(RETENTION_DEFAULTS) as (keyof RetentionDays)[];

/**
 * Each duration as the admin route names it (`retention*Days`), the column's bounds (its CHECK in core
 * migration 025, also core's DTO) - what `/admin/platform` offers. Held to the migration by
 * `retentionSettingsAgree.test.ts`.
 */
export const RETENTION_ADMIN_SETTINGS = [
  { key: 'retentionReelDays', publicKey: 'reelDays', minDays: 1, maxDays: 3650 },
  { key: 'retentionLiveReplayDays', publicKey: 'liveReplayDays', minDays: 1, maxDays: 365 },
  { key: 'retentionChatReelDays', publicKey: 'chatReelDays', minDays: 1, maxDays: 365 },
  { key: 'retentionIdleFileDays', publicKey: 'idleFileDays', minDays: 1, maxDays: 3650 },
  {
    key: 'retentionChannelMessageDays',
    publicKey: 'channelMessageDays',
    minDays: 365,
    maxDays: 3650,
  },
  {
    key: 'retentionChannelTombstoneDays',
    publicKey: 'channelTombstoneDays',
    minDays: 1,
    maxDays: 365,
  },
  { key: 'retentionNotificationDays', publicKey: 'notificationDays', minDays: 1, maxDays: 3650 },
  {
    key: 'retentionOpeningReminderDays',
    publicKey: 'openingReminderDays',
    minDays: 1,
    maxDays: 365,
  },
  { key: 'retentionHandledReportDays', publicKey: 'handledReportDays', minDays: 90, maxDays: 3650 },
  { key: 'retentionLiveCutDays', publicKey: 'liveCutDays', minDays: 90, maxDays: 3650 },
  { key: 'retentionBookingDays', publicKey: 'bookingDays', minDays: 30, maxDays: 3650 },
  {
    key: 'retentionQueuedMessageDays',
    publicKey: 'queuedMessageDays',
    minDays: 90,
    maxDays: 3650,
  },
  { key: 'retentionCommitLogDays', publicKey: 'commitLogDays', minDays: 90, maxDays: 3650 },
] as const satisfies readonly {
  key: string;
  publicKey: keyof RetentionDays;
  minDays: number;
  maxDays: number;
}[];

/** The name of one retention setting, as the admin route spells it. */
export type RetentionAdminKey = (typeof RETENTION_ADMIN_SETTINGS)[number]['key'];

/**
 * The `retention` object of a `/api/version` body, or `null` when it is absent (a server older than
 * the setting) or any of the four is not a positive whole number - never a partial object, so a page
 * never mixes a served value with a default.
 */
export function parseRetention(raw: unknown): RetentionDays | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const days = {} as RetentionDays;
  for (const key of KEYS) {
    const value = obj[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return null;
    days[key] = value;
  }
  return days;
}

/**
 * The durations a server answered, WHEN, and whether this process read them itself (`live`) or
 * found them in this session's cache - an answer read earlier, which the page must not present as
 * current.
 */
export interface ServedRetention {
  days: RetentionDays;
  /** When the answer was read, in ms since the epoch. */
  readAt: number;
  live: boolean;
}

/** The cached read as stored (`{ days, readAt }`), or null when it is not a whole one. */
export function parseRetentionRead(raw: unknown): { days: RetentionDays; readAt: number } | null {
  if (!raw || typeof raw !== 'object') return null;
  const { days, readAt } = raw as { days?: unknown; readAt?: unknown };
  const parsed = parseRetention(days);
  if (!parsed || typeof readAt !== 'number' || !Number.isFinite(readAt) || readAt <= 0) return null;
  return { days: parsed, readAt };
}

/** Where the durations a page shows came from. */
export type RetentionSource = 'server' | 'cached' | 'defaults';

/**
 * The durations to show: the server's when this process read them (`server`), an answer read
 * earlier in this session (`cached`, with its `readAt`, which the page shows as "valeurs du ..."),
 * else {@link RETENTION_DEFAULTS} (`defaults`, which the page says too). Pure - it runs inside a
 * `$derived` - so the caller logs the fallback once.
 */
export function retentionInForce(served: ServedRetention | null): {
  days: RetentionDays;
  source: RetentionSource;
  readAt: number | null;
} {
  if (served) {
    return { days: served.days, source: served.live ? 'server' : 'cached', readAt: served.readAt };
  }
  return { days: { ...RETENTION_DEFAULTS }, source: 'defaults', readAt: null };
}
