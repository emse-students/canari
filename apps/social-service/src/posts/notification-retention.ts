/**
 * How long a `post_notifications` row lives before the daily purge deletes it
 * (`FormsReminderScheduler.purgeOldPostNotifications`). ONE number: the repost audience
 * (`NOTIFY_ON_ASSOCIATION_REPOST_SQL`) reads "was this reader told" from those rows, so it must know
 * how far back the rows can answer.
 */
export const NOTIFICATION_RETENTION_DAYS = 90;
