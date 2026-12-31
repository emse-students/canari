import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  RETENTION_ADMIN_SETTINGS,
  RETENTION_DEFAULTS,
  parseRetention,
  parseRetentionRead,
  retentionInForce,
} from './retention';

/**
 * THE RETENTION DURATIONS ARE SPELLED IN FIVE PLACES, AND THEY MUST AGREE (owner, 2026-11-14:
 * "the privacy policy renders the values in force from the same source, so they can never
 * disagree"). Core migration 025 creates each column with its default and CHECK, core's
 * `RETENTION_SETTINGS` validates the admin route against the same bounds, social-service's reader
 * names the columns, this client's defaults are what the policy shows when no answer was ever read,
 * and the policy and the admin page render every one. Read as TEXT, since four copies live in other
 * packages.
 */
const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (path: string) => readFileSync(join(repo, path), 'utf8');

const COLUMNS: Record<keyof typeof RETENTION_DEFAULTS, string> = {
  reelDays: 'retention_reel_days',
  liveReplayDays: 'retention_live_replay_days',
  chatReelDays: 'retention_chat_reel_days',
  idleFileDays: 'retention_idle_file_days',
  channelMessageDays: 'retention_channel_message_days',
  channelTombstoneDays: 'retention_channel_tombstone_days',
  notificationDays: 'retention_notification_days',
  openingReminderDays: 'retention_opening_reminder_days',
  handledReportDays: 'retention_handled_report_days',
  liveCutDays: 'retention_live_cut_days',
  bookingDays: 'retention_booking_days',
  queuedMessageDays: 'retention_queued_message_days',
  commitLogDays: 'retention_commit_log_days',
};

/**
 * The settings no service reads: a database trigger of social-service stamps the row's "expiresAt"
 * from the column at the insert (migration 262; docs/wiki/decisions/retention-expiry-by-trigger.md).
 * They are absent from social's reader on purpose, and present in the trigger migration instead.
 */
const TRIGGER_STAMPED = [
  'channelMessageDays',
  'channelTombstoneDays',
  'notificationDays',
  'openingReminderDays',
  'handledReportDays',
  'liveCutDays',
  'bookingDays',
  'queuedMessageDays',
  'commitLogDays',
];

describe('the copies of the retention durations', () => {
  const sql =
    read('apps/core-service/src/migrations/025_platform_config_retention.sql') +
    read('apps/core-service/src/migrations/057_platform_config_retention_trigger_settings.sql') +
    read('apps/core-service/src/migrations/058_platform_config_retention_trigger_settings_2.sql');
  const triggers =
    read('apps/social-service/src/migrations/262_retention_expires_at_triggers.sql') +
    read('apps/social-service/src/migrations/268_retention_expires_at_triggers_2.sql') +
    read('apps/chat-delivery-service/src/migrations/248_retention_expires_at_triggers.sql');
  const core = read('apps/core-service/src/platform/retention.ts');
  const social = read('apps/social-service/src/common/retention-settings.ts');

  it.each(RETENTION_ADMIN_SETTINGS.map((s) => [s.publicKey, s] as const))(
    '%s: the migration default and CHECK, and core list, match this client',
    (publicKey, setting) => {
      const column = COLUMNS[publicKey];
      const def = RETENTION_DEFAULTS[publicKey];
      expect(sql).toMatch(new RegExp(`${column} INTEGER NOT NULL DEFAULT ${def};`));
      expect(sql).toMatch(
        new RegExp(`CHECK \\(${column} BETWEEN ${setting.minDays} AND ${setting.maxDays}\\)`)
      );
      expect(core).toMatch(
        new RegExp(
          `key: '${setting.key}',\\s*column: '${column}',\\s*defaultDays: ${def},\\s*minDays: ${setting.minDays},\\s*maxDays: ${setting.maxDays},`
        )
      );
      if (TRIGGER_STAMPED.includes(publicKey)) {
        expect(triggers).toContain(`SELECT ${column} INTO days FROM platform_config`);
        expect(social).not.toContain(column);
      } else {
        expect(social).toMatch(
          new RegExp(`key: '${publicKey}', column: '${column}', defaultDays: ${def} `)
        );
      }
    }
  );

  it('the privacy policy renders every duration from the server answer, never a typed number', () => {
    const page = read('frontend/src/routes/legal/privacy/+page.svelte');
    for (const key of Object.keys(RETENTION_DEFAULTS)) {
      expect(page).toContain(`durationLabel(retention.days.${key})`);
    }
    expect(page).not.toMatch(/CanaReels du fil : un an/);
    expect(page).not.toMatch(/CanaReels de conversation : 30 jours/);
  });

  it('the salon message window can only be raised: its minimum is the client seed floor', () => {
    const floor = read('frontend/src/lib/utils/graine/retention.ts');
    const min = RETENTION_ADMIN_SETTINGS.find((x) => x.publicKey === 'channelMessageDays')!.minDays;
    expect(floor).toContain(`GRAINE_RETENTION_FLOOR_DAYS = ${min};`);
  });

  it('the live cut and handled report windows can only be raised: 90 days is the journal and strike window', () => {
    const live = read('apps/social-service/src/lives/live.constants.ts');
    for (const key of ['liveCutDays', 'handledReportDays']) {
      const min = RETENTION_ADMIN_SETTINGS.find((x) => x.publicKey === key)!.minDays;
      expect(min).toBe(90);
    }
    expect(live).toContain('LIVE_STRIKE_WINDOW_MS = LIVE_CUT_RETENTION_MS');
  });

  it('the queued frame window can only be raised: its minimum is the device liveness window', () => {
    const min = RETENTION_ADMIN_SETTINGS.find((x) => x.publicKey === 'queuedMessageDays')!.minDays;
    const constants = read('apps/chat-delivery-service/src/retention.constants.ts');
    expect(constants).toContain(`RETENTION_WINDOW_MS = ${min} * 24 * 60 * 60 * 1000;`);
  });

  it('the sweeps delete by expiresAt only, and read no duration', () => {
    const delivery = read('apps/chat-delivery-service/src/app.controller.ts');
    const messaging = read('apps/chat-delivery-service/src/services/messaging.service.ts');
    expect(delivery).toContain('DELETE FROM queued_message WHERE "expiresAt" < now()');
    expect(messaging).toContain('DELETE FROM mls_commit_log WHERE "expiresAt" < now()');
    const live = read('apps/social-service/src/lives/lives.service.ts');
    const bookings = read('apps/social-service/src/bookings/booking-retention.scheduler.ts');
    const openings = read('apps/social-service/src/openings/opening-reminders.ts');
    expect(live).toContain('DELETE FROM live_cuts WHERE "expiresAt" <= now()');
    expect(bookings).toContain('WHERE "expiresAt" <= $1::timestamptz');
    expect(openings).toContain('WHERE "expiresAt" < now()');
    const channels = read('apps/social-service/src/channels/channel-retention.scheduler.ts');
    const forms = read('apps/social-service/src/forms/forms-reminder.scheduler.ts');
    expect(channels).toContain('WHERE "expiresAt" < NOW()');
    expect(channels).toContain('WHERE "expiresAt" < $1::timestamptz');
    expect(forms).toContain('DELETE FROM post_notifications WHERE "expiresAt" < NOW()');
  });

  it('the data section offers every setting and labels each', () => {
    const page = read('frontend/src/lib/components/admin/platform/DataSection.svelte');
    expect(page).toContain('RETENTION_ADMIN_SETTINGS as setting');
    for (const { key } of RETENTION_ADMIN_SETTINGS) {
      expect(page).toMatch(new RegExp(`\\b${key}: m\\.admin_platform_retention_`));
    }
  });
});

const DAYS = { ...RETENTION_DEFAULTS };

describe('parseRetention', () => {
  it('reads the durations a server publishes', () => {
    expect(parseRetention({ ...DAYS, reelDays: 180 })).toEqual({ ...DAYS, reelDays: 180 });
  });

  it.each([
    undefined,
    null,
    {},
    { reelDays: 180, liveReplayDays: 3, chatReelDays: 30 },
    { ...DAYS, notificationDays: undefined },
    { ...DAYS, reelDays: 0 },
    { ...DAYS, reelDays: '365' },
  ])('is null for %j - never a partial answer mixed with defaults', (raw) => {
    expect(parseRetention(raw)).toBeNull();
  });
});

describe('retentionInForce - where the shown durations came from', () => {
  const days = { ...DAYS, reelDays: 180 };

  it('a live answer of this process is current', () => {
    expect(retentionInForce({ days, readAt: 1_000, live: true })).toEqual({
      days,
      source: 'server',
      readAt: 1_000,
    });
  });

  it('an earlier answer of this session is CACHED, with the date the page shows', () => {
    expect(retentionInForce({ days, readAt: 1_000, live: false })).toEqual({
      days,
      source: 'cached',
      readAt: 1_000,
    });
  });

  it('no answer at all shows the defaults, and says so', () => {
    expect(retentionInForce(null)).toEqual({
      days: RETENTION_DEFAULTS,
      source: 'defaults',
      readAt: null,
    });
  });
});

describe('parseRetentionRead - the cached read', () => {
  const days = { ...DAYS, reelDays: 180 };

  it('reads the durations and their date', () => {
    expect(parseRetentionRead({ days, readAt: 1_794_000_000_000 })).toEqual({
      days,
      readAt: 1_794_000_000_000,
    });
  });

  it.each([null, { days }, { days, readAt: 'x' }, { days: {}, readAt: 1 }, { days, readAt: 0 }])(
    'is null for %j - an undated value is never shown as one',
    (raw) => {
      expect(parseRetentionRead(raw)).toBeNull();
    }
  );
});
