<script lang="ts">
  import { onMount } from 'svelte';
  import { Trash2, LoaderCircle } from '@lucide/svelte';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { getDeviceStorageUsage, clearMediaCache } from '$lib/utils/deviceStorage';
  import { formatFileSize } from '$lib/utils/fileSize';
  import type { DeviceStorageUsage } from '$lib/utils/deviceStorage';
  import { m } from '$lib/paraglide/messages';
  import Select from '$lib/components/ui/Select.svelte';
  import {
    MEDIA_CACHE_CAP_CHOICES,
    readMediaCacheCap,
    writeMediaCacheCap,
  } from '$lib/utils/mediaCacheCap';
  import { enforceMediaCacheCap } from '$lib/utils/mediaCacheLedger';

  // WP-DEVICESTORAGE-1: shows how much local storage Canari is using, and lets the user
  // reclaim the media cache. Never offers to touch messages or the MLS encryption state -
  // only the re-fetchable Cache Storage buckets are ever cleared here.
  let usage: DeviceStorageUsage | null = $state(null);
  let loading = $state(true);
  let clearing = $state(false);
  let cap = $state(readMediaCacheCap());

  const CAP_LABELS: Record<string, () => string> = {
    [String(250 * 1024 * 1024)]: () => m.settings_storage_cap_250mb(),
    [String(500 * 1024 * 1024)]: () => m.settings_storage_cap_500mb(),
    [String(1024 * 1024 * 1024)]: () => m.settings_storage_cap_1gb(),
    unlimited: () => m.settings_storage_cap_unlimited(),
  };

  /** The option value of a cap: its byte count, or `unlimited`. */
  function capId(choice: number | null): string {
    return choice === null ? 'unlimited' : String(choice);
  }

  /** Stores the member's pick, then brings the cache under it now rather than at the next download. */
  async function handleCapChange(value: string) {
    cap = value === 'unlimited' ? null : Number(value);
    writeMediaCacheCap(cap);
    await enforceMediaCacheCap();
    await loadUsage();
  }

  async function loadUsage() {
    loading = true;
    try {
      usage = await getDeviceStorageUsage();
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void loadUsage();
  });

  async function handleClearCache() {
    const confirmed = await showConfirm(m.settings_storage_clear_confirm(), {
      confirmLabel: m.settings_storage_clear_cache_button(),
    });
    if (!confirmed) return;
    clearing = true;
    try {
      await clearMediaCache();
      await loadUsage();
    } finally {
      clearing = false;
    }
  }
</script>

<div
  class="border-cn-border animate-in fade-in slide-in-from-bottom-4 rounded-2xl border bg-(--cn-surface) p-6 shadow-sm delay-300 duration-500 md:p-8"
  style="animation-fill-mode: backwards;"
>
  <h2 class="sr-only">{m.settings_storage_heading()}</h2>
  <p class="text-text-muted mb-6 text-xs leading-relaxed font-medium">
    {m.settings_storage_desc()}
  </p>

  {#if loading}
    <div class="text-text-muted flex items-center gap-2 text-sm">
      <LoaderCircle size={16} class="animate-spin" />
      {m.settings_storage_measuring()}
    </div>
  {:else if usage}
    <div class="space-y-3">
      <div class="flex items-center justify-between text-sm">
        <span class="text-text-muted">{m.settings_storage_media_cache_label()}</span>
        <span class="text-text-main font-bold">
          {cap === null
            ? formatFileSize(usage.mediaCacheBytes)
            : m.settings_storage_media_cache_of_cap({
                used: formatFileSize(usage.mediaCacheBytes),
                cap: formatFileSize(cap),
              })}
        </span>
      </div>
      <div class="flex items-center justify-between text-sm">
        <span class="text-text-muted">{m.settings_storage_messages_label()}</span>
        <span class="text-text-main font-bold">{formatFileSize(usage.messagesBytes)}</span>
      </div>
      {#if usage.encryptionStateBytes !== null}
        <div class="flex items-center justify-between text-sm">
          <span class="text-text-muted">{m.settings_storage_encryption_label()}</span>
          <span class="text-text-main font-bold">{formatFileSize(usage.encryptionStateBytes)}</span>
        </div>
      {/if}
      <div class="border-cn-border flex items-center justify-between border-t pt-3 text-sm">
        <span class="text-text-main font-bold">{m.settings_storage_total_label()}</span>
        <span class="text-text-main font-bold">{formatFileSize(usage.totalBytes)}</span>
      </div>
    </div>

    <Select
      class="mt-6"
      label={m.settings_storage_cap_label()}
      hint={m.settings_storage_cap_desc()}
      value={capId(cap)}
      options={MEDIA_CACHE_CAP_CHOICES.map((choice) => ({
        value: capId(choice),
        label: CAP_LABELS[capId(choice)](),
      }))}
      onValueChange={handleCapChange}
    />

    <button
      type="button"
      onclick={handleClearCache}
      disabled={clearing || usage.mediaCacheBytes === 0}
      class="border-cn-border text-text-main hover:border-accent/40 mt-6 inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-bold transition-all active:scale-95 disabled:opacity-50 sm:ml-[3.75rem]"
    >
      {#if clearing}
        <LoaderCircle size={16} class="animate-spin" />
        {m.settings_storage_clearing()}
      {:else}
        <Trash2 size={16} strokeWidth={2.5} />
        {m.settings_storage_clear_cache_button()}
      {/if}
    </button>
  {/if}
</div>
