<script lang="ts">
  import PlatformSection from './PlatformSection.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import RetentionAppliedNotice from '$lib/components/admin/RetentionAppliedNotice.svelte';
  import { m } from '$lib/paraglide/messages';
  import { PLATFORM_OWNED_FIELDS } from '$lib/admin/platformConfig';
  import { platformConfigState } from '$lib/admin/platformConfig.svelte';
  import { MEDIA_MAX_MB_BOUNDS } from '$lib/admin/mediaMaxMb';
  import { RETENTION_ADMIN_SETTINGS, type RetentionAdminKey } from '$lib/legal/retention';

  /** What the app keeps: the largest file and the retention days (there is no notification-detail switch: every push is a wake). */
  let { title }: { title: string } = $props();

  /** One label per retention setting, typed so a new setting cannot reach the form unlabelled. */
  const RETENTION_LABELS: Record<RetentionAdminKey, () => string> = {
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
</script>

<PlatformSection {title} owned={PLATFORM_OWNED_FIELDS.data}>
  {#snippet children(d)}
    <fieldset class="space-y-3">
      <legend class="text-text-main flex items-center gap-1 text-sm font-bold">
        {m.admin_platform_media_max_title()}
        <InfoTip
          label={m.admin_platform_media_max_title()}
          text={m.admin_platform_media_max_hint()}
        />
      </legend>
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
          bind:value={d.mediaMaxMb}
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
      <legend class="text-text-main flex items-center gap-1 text-sm font-bold">
        {m.admin_platform_retention_title()}
        <InfoTip
          label={m.admin_platform_retention_title()}
          text={m.admin_platform_retention_hint()}
        />
      </legend>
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
            bind:value={d[setting.key]}
          />
          <p class="text-text-muted text-xs">
            {m.admin_platform_retention_bounds({ min: setting.minDays, max: setting.maxDays })}
          </p>
        </div>
      {/each}
      {#if platformConfigState.revision > 0}
        <RetentionAppliedNotice revision={platformConfigState.revision} />
      {/if}
    </fieldset>
  {/snippet}
</PlatformSection>
