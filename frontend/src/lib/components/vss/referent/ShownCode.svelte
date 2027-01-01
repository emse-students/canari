<script lang="ts">
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { renderQrCanvas } from '$lib/utils/qrCode';
  import { codeParts } from '$lib/vss/referent/qrParts';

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

  /** How long each part of a long code stays on screen: display only, the reader waits for them all. */
  const PART_MS = 400;

  let images = $state<string[]>([]);
  let shown = $state(0);
  let failed = $state(false);

  $effect(() => {
    const code = text;
    let current = true;
    let turning: ReturnType<typeof setInterval> | undefined;
    images = [];
    shown = 0;
    failed = false;
    codeParts(code)
      .then((wanted) => Promise.all(wanted.map((part) => renderQrCanvas(part, { title }, 640))))
      .then((canvases) => {
        if (!current) return;
        images = canvases.map((canvas) => canvas.toDataURL('image/png'));
        if (images.length > 1) {
          Log.d('VSS', `the code is shown in ${images.length} parts`);
          turning = setInterval(() => (shown = (shown + 1) % images.length), PART_MS);
        }
      })
      .catch((e: unknown) => {
        Log.d('VSS', 'the code could not be drawn', e);
        if (current) failed = true;
      });
    return () => {
      current = false;
      clearInterval(turning);
    };
  });
</script>

{#if failed}
  <p class="text-red-err text-sm" role="alert">{m.vss_ref_code_failed()}</p>
{:else if images.length > 0}
  <img src={images[shown]} alt={title} class="mx-auto w-full max-w-xs rounded-2xl" />
  {#if images.length > 1}
    <p class="text-text-muted mt-2 text-center text-sm">
      {m.vss_ref_code_in_parts({ total: images.length })}
    </p>
  {/if}
{:else}
  <p class="text-text-muted py-8 text-center text-sm" role="status">{m.common_loading()}</p>
{/if}
