/**
 * The choices of the platform switches, one label per value. Each map is typed over the value union,
 * so a new mode cannot reach a picker unlabelled.
 */
import { m } from '$lib/paraglide/messages';
import type { PickerOption } from '$lib/components/ui/picker';
import {
  CALLS_MODES,
  CALL_ANSWER_UNLOCK_MODES,
  CALL_RELAYS,
  CHECKPOINT_SKIP_MODES,
  GROUP_CALLS_MODES,
  LIVES_MODES,
  LIVE_REPLAYS_MODES,
  MAIL_MODES,
  type CallAnswerUnlockMode,
  type CallRelay,
  type CallsMode,
  type CheckpointSkipMode,
  type GroupCallsMode,
  type LivesMode,
  type LiveReplaysMode,
  type MailMode,
} from '$lib/utils/appVersion';
import { PUSH_MODES, type PushMode } from '$lib/admin/pushMode';

function options<T extends string>(
  values: readonly T[],
  labels: Record<T, () => string>
): PickerOption[] {
  return values.map((value) => ({ value, label: labels[value]() }));
}

export const callsModeOptions = (): PickerOption[] =>
  options<CallsMode>(CALLS_MODES, {
    off: m.admin_platform_calls_mode_off,
    audio: m.admin_platform_calls_mode_audio,
    audio_video: m.admin_platform_calls_mode_audio_video,
  });

export const livesModeOptions = (): PickerOption[] =>
  options<LivesMode>(LIVES_MODES, {
    off: m.admin_platform_lives_mode_off,
    on: m.admin_platform_lives_mode_on,
  });

export const pushModeOptions = (): PickerOption[] =>
  options<PushMode>(PUSH_MODES, {
    full: m.admin_platform_push_mode_full,
    wake: m.admin_platform_push_mode_wake,
  });

export const checkpointSkipModeOptions = (): PickerOption[] =>
  options<CheckpointSkipMode>(CHECKPOINT_SKIP_MODES, {
    off: m.admin_platform_checkpoint_skip_mode_off,
    on: m.admin_platform_checkpoint_skip_mode_on,
  });

export const callAnswerUnlockModeOptions = (): PickerOption[] =>
  options<CallAnswerUnlockMode>(CALL_ANSWER_UNLOCK_MODES, {
    off: m.admin_platform_call_answer_unlock_mode_off,
    on: m.admin_platform_call_answer_unlock_mode_on,
  });

export const liveReplaysModeOptions = (): PickerOption[] =>
  options<LiveReplaysMode>(LIVE_REPLAYS_MODES, {
    off: m.admin_platform_live_replays_mode_off,
    on: m.admin_platform_live_replays_mode_on,
  });

export const mailModeOptions = (): PickerOption[] =>
  options<MailMode>(MAIL_MODES, {
    off: m.admin_platform_mail_mode_off,
    on: m.admin_platform_mail_mode_on,
  });

export const groupCallsModeOptions = (): PickerOption[] =>
  options<GroupCallsMode>(GROUP_CALLS_MODES, {
    off: m.admin_platform_group_calls_mode_off,
    mesh: m.admin_platform_group_calls_mode_mesh,
  });

export const callRelayOptions = (): PickerOption[] =>
  options<CallRelay>(CALL_RELAYS, {
    none: m.admin_platform_call_relay_none,
    'call-service': m.admin_platform_call_relay_call_service,
    cloudflare: m.admin_platform_call_relay_cloudflare,
  });

/** A product name, which reads the same in every locale, and the localized "off" switch. */
export const paymentProviderOptions = (): PickerOption[] => [
  { value: 'lydia', label: 'Lydia' },
  { value: 'disabled', label: m.admin_platform_payment_provider_disabled() },
];
