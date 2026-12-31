/**
 * THE RETENTION DURATIONS A GLOBAL ADMIN SETS (owner, 2026-11-14; docs/wiki/retention-settings.md).
 *
 * One entry per duration: the `platform_config` column that holds it (migration 025), the value the
 * column is created with - the one the code applied before the setting existed - and the bounds the
 * column's CHECK and the admin DTO both refuse beyond. The list is the ONE copy core holds; the
 * readers in social-service and media-service and the frontend's privacy policy are held to it by
 * `retentionSettingsAgree.test.ts`.
 *
 * READ AT CREATION, NEVER AT THE SWEEP: each service stamps the expiry of a new item from the value in
 * force, so a lowered duration applies to new content only - nothing already stored moves.
 */
export const RETENTION_SETTINGS = [
  {
    key: 'retentionReelDays',
    column: 'retention_reel_days',
    defaultDays: 365,
    minDays: 1,
    maxDays: 3650,
  },
  {
    key: 'retentionLiveReplayDays',
    column: 'retention_live_replay_days',
    defaultDays: 3,
    minDays: 1,
    maxDays: 365,
  },
  {
    key: 'retentionChatReelDays',
    column: 'retention_chat_reel_days',
    defaultDays: 30,
    minDays: 1,
    maxDays: 365,
  },
  {
    key: 'retentionIdleFileDays',
    column: 'retention_idle_file_days',
    defaultDays: 90,
    minDays: 1,
    maxDays: 3650,
  },
  // The three below are STAMPED BY A DATABASE TRIGGER of social-service (migration 262), not read by
  // any service: see docs/wiki/decisions/retention-expiry-by-trigger.md.
  {
    key: 'retentionChannelMessageDays',
    column: 'retention_channel_message_days',
    defaultDays: 365,
    minDays: 365,
    maxDays: 3650,
  },
  {
    key: 'retentionChannelTombstoneDays',
    column: 'retention_channel_tombstone_days',
    defaultDays: 30,
    minDays: 1,
    maxDays: 365,
  },
  {
    key: 'retentionNotificationDays',
    column: 'retention_notification_days',
    defaultDays: 90,
    minDays: 1,
    maxDays: 3650,
  },
  // The four below are STAMPED BY A DATABASE TRIGGER too (social-service migration 268).
  {
    key: 'retentionOpeningReminderDays',
    column: 'retention_opening_reminder_days',
    defaultDays: 30,
    minDays: 1,
    maxDays: 365,
  },
  {
    key: 'retentionHandledReportDays',
    column: 'retention_handled_report_days',
    defaultDays: 90,
    minDays: 90,
    maxDays: 3650,
  },
  {
    key: 'retentionLiveCutDays',
    column: 'retention_live_cut_days',
    defaultDays: 90,
    minDays: 90,
    maxDays: 3650,
  },
  {
    key: 'retentionBookingDays',
    column: 'retention_booking_days',
    defaultDays: 365,
    minDays: 30,
    maxDays: 3650,
  },
  // Chat-delivery's two (migration 248 of that service).
  {
    key: 'retentionQueuedMessageDays',
    column: 'retention_queued_message_days',
    defaultDays: 90,
    minDays: 90,
    maxDays: 3650,
  },
  {
    key: 'retentionCommitLogDays',
    column: 'retention_commit_log_days',
    defaultDays: 365,
    minDays: 90,
    maxDays: 3650,
  },
] as const;

/** The name of one retention setting, as the admin API and `PlatformConfigPublic` spell it. */
export type RetentionKey = (typeof RETENTION_SETTINGS)[number]['key'];

/** Every retention duration, in days, as the platform holds it now. */
export type RetentionDays = Record<RetentionKey, number>;

/**
 * The durations as `GET /api/version` publishes them (`retention`), named for the reader: the privacy
 * policy renders them, and media-service's relay and social-service read the same columns.
 */
export type PublicRetention = {
  reelDays: number;
  liveReplayDays: number;
  chatReelDays: number;
  idleFileDays: number;
  channelMessageDays: number;
  channelTombstoneDays: number;
  notificationDays: number;
  openingReminderDays: number;
  handledReportDays: number;
  liveCutDays: number;
  bookingDays: number;
  queuedMessageDays: number;
  commitLogDays: number;
};

/** The public shape of {@link RetentionDays}. */
export function publicRetention(days: RetentionDays): PublicRetention {
  return {
    reelDays: days.retentionReelDays,
    liveReplayDays: days.retentionLiveReplayDays,
    chatReelDays: days.retentionChatReelDays,
    idleFileDays: days.retentionIdleFileDays,
    channelMessageDays: days.retentionChannelMessageDays,
    channelTombstoneDays: days.retentionChannelTombstoneDays,
    notificationDays: days.retentionNotificationDays,
    openingReminderDays: days.retentionOpeningReminderDays,
    handledReportDays: days.retentionHandledReportDays,
    liveCutDays: days.retentionLiveCutDays,
    bookingDays: days.retentionBookingDays,
    queuedMessageDays: days.retentionQueuedMessageDays,
    commitLogDays: days.retentionCommitLogDays,
  };
}
