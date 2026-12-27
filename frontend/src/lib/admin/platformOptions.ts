/**
 * The choices of the platform switches, one label per value. Each map is typed over the value union,
 * so a new mode cannot reach a picker unlabelled.
 */
import { m } from '$lib/paraglide/messages';
import type { PickerOption } from '$lib/components/ui/picker';
import {
  CALLS_MODES,
  CALL_RELAYS,
  LIVES_MODES,
  MAIL_MODES,
  type CallRelay,
  type CallsMode,
  type LivesMode,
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

/**
 * The value labels of the two switches retired on 2026-12-26 (checkpoint skip, call answer without
 * the app lock): kept only so their past journal rows read in plain words.
 */
const RETIRED_SWITCH_MODES = ['off', 'on'] as const;

export const checkpointSkipModeOptions = (): PickerOption[] =>
  options<(typeof RETIRED_SWITCH_MODES)[number]>(RETIRED_SWITCH_MODES, {
    off: m.admin_platform_checkpoint_skip_mode_off,
    on: m.admin_platform_checkpoint_skip_mode_on,
  });

export const callAnswerUnlockModeOptions = (): PickerOption[] =>
  options<(typeof RETIRED_SWITCH_MODES)[number]>(RETIRED_SWITCH_MODES, {
    off: m.admin_platform_call_answer_unlock_mode_off,
    on: m.admin_platform_call_answer_unlock_mode_on,
  });

export const mailModeOptions = (): PickerOption[] =>
  options<MailMode>(MAIL_MODES, {
    off: m.admin_platform_mail_mode_off,
    on: m.admin_platform_mail_mode_on,
  });

/** The value labels of the group calls switch retired on 2026-12-27: kept for its past journal rows. */
export const groupCallsModeOptions = (): PickerOption[] =>
  options<'off' | 'mesh'>(['off', 'mesh'], {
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
