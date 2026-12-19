<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import { resolve } from '$app/paths';
  import { Log } from '$lib/utils/Log';
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { isGlobalAdmin } from '$lib/stores/user';
  import { apiFetch } from '$lib/utils/apiFetch';
  import { coreUrl } from '$lib/utils/apiUrl';
  import { refreshAppVersionCheck } from '$lib/stores/appVersionCheck.svelte';
  import { Wrench, Save, RefreshCw, Megaphone, Trash2, PackageCheck } from '@lucide/svelte';
  import { PLATFORM_ERROR_CODES, readPlatformRefusal } from '$lib/admin/platformRefusal';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { m } from '$lib/paraglide/messages';
  import Picker from '$lib/components/ui/Picker.svelte';
  import LydiaContractPanel from '$lib/components/admin/LydiaContractPanel.svelte';
  import VssSchemePanel from '$lib/components/admin/VssSchemePanel.svelte';
  import PlatformConfigJournal from '$lib/components/admin/PlatformConfigJournal.svelte';
  import RetentionAppliedNotice from '$lib/components/admin/RetentionAppliedNotice.svelte';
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
  import { MEDIA_MAX_MB_BOUNDS } from '$lib/admin/mediaMaxMb';
  import { RETENTION_ADMIN_SETTINGS, type RetentionAdminKey } from '$lib/legal/retention';

  type PaymentProviderChoice = 'lydia' | 'disabled';

  type PlatformConfig = {
    maintenanceEnabled: boolean;
    maintenanceMessage: string | null;
    minClientVersion: string;
    paymentProvider: PaymentProviderChoice;
    callsMode: CallsMode;
    livesMode: LivesMode;
    pushMode: PushMode;
    checkpointSkipMode: CheckpointSkipMode;
    callAnswerUnlockMode: CallAnswerUnlockMode;
    liveReplaysMode: LiveReplaysMode;
    mailMode: MailMode;
    groupCallsMode: GroupCallsMode;
    callRelay: CallRelay;
    mediaMaxMb: number;
  } & Record<RetentionAdminKey, number>;

  /**
   * The config as the server last answered it. A save sends ONLY the fields that differ from it: a
   * form left open while another admin closed calls (or raised the floor) used to PATCH every field
   * back as it was loaded, silently re-opening what the other admin had just shut.
   */
  let loaded: PlatformConfig | null = null;

  let loading = $state(true);
  let saving = $state(false);
  let releasing = $state(false);
  /** The provider the SERVER holds - not the form's pick - which is what the release button reads. */
  let savedProvider = $state<PaymentProviderChoice>('disabled');
  let error = $state<string | null>(null);
  let savedMessage = $state('');
  /** Bumped at each config load or save: the retention-applied notice reads its state again. */
  let retentionRevision = $state(0);

  let maintenanceEnabled = $state(false);
  let maintenanceMessage = $state('');
  let minClientVersion = $state('0.0.0');
  let paymentProvider = $state<PaymentProviderChoice>('disabled');
  let callsMode = $state<CallsMode>('off');
  let livesMode = $state<LivesMode>('off');
  let pushMode = $state<PushMode>('full');
  let checkpointSkipMode = $state<CheckpointSkipMode>('off');
  let callAnswerUnlockMode = $state<CallAnswerUnlockMode>('off');
  let liveReplaysMode = $state<LiveReplaysMode>('off');
  let mailMode = $state<MailMode>('off');
  let groupCallsMode = $state<GroupCallsMode>('off');
  let callRelay = $state<CallRelay>('none');
  /**
   * The retention durations in days, keyed as the admin route names them - read at the creation of
   * each item by the service that stamps its expiry, so a change applies to new content only.
   */
  let retention = $state<Record<RetentionAdminKey, number>>({
    retentionReelDays: 365,
    retentionLiveReplayDays: 3,
    retentionChatReelDays: 30,
    retentionIdleFileDays: 90,
  });
  /**
   * The largest upload in MB (migration 049): ONE platform setting, enforced by media-service per
   * request. A ceiling, not a target.
   */
  let mediaMaxMb = $state(200);
  /** One label per retention setting, typed so a new setting cannot reach the form unlabelled. */
  const RETENTION_LABELS: Record<RetentionAdminKey, () => string> = {
    retentionReelDays: m.admin_platform_retention_reel_label,
    retentionLiveReplayDays: m.admin_platform_retention_live_replay_label,
    retentionChatReelDays: m.admin_platform_retention_chat_reel_label,
    retentionIdleFileDays: m.admin_platform_retention_idle_media_label,
  };
  /** One label per mode, typed so a fourth mode cannot reach the picker unlabelled. */
  const CALLS_MODE_LABELS: Record<CallsMode, () => string> = {
    off: m.admin_platform_calls_mode_off,
    audio: m.admin_platform_calls_mode_audio,
    audio_video: m.admin_platform_calls_mode_audio_video,
  };
  const CALLS_MODE_OPTIONS: PickerOption[] = $derived(
    CALLS_MODES.map((mode) => ({ value: mode, label: CALLS_MODE_LABELS[mode]() }))
  );
  /** One label per lives mode, typed like the calls labels so a new mode cannot reach the picker unlabelled. */
  const LIVES_MODE_LABELS: Record<LivesMode, () => string> = {
    off: m.admin_platform_lives_mode_off,
    on: m.admin_platform_lives_mode_on,
  };
  const LIVES_MODE_OPTIONS: PickerOption[] = $derived(
    LIVES_MODES.map((mode) => ({ value: mode, label: LIVES_MODE_LABELS[mode]() }))
  );
  /** One label per push mode, typed so a new mode cannot reach the picker unlabelled. */
  const PUSH_MODE_LABELS: Record<PushMode, () => string> = {
    full: m.admin_platform_push_mode_full,
    wake: m.admin_platform_push_mode_wake,
  };
  const PUSH_MODE_OPTIONS: PickerOption[] = $derived(
    PUSH_MODES.map((mode) => ({ value: mode, label: PUSH_MODE_LABELS[mode]() }))
  );
  /** One label per checkpoint-skip mode, typed so a new mode cannot reach the picker unlabelled. */
  const CHECKPOINT_SKIP_MODE_LABELS: Record<CheckpointSkipMode, () => string> = {
    off: m.admin_platform_checkpoint_skip_mode_off,
    on: m.admin_platform_checkpoint_skip_mode_on,
  };
  const CHECKPOINT_SKIP_MODE_OPTIONS: PickerOption[] = $derived(
    CHECKPOINT_SKIP_MODES.map((mode) => ({
      value: mode,
      label: CHECKPOINT_SKIP_MODE_LABELS[mode](),
    }))
  );
  /** One label per call-answer mode, typed so a new mode cannot reach the picker unlabelled. */
  const CALL_ANSWER_UNLOCK_MODE_LABELS: Record<CallAnswerUnlockMode, () => string> = {
    off: m.admin_platform_call_answer_unlock_mode_off,
    on: m.admin_platform_call_answer_unlock_mode_on,
  };
  const CALL_ANSWER_UNLOCK_MODE_OPTIONS: PickerOption[] = $derived(
    CALL_ANSWER_UNLOCK_MODES.map((mode) => ({
      value: mode,
      label: CALL_ANSWER_UNLOCK_MODE_LABELS[mode](),
    }))
  );
  /** One label per live replays mode, typed so a new mode cannot reach the picker unlabelled. */
  const LIVE_REPLAYS_MODE_LABELS: Record<LiveReplaysMode, () => string> = {
    off: m.admin_platform_live_replays_mode_off,
    on: m.admin_platform_live_replays_mode_on,
  };
  const LIVE_REPLAYS_MODE_OPTIONS: PickerOption[] = $derived(
    LIVE_REPLAYS_MODES.map((mode) => ({ value: mode, label: LIVE_REPLAYS_MODE_LABELS[mode]() }))
  );
  /** One label per mail mode, typed so a new mode cannot reach the picker unlabelled. */
  const MAIL_MODE_LABELS: Record<MailMode, () => string> = {
    off: m.admin_platform_mail_mode_off,
    on: m.admin_platform_mail_mode_on,
  };
  const MAIL_MODE_OPTIONS: PickerOption[] = $derived(
    MAIL_MODES.map((mode) => ({ value: mode, label: MAIL_MODE_LABELS[mode]() }))
  );
  /** One label per group calls mode, typed so a new mode cannot reach the picker unlabelled. */
  const GROUP_CALLS_MODE_LABELS: Record<GroupCallsMode, () => string> = {
    off: m.admin_platform_group_calls_mode_off,
    mesh: m.admin_platform_group_calls_mode_mesh,
  };
  const GROUP_CALLS_MODE_OPTIONS: PickerOption[] = $derived(
    GROUP_CALLS_MODES.map((mode) => ({ value: mode, label: GROUP_CALLS_MODE_LABELS[mode]() }))
  );
  /** One label per call relay, typed so a new relay cannot reach the picker unlabelled. */
  const CALL_RELAY_LABELS: Record<CallRelay, () => string> = {
    none: m.admin_platform_call_relay_none,
    'call-service': m.admin_platform_call_relay_call_service,
    cloudflare: m.admin_platform_call_relay_cloudflare,
  };
  const CALL_RELAY_OPTIONS: PickerOption[] = $derived(
    CALL_RELAYS.map((relay) => ({ value: relay, label: CALL_RELAY_LABELS[relay]() }))
  );
  /** A product name, which reads the same in every locale, and the localized "off" switch. */
  const PAYMENT_PROVIDER_OPTIONS: PickerOption[] = $derived([
    { value: 'lydia', label: 'Lydia' },
    { value: 'disabled', label: m.admin_platform_payment_provider_disabled() },
  ]);

  /** The live announcement as the server holds it, or null when none is published. */
  type ActiveAnnouncement = {
    id: string;
    titleFr: string;
    titleEn: string;
    bodyFr: string;
    bodyEn: string;
    minClientVersion: string | null;
    maxClientVersion: string | null;
    seenCount: number;
  };

  let announcement = $state<ActiveAnnouncement | null>(null);
  let announcementSaving = $state(false);
  let announcementError = $state<string | null>(null);
  let announcementSaved = $state('');

  let titleFr = $state('');
  let titleEn = $state('');
  let bodyFr = $state('');
  let bodyEn = $state('');
  let annMinVersion = $state('');
  let annMaxVersion = $state('');

  const announcementComplete = $derived(
    titleFr.trim() !== '' && titleEn.trim() !== '' && bodyFr.trim() !== '' && bodyEn.trim() !== ''
  );

  /** Loads the live announcement into the form, so publishing an edit starts from what is out. */
  async function loadAnnouncement() {
    announcementError = null;
    try {
      const res = await apiFetch(`${coreUrl()}/api/users/admin/platform/announcement`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // Wrapped server-side so that "nothing published" is a body rather than no body at all.
      const data = ((await res.json()) as { announcement: ActiveAnnouncement | null }).announcement;
      announcement = data;
      titleFr = data?.titleFr ?? '';
      titleEn = data?.titleEn ?? '';
      bodyFr = data?.bodyFr ?? '';
      bodyEn = data?.bodyEn ?? '';
      annMinVersion = data?.minClientVersion ?? '';
      annMaxVersion = data?.maxClientVersion ?? '';
    } catch (e) {
      Log.d('admin.platform.loadAnnouncement failed', e);
      announcementError = m.admin_announcement_load_error();
    }
  }

  async function publishAnnouncement() {
    // Replacing is not an edit: the "seen" rows are keyed by announcement, so everyone sees the new
    // one, including the accounts that had already read the old. Said out loud before it happens.
    if (
      announcement &&
      !(await showConfirm(m.admin_announcement_replace_confirm(), {
        confirmLabel: m.admin_announcement_publish_button(),
      }))
    ) {
      return;
    }
    announcementSaving = true;
    announcementError = null;
    announcementSaved = '';
    try {
      const res = await apiFetch(`${coreUrl()}/api/users/admin/platform/announcement`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          titleFr: titleFr.trim(),
          titleEn: titleEn.trim(),
          bodyFr: bodyFr.trim(),
          bodyEn: bodyEn.trim(),
          minClientVersion: annMinVersion.trim(),
          maxClientVersion: annMaxVersion.trim(),
        }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(text || `HTTP ${res.status}`);
      }
      announcement = (await res.json()) as ActiveAnnouncement;
      announcementSaved = m.admin_announcement_published_label();
    } catch (e) {
      Log.d('admin.platform.publishAnnouncement failed', e);
      announcementError = m.admin_announcement_save_error();
    } finally {
      announcementSaving = false;
    }
  }

  async function retireAnnouncement() {
    if (
      !(await showConfirm(m.admin_announcement_retire_confirm(), {
        danger: true,
        confirmLabel: m.admin_announcement_retire_button(),
      }))
    ) {
      return;
    }
    announcementSaving = true;
    announcementError = null;
    announcementSaved = '';
    try {
      const res = await apiFetch(`${coreUrl()}/api/users/admin/platform/announcement`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      announcement = null;
      announcementSaved = m.admin_announcement_retired_label();
    } catch (e) {
      Log.d('admin.platform.retireAnnouncement failed', e);
      announcementError = m.admin_announcement_save_error();
    } finally {
      announcementSaving = false;
    }
  }

  /** Shows a server answer in the form and makes it the snapshot the next save is diffed against. */
  function applyConfig(data: PlatformConfig) {
    loaded = data;
    retentionRevision += 1;
    savedProvider = data.paymentProvider;
    maintenanceEnabled = data.maintenanceEnabled;
    maintenanceMessage = data.maintenanceMessage ?? '';
    minClientVersion = data.minClientVersion;
    paymentProvider = data.paymentProvider;
    callsMode = data.callsMode;
    livesMode = data.livesMode;
    pushMode = data.pushMode;
    checkpointSkipMode = data.checkpointSkipMode;
    callAnswerUnlockMode = data.callAnswerUnlockMode;
    liveReplaysMode = data.liveReplaysMode;
    mailMode = data.mailMode;
    groupCallsMode = data.groupCallsMode;
    callRelay = data.callRelay;
    mediaMaxMb = data.mediaMaxMb;
    retention = Object.fromEntries(
      RETENTION_ADMIN_SETTINGS.map(({ key }) => [key, data[key]])
    ) as Record<RetentionAdminKey, number>;
  }

  /**
   * The fields this admin changed since the snapshot - and nothing they merely left as loaded.
   * Only called with a snapshot: without one, every field would count as changed and a save after
   * a failed load would write the form's placeholders (calls and lives `off`, floor `0.0.0`) over
   * the server.
   */
  function changedFields(snapshot: PlatformConfig): Partial<PlatformConfig> {
    const form: PlatformConfig = {
      maintenanceEnabled,
      maintenanceMessage: maintenanceMessage.trim() || null,
      minClientVersion: minClientVersion.trim(),
      paymentProvider,
      callsMode,
      livesMode,
      pushMode,
      checkpointSkipMode,
      callAnswerUnlockMode,
      liveReplaysMode,
      mailMode,
      groupCallsMode,
      callRelay,
      mediaMaxMb,
      ...retention,
    };
    return Object.fromEntries(
      (Object.keys(form) as (keyof PlatformConfig)[])
        .filter((key) => form[key] !== snapshot[key])
        .map((key) => [key, form[key]])
    ) as Partial<PlatformConfig>;
  }

  async function loadConfig() {
    loading = true;
    error = null;
    savedMessage = '';
    try {
      const res = await apiFetch(`${coreUrl()}/api/users/admin/platform`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      applyConfig((await res.json()) as PlatformConfig);
    } catch (e) {
      Log.d('admin.platform.loadConfig failed', e);
      error = m.admin_platform_load_error();
    } finally {
      loading = false;
    }
  }

  async function saveConfig() {
    const snapshot = loaded;
    if (!snapshot) {
      // NOTHING WAS LOADED, SO NOTHING CAN BE DIFFED: refused rather than sent whole.
      Log.d('admin.platform.saveConfig refused: no config was loaded to compare against');
      error = m.admin_platform_save_needs_load();
      return;
    }
    saving = true;
    error = null;
    savedMessage = '';
    try {
      const res = await apiFetch(`${coreUrl()}/api/users/admin/platform`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(changedFields(snapshot)),
      });
      if (!res.ok) {
        const refusal = await readPlatformRefusal<PlatformConfig>(res);
        if (refusal.code === PLATFORM_ERROR_CODES.WITHHELD_RELEASE_INCOMPLETE && refusal.config) {
          // THE PROVIDER IS SAVED: only the release behind it failed. Saying "could not save" here
          // was false, and the snapshot must become what the server holds, or the next save diffs
          // against a provider that is no longer there. The retry is the release button.
          Log.d('admin.platform.saveConfig: provider saved, withheld-product release incomplete');
          applyConfig(refusal.config);
          error = m.admin_platform_release_incomplete();
          void refreshAppVersionCheck();
          return;
        }
        throw new Error(`HTTP ${res.status} code=${refusal.code ?? 'none'}`);
      }
      applyConfig((await res.json()) as PlatformConfig);
      savedMessage = m.admin_platform_saved_label();
      void refreshAppVersionCheck();
    } catch (e) {
      Log.d('admin.platform.saveConfig failed', e);
      error = m.admin_platform_save_error();
    } finally {
      saving = false;
    }
  }

  /**
   * The explicit, idempotent release of the products withheld while payments were disabled. It is
   * the retry for a save answered `WITHHELD_RELEASE_INCOMPLETE`, and it never depends on the form's
   * diff - after a reload the form sends no provider at all, so re-saving could never re-run it.
   */
  async function releaseWithheld() {
    releasing = true;
    error = null;
    savedMessage = '';
    try {
      const res = await apiFetch(
        `${coreUrl()}/api/users/admin/platform/release-withheld-products`,
        { method: 'POST' }
      );
      if (!res.ok) {
        const refusal = await readPlatformRefusal<PlatformConfig>(res);
        throw new Error(`HTTP ${res.status} code=${refusal.code ?? 'none'}`);
      }
      const { released } = (await res.json()) as { released: number; failed: number };
      Log.d(`admin.platform.releaseWithheld released=${released}`);
      savedMessage = m.admin_platform_released_count({ count: released });
    } catch (e) {
      Log.d('admin.platform.releaseWithheld failed', e);
      error = m.admin_platform_release_error();
    } finally {
      releasing = false;
    }
  }

  onMount(() => {
    if (!isGlobalAdmin()) {
      void goto(resolve('/admin'), { replace: true });
      return;
    }
    void loadConfig();
    void loadAnnouncement();
  });
</script>

<div class="space-y-6">
  <header class="flex items-start gap-3">
    <span class="bg-accent/15 text-cn-dark flex h-10 w-10 items-center justify-center rounded-xl">
      <Wrench size={20} />
    </span>
    <div>
      <h2 class="text-text-main text-lg font-bold">{m.admin_platform_label()}</h2>
      <p class="text-text-muted mt-0.5 text-sm">
        {m.admin_platform_subtitle()}
      </p>
    </div>
  </header>

  {#if loading}
    <div class="flex justify-center py-16">
      <div
        class="border-accent-icon h-8 w-8 animate-spin rounded-full border-4 border-t-transparent"
      ></div>
    </div>
  {:else}
    <form
      class="border-cn-border space-y-5 rounded-2xl border bg-(--cn-surface) p-5"
      onsubmit={(e) => {
        e.preventDefault();
        void saveConfig();
      }}
    >
      <label class="flex cursor-pointer items-start gap-3">
        <input
          type="checkbox"
          bind:checked={maintenanceEnabled}
          class="border-cn-border text-accent-text focus:ring-accent-icon mt-1 h-4 w-4 rounded"
        />
        <span>
          <span class="text-text-main block text-sm font-bold"
            >{m.admin_platform_maintenance_toggle_label()}</span
          >
          <span class="text-text-muted mt-0.5 block text-xs">
            {m.admin_platform_maintenance_toggle_desc()}
          </span>
        </span>
      </label>

      <div class="space-y-1.5">
        <label for="maintenance-message" class="text-text-main text-sm font-bold">
          {m.admin_platform_message_label()}
        </label>
        <textarea
          id="maintenance-message"
          bind:value={maintenanceMessage}
          rows="3"
          maxlength="2000"
          placeholder={m.admin_platform_message_placeholder()}
          class="border-cn-border text-text-main placeholder:text-text-muted w-full rounded-xl border bg-transparent px-3 py-2 text-sm focus:outline-none"
        ></textarea>
      </div>

      <div class="space-y-1.5">
        <label for="min-client-version" class="text-text-main text-sm font-bold">
          {m.admin_platform_min_version_label()}
        </label>
        <input
          id="min-client-version"
          type="text"
          bind:value={minClientVersion}
          pattern="^\d+\.\d+\.\d+(-alpha\.(0|[1-9]\d*))?$"
          required
          class="border-cn-border text-text-main w-full max-w-xs rounded-xl border bg-transparent px-3 py-2 font-mono text-sm focus:outline-none"
        />
        <p class="text-text-muted text-xs">
          {m.admin_platform_min_version_hint_prefix()} <code>major.minor.patch</code>
          {m.admin_platform_min_version_hint_suffix()}
        </p>
      </div>

      <div class="space-y-1.5">
        <label for="payment-provider" class="text-text-main text-sm font-bold">
          {m.admin_platform_payment_provider_label()}
        </label>
        <Picker
          id="payment-provider"
          value={paymentProvider}
          options={PAYMENT_PROVIDER_OPTIONS}
          label={m.admin_platform_payment_provider_label()}
          triggerClass="border-cn-border text-text-main focus-visible:ring-accent/40 flex w-full max-w-xs items-center justify-between gap-2 rounded-xl border bg-transparent px-3 py-2 text-left text-sm focus-visible:ring-2 focus:outline-none"
          onValueChange={(v) => {
            if (v === 'lydia' || v === 'disabled') paymentProvider = v;
          }}
        />
        <p class="text-text-muted text-xs">
          {m.admin_platform_payment_provider_hint()}
        </p>
        {#if savedProvider !== 'disabled'}
          <Button
            requiresServer
            variant="secondary"
            class="mt-1"
            id="release-withheld"
            disabled={saving || releasing}
            onclick={() => void releaseWithheld()}
          >
            <PackageCheck size={16} />
            {m.admin_platform_release_button()}
          </Button>
          <p class="text-text-muted text-xs">{m.admin_platform_release_hint()}</p>
        {/if}
      </div>

      <div class="space-y-1.5">
        <label for="calls-mode" class="text-text-main text-sm font-bold">
          {m.admin_platform_calls_mode_label()}
        </label>
        <Picker
          id="calls-mode"
          value={callsMode}
          options={CALLS_MODE_OPTIONS}
          label={m.admin_platform_calls_mode_label()}
          triggerClass="border-cn-border text-text-main focus-visible:ring-accent/40 flex w-full max-w-xs items-center justify-between gap-2 rounded-xl border bg-transparent px-3 py-2 text-left text-sm focus-visible:ring-2 focus:outline-none"
          onValueChange={(v) => {
            const mode = CALLS_MODES.find((known) => known === v);
            if (mode) callsMode = mode;
          }}
        />
        <p class="text-text-muted text-xs">
          {m.admin_platform_calls_mode_hint()}
        </p>
      </div>

      <div class="space-y-1.5">
        <label for="lives-mode" class="text-text-main text-sm font-bold">
          {m.admin_platform_lives_mode_label()}
        </label>
        <Picker
          id="lives-mode"
          value={livesMode}
          options={LIVES_MODE_OPTIONS}
          label={m.admin_platform_lives_mode_label()}
          triggerClass="border-cn-border text-text-main focus-visible:ring-accent/40 flex w-full max-w-xs items-center justify-between gap-2 rounded-xl border bg-transparent px-3 py-2 text-left text-sm focus-visible:ring-2 focus:outline-none"
          onValueChange={(v) => {
            const mode = LIVES_MODES.find((known) => known === v);
            if (mode) livesMode = mode;
          }}
        />
        <p class="text-text-muted text-xs">
          {m.admin_platform_lives_mode_hint()}
        </p>
      </div>

      <div class="space-y-1.5">
        <label for="push-mode" class="text-text-main text-sm font-bold">
          {m.admin_platform_push_mode_label()}
        </label>
        <Picker
          id="push-mode"
          value={pushMode}
          options={PUSH_MODE_OPTIONS}
          label={m.admin_platform_push_mode_label()}
          triggerClass="border-cn-border text-text-main focus-visible:ring-accent/40 flex w-full max-w-xs items-center justify-between gap-2 rounded-xl border bg-transparent px-3 py-2 text-left text-sm focus-visible:ring-2 focus:outline-none"
          onValueChange={(v) => {
            const mode = PUSH_MODES.find((known) => known === v);
            if (mode) pushMode = mode;
          }}
        />
        <p class="text-text-muted text-xs">
          {m.admin_platform_push_mode_hint()}
        </p>
      </div>

      <div class="space-y-1.5">
        <label for="checkpoint-skip-mode" class="text-text-main text-sm font-bold">
          {m.admin_platform_checkpoint_skip_mode_label()}
        </label>
        <Picker
          id="checkpoint-skip-mode"
          value={checkpointSkipMode}
          options={CHECKPOINT_SKIP_MODE_OPTIONS}
          label={m.admin_platform_checkpoint_skip_mode_label()}
          triggerClass="border-cn-border text-text-main focus-visible:ring-accent/40 flex w-full max-w-xs items-center justify-between gap-2 rounded-xl border bg-transparent px-3 py-2 text-left text-sm focus-visible:ring-2 focus:outline-none"
          onValueChange={(v) => {
            const mode = CHECKPOINT_SKIP_MODES.find((known) => known === v);
            if (mode) checkpointSkipMode = mode;
          }}
        />
        <p class="text-text-muted text-xs">
          {m.admin_platform_checkpoint_skip_mode_hint()}
        </p>
      </div>

      <div class="space-y-1.5">
        <label for="call-answer-unlock-mode" class="text-text-main text-sm font-bold">
          {m.admin_platform_call_answer_unlock_mode_label()}
        </label>
        <Picker
          id="call-answer-unlock-mode"
          value={callAnswerUnlockMode}
          options={CALL_ANSWER_UNLOCK_MODE_OPTIONS}
          label={m.admin_platform_call_answer_unlock_mode_label()}
          triggerClass="border-cn-border text-text-main focus-visible:ring-accent/40 flex w-full max-w-xs items-center justify-between gap-2 rounded-xl border bg-transparent px-3 py-2 text-left text-sm focus-visible:ring-2 focus:outline-none"
          onValueChange={(v) => {
            const mode = CALL_ANSWER_UNLOCK_MODES.find((known) => known === v);
            if (mode) callAnswerUnlockMode = mode;
          }}
        />
        <p class="text-text-muted text-xs">
          {m.admin_platform_call_answer_unlock_mode_hint()}
        </p>
      </div>

      <div class="space-y-1.5">
        <label for="live-replays-mode" class="text-text-main text-sm font-bold">
          {m.admin_platform_live_replays_mode_label()}
        </label>
        <Picker
          id="live-replays-mode"
          value={liveReplaysMode}
          options={LIVE_REPLAYS_MODE_OPTIONS}
          label={m.admin_platform_live_replays_mode_label()}
          triggerClass="border-cn-border text-text-main focus-visible:ring-accent/40 flex w-full max-w-xs items-center justify-between gap-2 rounded-xl border bg-transparent px-3 py-2 text-left text-sm focus-visible:ring-2 focus:outline-none"
          onValueChange={(v) => {
            const mode = LIVE_REPLAYS_MODES.find((known) => known === v);
            if (mode) liveReplaysMode = mode;
          }}
        />
        <p class="text-text-muted text-xs">
          {m.admin_platform_live_replays_mode_hint()}
        </p>
      </div>

      <div class="space-y-1.5">
        <label for="mail-mode" class="text-text-main text-sm font-bold">
          {m.admin_platform_mail_mode_label()}
        </label>
        <Picker
          id="mail-mode"
          value={mailMode}
          options={MAIL_MODE_OPTIONS}
          label={m.admin_platform_mail_mode_label()}
          triggerClass="border-cn-border text-text-main focus-visible:ring-accent/40 flex w-full max-w-xs items-center justify-between gap-2 rounded-xl border bg-transparent px-3 py-2 text-left text-sm focus-visible:ring-2 focus:outline-none"
          onValueChange={(v) => {
            const mode = MAIL_MODES.find((known) => known === v);
            if (mode) mailMode = mode;
          }}
        />
        <p class="text-text-muted text-xs">
          {m.admin_platform_mail_mode_hint()}
        </p>
      </div>

      <div class="space-y-1.5">
        <label for="group-calls-mode" class="text-text-main text-sm font-bold">
          {m.admin_platform_group_calls_mode_label()}
        </label>
        <Picker
          id="group-calls-mode"
          value={groupCallsMode}
          options={GROUP_CALLS_MODE_OPTIONS}
          label={m.admin_platform_group_calls_mode_label()}
          triggerClass="border-cn-border text-text-main focus-visible:ring-accent/40 flex w-full max-w-xs items-center justify-between gap-2 rounded-xl border bg-transparent px-3 py-2 text-left text-sm focus-visible:ring-2 focus:outline-none"
          onValueChange={(v) => {
            const mode = GROUP_CALLS_MODES.find((known) => known === v);
            if (mode) groupCallsMode = mode;
          }}
        />
        <p class="text-text-muted text-xs">
          {m.admin_platform_group_calls_mode_hint()}
        </p>
      </div>

      <div class="space-y-1.5">
        <label for="call-relay" class="text-text-main text-sm font-bold">
          {m.admin_platform_call_relay_label()}
        </label>
        <Picker
          id="call-relay"
          value={callRelay}
          options={CALL_RELAY_OPTIONS}
          label={m.admin_platform_call_relay_label()}
          triggerClass="border-cn-border text-text-main focus-visible:ring-accent/40 flex w-full max-w-xs items-center justify-between gap-2 rounded-xl border bg-transparent px-3 py-2 text-left text-sm focus-visible:ring-2 focus:outline-none"
          onValueChange={(v) => {
            const relay = CALL_RELAYS.find((known) => known === v);
            if (relay) callRelay = relay;
          }}
        />
        <p class="text-text-muted text-xs">
          {m.admin_platform_call_relay_hint()}
        </p>
      </div>

      <fieldset class="space-y-3">
        <legend class="text-text-main text-sm font-bold"
          >{m.admin_platform_media_max_title()}</legend
        >
        <p class="text-text-muted text-xs">{m.admin_platform_media_max_hint()}</p>
        <div class="max-w-xs space-y-1">
          <Input
            id="media-max-mb"
            type="number"
            label={m.admin_platform_media_max_label()}
            inputmode="numeric"
            step="1"
            min={MEDIA_MAX_MB_BOUNDS.min}
            max={MEDIA_MAX_MB_BOUNDS.max}
            required
            bind:value={mediaMaxMb}
          />
          <p class="text-text-muted text-xs">
            {m.admin_platform_media_max_bounds({
              min: MEDIA_MAX_MB_BOUNDS.min,
              max: MEDIA_MAX_MB_BOUNDS.max,
            })}
          </p>
        </div>
      </fieldset>

      <fieldset class="space-y-3">
        <legend class="text-text-main text-sm font-bold"
          >{m.admin_platform_retention_title()}</legend
        >
        <p class="text-text-muted text-xs">{m.admin_platform_retention_hint()}</p>
        {#each RETENTION_ADMIN_SETTINGS as setting (setting.key)}
          <div class="max-w-xs space-y-1">
            <Input
              id={`retention-${setting.key}`}
              type="number"
              label={RETENTION_LABELS[setting.key]()}
              inputmode="numeric"
              step="1"
              min={setting.minDays}
              max={setting.maxDays}
              required
              bind:value={retention[setting.key]}
            />
            <p class="text-text-muted text-xs">
              {m.admin_platform_retention_bounds({ min: setting.minDays, max: setting.maxDays })}
            </p>
          </div>
        {/each}
        {#if retentionRevision > 0}
          <RetentionAppliedNotice revision={retentionRevision} />
        {/if}
      </fieldset>

      {#if error}
        <p class="text-sm text-red-500" role="alert">{error}</p>
      {/if}
      {#if savedMessage}
        <p class="text-green-ok text-sm" role="status">{savedMessage}</p>
      {/if}

      <div class="flex flex-wrap gap-2">
        <Button requiresServer type="submit" disabled={saving}>
          <Save size={16} />
          {saving ? m.common_saving_label() : m.common_save_button()}
        </Button>
        <Button
          requiresServer
          variant="secondary"
          disabled={loading || saving}
          onclick={() => void loadConfig()}
        >
          <RefreshCw size={16} />
          {m.common_reload_button()}
        </Button>
      </div>
    </form>

    <form
      class="border-cn-border space-y-5 rounded-2xl border bg-(--cn-surface) p-5"
      onsubmit={(e) => {
        e.preventDefault();
        void publishAnnouncement();
      }}
    >
      <header class="flex items-start gap-3">
        <span
          class="bg-accent/15 text-cn-dark flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
        >
          <Megaphone size={18} />
        </span>
        <div>
          <h3 class="text-text-main text-sm font-bold">{m.admin_announcement_section_title()}</h3>
          <p class="text-text-muted mt-0.5 text-xs">{m.admin_announcement_section_desc()}</p>
        </div>
      </header>

      <p class="text-text-muted text-xs">
        {#if announcement}
          <span class="text-text-main font-bold">{m.admin_announcement_active_label()}</span>
          - {m.admin_announcement_seen_count({ count: announcement.seenCount })}
        {:else}
          {m.admin_announcement_none_label()}
        {/if}
      </p>

      <div class="grid gap-4 sm:grid-cols-2">
        <div class="space-y-1.5">
          <label for="ann-title-fr" class="text-text-main text-sm font-bold">
            {m.admin_announcement_title_fr_label()}
          </label>
          <input
            id="ann-title-fr"
            type="text"
            bind:value={titleFr}
            maxlength="200"
            class="border-cn-border text-text-main w-full rounded-xl border bg-transparent px-3 py-2 text-sm focus:outline-none"
          />
        </div>
        <div class="space-y-1.5">
          <label for="ann-title-en" class="text-text-main text-sm font-bold">
            {m.admin_announcement_title_en_label()}
          </label>
          <input
            id="ann-title-en"
            type="text"
            bind:value={titleEn}
            maxlength="200"
            class="border-cn-border text-text-main w-full rounded-xl border bg-transparent px-3 py-2 text-sm focus:outline-none"
          />
        </div>
        <div class="space-y-1.5">
          <label for="ann-body-fr" class="text-text-main text-sm font-bold">
            {m.admin_announcement_body_fr_label()}
          </label>
          <textarea
            id="ann-body-fr"
            bind:value={bodyFr}
            rows="5"
            maxlength="4000"
            class="border-cn-border text-text-main w-full rounded-xl border bg-transparent px-3 py-2 text-sm focus:outline-none"
          ></textarea>
        </div>
        <div class="space-y-1.5">
          <label for="ann-body-en" class="text-text-main text-sm font-bold">
            {m.admin_announcement_body_en_label()}
          </label>
          <textarea
            id="ann-body-en"
            bind:value={bodyEn}
            rows="5"
            maxlength="4000"
            class="border-cn-border text-text-main w-full rounded-xl border bg-transparent px-3 py-2 text-sm focus:outline-none"
          ></textarea>
        </div>
      </div>
      <p class="text-text-muted text-xs">{m.admin_announcement_both_languages_hint()}</p>

      <div class="grid gap-4 sm:grid-cols-2">
        <div class="space-y-1.5">
          <label for="ann-min-version" class="text-text-main text-sm font-bold">
            {m.admin_announcement_min_version_label()}
          </label>
          <input
            id="ann-min-version"
            type="text"
            bind:value={annMinVersion}
            pattern="^(\d+\.\d+\.\d+)?$"
            placeholder="0.15.0"
            class="border-cn-border text-text-main w-full rounded-xl border bg-transparent px-3 py-2 font-mono text-sm focus:outline-none"
          />
        </div>
        <div class="space-y-1.5">
          <label for="ann-max-version" class="text-text-main text-sm font-bold">
            {m.admin_announcement_max_version_label()}
          </label>
          <input
            id="ann-max-version"
            type="text"
            bind:value={annMaxVersion}
            pattern="^(\d+\.\d+\.\d+)?$"
            placeholder="0.15.9"
            class="border-cn-border text-text-main w-full rounded-xl border bg-transparent px-3 py-2 font-mono text-sm focus:outline-none"
          />
        </div>
      </div>
      <p class="text-text-muted text-xs">{m.admin_announcement_version_hint()}</p>

      {#if announcementError}
        <p class="text-sm text-red-500" role="alert">{announcementError}</p>
      {/if}
      {#if announcementSaved}
        <p class="text-green-ok text-sm" role="status">{announcementSaved}</p>
      {/if}

      <div class="flex flex-wrap gap-2">
        <Button requiresServer type="submit" disabled={announcementSaving || !announcementComplete}>
          <Save size={16} />
          {announcementSaving ? m.common_saving_label() : m.admin_announcement_publish_button()}
        </Button>
        {#if announcement}
          <Button
            requiresServer
            variant="danger-outline"
            disabled={announcementSaving}
            onclick={() => void retireAnnouncement()}
          >
            <Trash2 size={16} />
            {m.admin_announcement_retire_button()}
          </Button>
        {/if}
      </div>
    </form>

    <LydiaContractPanel />

    <VssSchemePanel />

    <PlatformConfigJournal revision={retentionRevision} />
  {/if}
</div>
