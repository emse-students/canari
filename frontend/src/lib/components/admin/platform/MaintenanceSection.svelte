<script lang="ts">
  import PlatformSection from './PlatformSection.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import { m } from '$lib/paraglide/messages';
  import { PLATFORM_OWNED_FIELDS } from '$lib/admin/platformConfig';

  /** The emergency pair: close the app to everyone but administrators, or raise the version floor. */
  let { title }: { title: string } = $props();
</script>

<PlatformSection
  {title}
  owned={PLATFORM_OWNED_FIELDS.maintenance}
  journalHref="/admin/platform/journal"
>
  {#snippet children(d)}
    <div class="flex items-center gap-3">
      <label class="flex cursor-pointer items-center gap-3">
        <input
          type="checkbox"
          bind:checked={d.maintenanceEnabled}
          class="border-cn-border text-accent-text focus:ring-accent-icon h-4 w-4 rounded"
        />
        <span class="text-text-main text-sm font-bold">
          {m.admin_platform_maintenance_toggle_label()}
        </span>
      </label>
      <InfoTip
        label={m.admin_platform_maintenance_toggle_label()}
        text={m.admin_platform_maintenance_toggle_desc()}
      />
    </div>

    <div class="space-y-1.5">
      <label for="maintenance-message" class="text-text-main text-sm font-bold">
        {m.admin_platform_message_label()}
      </label>
      <textarea
        id="maintenance-message"
        bind:value={d.maintenanceMessage}
        rows="3"
        maxlength="2000"
        placeholder={m.admin_platform_message_placeholder()}
        class="border-cn-border text-text-main placeholder:text-text-muted w-full rounded-xl border bg-transparent px-3 py-2 text-sm focus:outline-none"
      ></textarea>
    </div>

    <div class="space-y-1.5">
      <div class="flex items-center gap-1">
        <label for="min-client-version" class="text-text-main text-sm font-bold">
          {m.admin_platform_min_version_label()}
        </label>
        <InfoTip
          label={m.admin_platform_min_version_label()}
          text={m.admin_platform_min_version_hint()}
        />
      </div>
      <Input
        id="min-client-version"
        type="text"
        bind:value={d.minClientVersion}
        pattern="^\d+\.\d+\.\d+(-alpha\.(0|[1-9]\d*))?$"
        required
        class="max-w-xs"
        inputClass="font-mono"
      />
    </div>
  {/snippet}
</PlatformSection>
