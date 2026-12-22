<script lang="ts">
  import { onMount } from 'svelte';
  import { Images } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import {
    acceptGalleryInvitation,
    declineGalleryInvitation,
    fetchGalleryInvitation,
  } from '$lib/notifications/galleryInvitation';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  /**
   * THE ONE-TIME INVITATION TO "Nouvelles photos de MiGallery" (docs/wiki/migallery-notices.md).
   *
   * A quiet card at the top of the notification list, drawn only when the server says photos wait on
   * MiGallery for this account while the notice is off, and never again once answered. No badge, no
   * push, no modal: the person finds it where they look for what happened. Two answers, both final
   * and equally easy. A failed read draws nothing; a failed answer keeps the card and says so.
   */
  let shown = $state(false);
  let busy = $state(false);
  let failed = $state(false);

  onMount(() => {
    fetchGalleryInvitation()
      .then((invite) => {
        shown = invite;
        Log.d('galleryInvitation', `card shown: ${invite}`);
      })
      .catch((e: unknown) =>
        Log.d('galleryInvitation', `status read failed - no card: ${String(e)}`)
      );
  });

  /** Runs one answer; the card leaves only when the server holds it. */
  async function answer(work: () => Promise<boolean>) {
    busy = true;
    failed = false;
    try {
      if (!(await work())) {
        failed = true;
        return;
      }
      shown = false;
    } catch (e: unknown) {
      Log.w('galleryInvitation', `answer failed - the card stays: ${String(e)}`);
      failed = true;
    } finally {
      busy = false;
    }
  }
</script>

{#if shown}
  <div
    class="border-cn-border bg-cn-surface mb-3 flex items-start gap-3 rounded-xl border px-4 py-3"
    data-gallery-invitation
  >
    <Images size={20} strokeWidth={2.5} class="text-accent-text mt-0.5 shrink-0" />
    <div class="min-w-0 flex-1">
      <p class="text-text-main text-sm font-semibold">{m.gallery_invite_title()}</p>
      <p class="text-text-muted mt-0.5 text-sm leading-snug">{m.gallery_invite_body()}</p>
      {#if failed}
        <p class="text-red-err mt-1 text-sm" role="alert">{m.gallery_invite_error()}</p>
      {/if}
      <div class="mt-2 flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          disabled={busy}
          data-gallery-invitation-accept
          onclick={() => answer(acceptGalleryInvitation)}
        >
          {m.gallery_invite_accept()}
        </Button>
        <Button
          variant="soft"
          disabled={busy}
          data-gallery-invitation-decline
          onclick={() => answer(declineGalleryInvitation)}
        >
          {m.gallery_invite_decline()}
        </Button>
      </div>
    </div>
  </div>
{/if}
