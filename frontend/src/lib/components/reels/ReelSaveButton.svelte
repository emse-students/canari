<script lang="ts">
  /**
   * Saves a reel - any reel being watched, since 2026-10-09 (user), and the member's own before its
   * deletion (C6): into the phone's gallery on the phone
   * apps, as a download elsewhere (`saveReel`).
   *
   * A REFUSED GALLERY ACCESS NAMES ITS REMEDY AND OFFERS IT: the toast says the access is in the
   * phone's settings, and the button becomes the way there (`openAppSettings`) - a message that
   * names a remedy the screen does not offer leaves the member to find it alone.
   */
  import { Download, LoaderCircle, Settings } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import {
    canSaveVideo,
    saveReel,
    type ReelSaveOutcome,
    type SaveableReel,
  } from '$lib/reels/saveReel';
  import { openAppSettings } from '$lib/reels/gallery';
  import { showToast } from '$lib/stores/toast.svelte';
  import { m } from '$lib/paraglide/messages';
  import { isTauriRuntime } from '$lib/utils/openExternal';

  /**
   * `rail`: drawn as the reel rail's plain icon (no disc), the settings remedy as an icon too.
   * `row`: a row of the reel's "..." menu (`ReelMoreMenu`): icon and label on one line, `role="menuitem"`.
   * `onDone`: told when a press ended with nothing left to offer (anything but a refused gallery
   * access, whose remedy button must stay on screen), so the menu holding the row can close.
   * `save`: what the press does INSTEAD of `saveReel` - a live replay has no file to read, its save
   * is built segment by segment (`replaySaveFlow`); the button, its states and its remedy are the same.
   */
  let {
    reel,
    rail = false,
    row = false,
    onDone,
    save: saveOverride,
  }: {
    reel: SaveableReel;
    rail?: boolean;
    row?: boolean;
    onDone?: () => void;
    save?: () => Promise<ReelSaveOutcome | null>;
  } = $props();

  /** One row of the menu: the same box as the post menu's rows (`PostActionsMenu`). */
  const ROW_CLASS =
    'flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-text-main transition-colors outline-none hover:bg-accent/10 hover:text-accent-text focus-visible:ring-accent-icon focus-visible:ring-2 [&>svg]:shrink-0';

  let saving = $state(false);
  let denied = $state(false);

  async function save() {
    saving = true;
    try {
      const outcome = await (saveOverride ? saveOverride() : saveReel(reel));
      console.debug(`[reel-save] ${reel.id}: ${outcome}`);
      if (outcome === 'saved') showToast(m.reels_save_done(), 'info');
      // A desktop app has no download shelf: nothing else says the file was written.
      if (outcome === 'downloaded' && isTauriRuntime())
        showToast(m.common_download_saved(), 'info');
      if (outcome === 'denied') {
        denied = true;
        showToast(m.reels_save_denied(), 'error');
      }
    } catch (err) {
      console.error(`[reel-save] ${reel.id} could not be saved`, err);
      showToast(m.reels_save_error(), 'error');
    } finally {
      saving = false;
    }
    if (!denied) onDone?.();
  }

  async function settings() {
    try {
      await openAppSettings();
      // Back from the settings, the next press asks again.
      denied = false;
      onDone?.();
    } catch (err) {
      console.error('[reel-save] the settings page did not open', err);
      showToast(m.reels_save_error(), 'error');
    }
  }
</script>

<!-- Photos on iOS reads no WebM: no save is offered for such a video (`canSaveVideo`). -->
{#if !canSaveVideo(reel)}
  <!-- nothing -->
{:else if row && denied}
  <Button
    variant="bare"
    role="menuitem"
    class={ROW_CLASS}
    onclick={settings}
    data-reel-open-settings
  >
    <Settings size={16} strokeWidth={2.5} />
    {m.reels_open_settings()}
  </Button>
{:else if row}
  <Button
    variant="bare"
    role="menuitem"
    class="{ROW_CLASS} disabled:opacity-60"
    disabled={saving}
    onclick={save}
    data-reel-save
  >
    {#if saving}
      <LoaderCircle size={16} strokeWidth={2.5} class="animate-spin" />
    {:else}
      <Download size={16} strokeWidth={2.5} />
    {/if}
    {m.reels_save()}
  </Button>
{:else if denied}
  <Button
    variant="bare"
    class={
      rail
        ? 'ui-icon-button focus-visible:ring-accent-icon rounded-full text-white outline-none focus-visible:ring-2'
        : 'focus-visible:ring-accent-icon inline-flex items-center gap-2 rounded-full bg-black/50 px-3 py-2 text-xs font-semibold text-white outline-none hover:bg-black/70 focus-visible:ring-2'
    }
    aria-label={rail ? m.reels_open_settings() : undefined}
    title={rail ? m.reels_open_settings() : undefined}
    onclick={settings}
    data-reel-open-settings
  >
    <Settings
      size={rail ? 26 : 16}
      strokeWidth={rail ? 2 : 2.5}
      class={rail ? 'drop-shadow-md' : ''}
    />
    {#if !rail}{m.reels_open_settings()}{/if}
  </Button>
{:else}
  <Button
    variant="bare"
    class="ui-icon-button focus-visible:ring-accent-icon rounded-full text-white outline-none focus-visible:ring-2 disabled:opacity-60 {rail
      ? ''
      : 'bg-black/40 hover:bg-black/60'}"
    aria-label={m.reels_save()}
    title={m.reels_save()}
    disabled={saving}
    onclick={save}
    data-reel-save
  >
    {#if saving}
      <LoaderCircle size={rail ? 26 : 22} strokeWidth={rail ? 2 : 2.5} class="animate-spin" />
    {:else}
      <Download
        size={rail ? 26 : 22}
        strokeWidth={rail ? 2 : 2.5}
        class={rail ? 'drop-shadow-md' : ''}
      />
    {/if}
  </Button>
{/if}
