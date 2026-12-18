<script lang="ts">
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { renderQrCanvas } from '$lib/utils/qrCode';

  /**
   * A code another referent's phone scans, face to face. Drawn on this device from `text`: nothing of it
   * goes to a server, which is the point (docs/wiki/protocols/vss-referent-devices.md, "Cooptation is face to
   * face").
   */
  interface Props {
    text: string;
    /** What the plate under the code says. */
    title: string;
  }

  let { text, title }: Props = $props();

  let src = $state<string | null>(null);
  let failed = $state(false);

  $effect(() => {
    const wanted = text;
    let current = true;
    src = null;
    failed = false;
    renderQrCanvas(wanted, { title }, 640)
      .then((canvas) => {
        if (current) src = canvas.toDataURL('image/png');
      })
      .catch((e: unknown) => {
        Log.d('VSS', 'the code could not be drawn', e);
        if (current) failed = true;
      });
    return () => {
      current = false;
    };
  });
</script>

{#if failed}
  <p class="text-red-err text-sm" role="alert">{m.vss_ref_code_failed()}</p>
{:else if src}
  <img {src} alt={title} class="mx-auto w-full max-w-xs rounded-2xl" />
{:else}
  <p class="text-text-muted py-8 text-center text-sm" role="status">{m.common_loading()}</p>
{/if}
