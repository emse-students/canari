<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import jsQR from 'jsqr';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { PartReader } from '$lib/vss/referent/qrParts';

  /**
   * Reads a code from another referent's screen with this phone's camera. Each frame is decoded on the
   * device; a code shown in parts (`qrParts.ts`) is kept until all of them were read. The camera stops as
   * soon as a code `accept` takes, or when the scanner leaves the screen.
   */
  interface Props {
    /** Gives true when the text is one this step wants: the camera then stops. */
    accept: (text: string) => boolean;
  }

  let { accept }: Props = $props();

  let video = $state<HTMLVideoElement | null>(null);
  let fault = $state<'denied' | 'unavailable' | null>(null);
  let wrong = $state(false);
  let progress = $state<{ done: number; total: number } | null>(null);
  const parts = new PartReader();
  let stream: MediaStream | null = null;
  let frame = 0;
  let stopped = false;
  const canvas = document.createElement('canvas');

  function stop(): void {
    stopped = true;
    cancelAnimationFrame(frame);
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
  }

  async function scan(): Promise<void> {
    if (stopped || !video) return;
    if (video.readyState >= video.HAVE_ENOUGH_DATA && video.videoWidth > 0) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (context) {
        context.drawImage(video, 0, 0);
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        const found = jsQR(image.data, image.width, image.height, {
          inversionAttempts: 'dontInvert',
        });
        if (found?.data) {
          // Awaited before the next frame is asked for, so frames are read one at a time.
          const read = await parts.read(found.data);
          if (stopped) return;
          if (!('text' in read)) {
            progress = read;
            wrong = false;
          } else if (accept(read.text)) {
            Log.d('VSS', 'a code was read');
            stop();
            return;
          } else {
            progress = null;
            wrong = true;
          }
        }
      }
    }
    frame = requestAnimationFrame(scan);
  }

  onMount(async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
    } catch (e) {
      Log.d('VSS', 'the camera did not open', e);
      fault = e instanceof DOMException && e.name === 'NotAllowedError' ? 'denied' : 'unavailable';
      return;
    }
    if (stopped || !video) {
      stop();
      return;
    }
    video.srcObject = stream;
    await video.play().catch((e: unknown) => Log.d('VSS', 'the preview did not start', e));
    frame = requestAnimationFrame(scan);
  });

  onDestroy(stop);
</script>

{#if fault === 'denied'}
  <p class="text-red-err text-sm" role="alert">{m.vss_ref_camera_denied()}</p>
{:else if fault === 'unavailable'}
  <p class="text-red-err text-sm" role="alert">{m.vss_ref_camera_unavailable()}</p>
{:else}
  <!-- svelte-ignore a11y_media_has_caption: a camera preview has no speech to caption -->
  <video
    bind:this={video}
    class="aspect-square w-full rounded-2xl bg-black object-cover"
    playsinline
    muted
  ></video>
  {#if progress}
    <p class="text-text-muted mt-2 text-sm" role="status">
      {m.vss_ref_code_reading({ done: progress.done, total: progress.total })}
    </p>
  {/if}
  {#if wrong}
    <p class="text-amber-warn-text mt-2 text-sm" role="status">{m.vss_ref_code_wrong()}</p>
  {/if}
{/if}
