/**
 * Plain words for the settings journal: a setting reads as the label its own picker or field wears
 * (never the raw field name), and a mode value as the option label of that picker.
 * A field or value this table does not know (a setting newer than this client) reads as the server
 * spelled it, and says so in the log: the journal must show a change, never hide one.
 */
import { m } from '$lib/paraglide/messages';
import type { PickerOption } from '$lib/components/ui/picker';
import type { PlatformFieldKey } from '$lib/admin/platformConfig';
import {
  callAnswerUnlockModeOptions,
  callRelayOptions,
  callsModeOptions,
  checkpointSkipModeOptions,
  groupCallsModeOptions,
  livesModeOptions,
  mailModeOptions,
  paymentProviderOptions,
  pushModeOptions,
} from '$lib/admin/platformOptions';
import { Log } from '$lib/utils/Log';

/** One label per setting, typed over the config keys so a new setting cannot reach the journal bare. */
const FIELD_LABELS: Record<PlatformFieldKey, () => string> = {
  maintenanceEnabled: m.admin_platform_maintenance_toggle_label,
  maintenanceMessage: m.admin_platform_message_label,
  minClientVersion: m.admin_platform_min_version_label,
  paymentProvider: m.admin_platform_payment_provider_label,
  callsMode: m.admin_platform_calls_mode_label,
  livesMode: m.admin_platform_lives_mode_label,
  mailMode: m.admin_platform_mail_mode_label,
  callRelay: m.admin_platform_call_relay_label,
  mediaMaxMb: m.admin_platform_media_max_label,
  retentionReelDays: m.admin_platform_retention_reel_label,
  retentionLiveReplayDays: m.admin_platform_retention_live_replay_label,
  retentionChatReelDays: m.admin_platform_retention_chat_reel_label,
  retentionIdleFileDays: m.admin_platform_retention_idle_media_label,
  retentionChannelMessageDays: m.admin_platform_retention_channel_message_label,
  retentionChannelTombstoneDays: m.admin_platform_retention_channel_tombstone_label,
  retentionNotificationDays: m.admin_platform_retention_notification_label,
  retentionOpeningReminderDays: m.admin_platform_retention_opening_reminder_label,
  retentionHandledReportDays: m.admin_platform_retention_handled_report_label,
  retentionLiveCutDays: m.admin_platform_retention_live_cut_label,
  retentionBookingDays: m.admin_platform_retention_booking_label,
  retentionQueuedMessageDays: m.admin_platform_retention_queued_message_label,
  retentionCommitLogDays: m.admin_platform_retention_commit_log_label,
};

/** The pickers whose option labels name a mode value. */
const VALUE_OPTIONS: Partial<Record<PlatformFieldKey, () => PickerOption[]>> = {
  callsMode: callsModeOptions,
  livesMode: livesModeOptions,
  mailMode: mailModeOptions,
  callRelay: callRelayOptions,
  paymentProvider: paymentProviderOptions,
};

/**
 * Settings removed from the platform whose past changes still sit in the journal: their rows keep a
 * plain-words name, marked retired, rather than falling to the raw field name of an unknown setting.
 */
const RETIRED_FIELD_LABELS: Record<string, () => string> = {
  liveReplaysMode: m.admin_platform_retired_live_replays_mode_label,
  // The notification-detail switch, retired 2026-12-24: every push is a wake.
  pushMode: m.admin_platform_retired_push_mode_label,
  // The two rollout switches retired 2026-12-26: a rollout switch is removed once final for a stable.
  checkpointSkipMode: m.admin_platform_retired_checkpoint_skip_mode_label,
  callAnswerUnlockMode: m.admin_platform_retired_call_answer_unlock_mode_label,
  // The group calls switch, retired 2026-12-27: a group call is always open on the mesh.
  groupCallsMode: m.admin_platform_retired_group_calls_mode_label,
};

/** The value labels of a retired setting's picker, kept so its past changes read in plain words. */
const RETIRED_VALUE_OPTIONS: Record<string, () => PickerOption[]> = {
  pushMode: pushModeOptions,
  checkpointSkipMode: checkpointSkipModeOptions,
  callAnswerUnlockMode: callAnswerUnlockModeOptions,
  groupCallsMode: groupCallsModeOptions,
};

function isKnownField(field: string): field is PlatformFieldKey {
  return Object.hasOwn(FIELD_LABELS, field);
}

/** The plain-words name of a journal field, or the raw name when this client does not know it. */
export function journalFieldLabel(field: string): string {
  if (isKnownField(field)) return FIELD_LABELS[field]();
  if (Object.hasOwn(RETIRED_FIELD_LABELS, field)) return RETIRED_FIELD_LABELS[field]();
  Log.d(`admin.platform.journal unknown field ${field}`);
  return field;
}

/** A journal value in plain words when its field is a mode picker; otherwise the value as stored. */
export function journalValueLabel(field: string, value: string | null): string | null {
  if (value === null) return value;
  if (!isKnownField(field)) {
    const retired = Object.hasOwn(RETIRED_VALUE_OPTIONS, field)
      ? RETIRED_VALUE_OPTIONS[field]().find((o) => o.value === value)
      : undefined;
    return retired ? retired.label : value;
  }
  const options = VALUE_OPTIONS[field];
  if (!options) return value;
  const found = options().find((o) => o.value === value);
  if (!found) Log.d(`admin.platform.journal unknown value for ${field}`);
  return found ? found.label : value;
}
