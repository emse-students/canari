<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { uploadFailureText } from '$lib/utils/mediaRequestLimits';
  import { Log } from '$lib/utils/Log';
  import type { Component } from 'svelte';
  import SquareImageCropper from '$lib/components/associations/SquareImageCropper.svelte';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { m } from '$lib/paraglide/messages';
  import { apiAssetUrl } from '$lib/utils/apiUrl';

  interface Props {
    iconUrl: string | null;
    fallbackIcon: Component;
    onUpload: (file: File) => Promise<void>;
    onRemove: () => Promise<void>;
  }

  let { iconUrl, fallbackIcon: FallbackIcon, onUpload, onRemove }: Props = $props();

  /**
   * The stored icon path made fetchable from the runtime actually running - same reason as
   * `CardTile`: the backend stores `iconUrl` as the app-relative `/api/media/public/<id>?v=...`,
   * which resolves against the Tauri shell rather than the proxy and silently yields no image. The
   * manage screen needs it as much as the student view: without it a president on mobile sees the
   * icon they just uploaded as missing and re-uploads it.
   */
  const resolvedIconUrl = $derived(iconUrl ? apiAssetUrl(iconUrl) : null);

  let showCropper = $state(false);
  let busy = $state(false);
  let error = $state('');

  async function handleExported(blob: Blob) {
    busy = true;
    error = '';
    try {
      const file = new File([blob], 'icon.png', { type: 'image/png' });
      await onUpload(file);
      showCropper = false;
    } catch (e) {
      Log.d('cardIcon.handleExported failed', e);
      error = uploadFailureText(e, m.card_icon_upload_error());
    } finally {
      busy = false;
    }
  }

  async function handleRemove() {
    if (
      !(await showConfirm(m.card_icon_remove_confirm(), {
        danger: true,
        confirmLabel: m.common_remove_label(),
      }))
    )
      return;
    busy = true;
    error = '';
    try {
      await onRemove();
    } catch (e) {
      Log.d('cardIcon.handleRemove failed', e);
      error = m.card_icon_remove_error();
    } finally {
      busy = false;
    }
  }
</script>

<div class="space-y-2">
  <div class="flex items-center gap-3">
    <div
      class="border-cn-border bg-cn-bg flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border"
    >
      {#if resolvedIconUrl}
        <img src={resolvedIconUrl} alt="" class="h-full w-full object-cover" />
      {:else}
        <FallbackIcon size={22} class="text-text-muted" />
      {/if}
    </div>
    <div class="flex flex-wrap gap-2">
      <Button
        variant="bare"
        type="button"
        onclick={() => (showCropper = !showCropper)}
        disabled={busy}
        class="border-cn-border hover:bg-cn-bg rounded-xl border px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
      >
        {showCropper ? m.card_icon_close_cropper() : m.card_icon_change_button()}
      </Button>
      {#if iconUrl}
        <Button
          variant="bare"
          type="button"
          onclick={handleRemove}
          disabled={busy}
          class="text-red-err hover:bg-red-err/10 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
        >
          {m.card_icon_remove_button()}
        </Button>
      {/if}
    </div>
  </div>

  {#if error}
    <p class="text-red-err text-xs">{error}</p>
  {/if}

  {#if showCropper}
    <SquareImageCropper
      onExport={handleExported}
      onCancel={() => (showCropper = false)}
      outputFormat="png"
    />
  {/if}
</div>
