<script lang="ts">
  import PlatformSection from './PlatformSection.svelte';
  import PlatformSwitch from './PlatformSwitch.svelte';
  import { m } from '$lib/paraglide/messages';
  import { PLATFORM_OWNED_FIELDS, setDraftValue } from '$lib/admin/platformConfig';
  import {
    callAnswerUnlockModeOptions,
    callRelayOptions,
    callsModeOptions,
    checkpointSkipModeOptions,
    groupCallsModeOptions,
    liveReplaysModeOptions,
    livesModeOptions,
    mailModeOptions,
  } from '$lib/admin/platformOptions';

  /** The switches that open or close a feature of the app. */
  let { title }: { title: string } = $props();
</script>

<PlatformSection
  {title}
  owned={PLATFORM_OWNED_FIELDS.features}
  journalHref="/admin/platform/journal"
>
  {#snippet children(d)}
    <PlatformSwitch
      id="calls-mode"
      label={m.admin_platform_calls_mode_label()}
      hint={m.admin_platform_calls_mode_hint()}
      value={d.callsMode}
      options={callsModeOptions()}
      onchange={(v) => setDraftValue(d, 'callsMode', v)}
    />
    <PlatformSwitch
      id="group-calls-mode"
      label={m.admin_platform_group_calls_mode_label()}
      hint={m.admin_platform_group_calls_mode_hint()}
      value={d.groupCallsMode}
      options={groupCallsModeOptions()}
      onchange={(v) => setDraftValue(d, 'groupCallsMode', v)}
    />
    <PlatformSwitch
      id="call-relay"
      label={m.admin_platform_call_relay_label()}
      hint={m.admin_platform_call_relay_hint()}
      value={d.callRelay}
      options={callRelayOptions()}
      onchange={(v) => setDraftValue(d, 'callRelay', v)}
    />
    <PlatformSwitch
      id="lives-mode"
      label={m.admin_platform_lives_mode_label()}
      hint={m.admin_platform_lives_mode_hint()}
      value={d.livesMode}
      options={livesModeOptions()}
      onchange={(v) => setDraftValue(d, 'livesMode', v)}
    />
    <PlatformSwitch
      id="live-replays-mode"
      label={m.admin_platform_live_replays_mode_label()}
      hint={m.admin_platform_live_replays_mode_hint()}
      value={d.liveReplaysMode}
      options={liveReplaysModeOptions()}
      onchange={(v) => setDraftValue(d, 'liveReplaysMode', v)}
    />
    <PlatformSwitch
      id="mail-mode"
      label={m.admin_platform_mail_mode_label()}
      hint={m.admin_platform_mail_mode_hint()}
      value={d.mailMode}
      options={mailModeOptions()}
      onchange={(v) => setDraftValue(d, 'mailMode', v)}
    />
    <PlatformSwitch
      id="checkpoint-skip-mode"
      label={m.admin_platform_checkpoint_skip_mode_label()}
      hint={m.admin_platform_checkpoint_skip_mode_hint()}
      value={d.checkpointSkipMode}
      options={checkpointSkipModeOptions()}
      onchange={(v) => setDraftValue(d, 'checkpointSkipMode', v)}
    />
    <PlatformSwitch
      id="call-answer-unlock-mode"
      label={m.admin_platform_call_answer_unlock_mode_label()}
      hint={m.admin_platform_call_answer_unlock_mode_hint()}
      value={d.callAnswerUnlockMode}
      options={callAnswerUnlockModeOptions()}
      onchange={(v) => setDraftValue(d, 'callAnswerUnlockMode', v)}
    />
  {/snippet}
</PlatformSection>
