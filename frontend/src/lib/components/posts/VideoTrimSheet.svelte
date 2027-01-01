<script lang="ts">
  import { Pause, Play } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import type { MediaService } from '$lib/media';
  import Modal from '$lib/components/shared/Modal.svelte';
  import { maxVideoMinutes, trimQualityFor } from '$lib/video/videoDurationLimit';
  import {
    formatClock,
    getVideoTrim,
    isWholeVideo,
    keyTarget,
    MIN_TRIM_SECONDS,
    moveHandle,
    rangeSeconds,
    setVideoTrim,
    type VideoRange,
  } from '$lib/video/videoTrim';

  /**
   * THE TRIM SHEET of a picked video (post composer and editor): a preview, a timeline with two
   * handles and the length that is kept. Offered from the lower-quality warning and as a plain
   * action on every picked video (`MediaTrimChip`).
   *
   * The range is only REMEMBERED (`setVideoTrim`): the encoder cuts and compresses it in its one pass
   * when the post is published (`PrepareVideoOptions.range`). Each handle is an ARIA slider, so the
   * whole thing works from the keyboard (`keyTarget`) as well as by drag.
   */
  interface Props {
    file: File;
    /** Asked once for the plaintext ceiling the clip must fit (`/media/limits`); none known = no quality note. */
    media: Pick<MediaService, 'uploadLimits'>;
    /** Closed, whether the range was kept or not. */
    onClose: () => void;
    /** The range was kept or cleared: the caller redraws what shows it. */
    onApplied?: () => void;
  }

  let { file, media, onClose, onApplied }: Props = $props();

  let maxBytes = $state<number | null>(null);
  $effect(() => {
    void media.uploadLimits().then((limits) => {
      maxBytes = limits?.maxPlaintextBytes ?? null;
      if (!limits) console.warn('[VIDEO-TRIM] no upload ceiling: the sheet gives no quality note');
    });
  });

  let video = $state<HTMLVideoElement | null>(null);
  /** The preview holds its first frame; until then it is transparent (no engine play glyph). */
  let videoReady = $state(false);
  let track = $state<HTMLDivElement | null>(null);
  let total = $state(0);
  let width = $state<number | null>(null);
  let height = $state<number | null>(null);
  let unreadable = $state(false);
  let playing = $state(false);
  let range = $state<VideoRange>({ startSeconds: 0, endSeconds: 0 });
  let src = $state('');

  $effect(() => {
    const url = URL.createObjectURL(file);
    // `#t=0.1`: an engine that stops at `loadedmetadata` (iOS in Low Power) decodes no frame without a
    // seek, and the preview is transparent until its first frame.
    src = `${url}#t=0.1`;
    return () => URL.revokeObjectURL(url);
  });

  const ready = $derived(total > 0);
  const kept = $derived(rangeSeconds(range));
  const quality = $derived(
    ready && maxBytes !== null
      ? trimQualityFor({ width, height, durationSeconds: kept }, maxBytes)
      : null
  );
  const startPct = $derived(ready ? (range.startSeconds / total) * 100 : 0);
  const endPct = $derived(ready ? (range.endSeconds / total) * 100 : 100);

  function onMetadata() {
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) {
      console.warn(`[VIDEO-TRIM] ${file.name}: no readable duration, the sheet cannot trim it`);
      unreadable = true;
      return;
    }
    total = video.duration;
    width = video.videoWidth > 0 ? video.videoWidth : null;
    height = video.videoHeight > 0 ? video.videoHeight : null;
    const earlier = getVideoTrim(file);
    const restored = earlier
      ? {
          startSeconds: Math.min(earlier.startSeconds, total),
          endSeconds: Math.min(earlier.endSeconds, total),
        }
      : null;
    const fits =
      restored !== null &&
      restored.startSeconds + Math.min(MIN_TRIM_SECONDS, total) <= restored.endSeconds;
    if (restored && !fits) {
      console.warn(
        `[VIDEO-TRIM] ${file.name}: the remembered range no longer fits, full range used`
      );
    }
    range = restored && fits ? restored : { startSeconds: 0, endSeconds: total };
    console.debug(`[VIDEO-TRIM] ${file.name}: sheet open, ${total.toFixed(2)} s`);
  }

  function moveTo(handle: 'start' | 'end', seconds: number) {
    range = moveHandle(range, handle, seconds, total);
    if (video) video.currentTime = handle === 'start' ? range.startSeconds : range.endSeconds;
    stopPreview();
  }

  function stopPreview() {
    if (playing) video?.pause();
    playing = false;
  }

  function onKey(e: KeyboardEvent, handle: 'start' | 'end') {
    const current = handle === 'start' ? range.startSeconds : range.endSeconds;
    const target = keyTarget(e.key, e.shiftKey, current, total);
    if (target === null) return;
    e.preventDefault();
    moveTo(handle, target);
  }

  /** Seconds under a pointer, from the track's own box. */
  function secondsAt(clientX: number): number {
    if (!track) return 0;
    const box = track.getBoundingClientRect();
    if (box.width <= 0) return 0;
    return ((clientX - box.left) / box.width) * total;
  }

  function drag(e: PointerEvent, handle: 'start' | 'end') {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture?.(e.pointerId);
    const move = (ev: PointerEvent) => moveTo(handle, secondsAt(ev.clientX));
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  function togglePreview() {
    if (!video) return;
    if (playing) {
      stopPreview();
      return;
    }
    if (video.currentTime < range.startSeconds || video.currentTime >= range.endSeconds - 0.05) {
      video.currentTime = range.startSeconds;
    }
    playing = true;
    void video.play().catch((e: unknown) => {
      console.warn('[VIDEO-TRIM] preview refused to play', e);
      playing = false;
    });
  }

  /** The preview stops at the end handle, never past it. */
  function onTimeUpdate() {
    if (playing && video && video.currentTime >= range.endSeconds) {
      video.pause();
      video.currentTime = range.endSeconds;
      playing = false;
    }
  }

  function apply() {
    stopPreview();
    if (isWholeVideo(range, total)) setVideoTrim(file, null);
    else setVideoTrim(file, range);
    onApplied?.();
    onClose();
  }

  function reset() {
    stopPreview();
    setVideoTrim(file, null);
    onApplied?.();
    onClose();
  }
</script>

<Modal variant="form" open title={m.video_trim_title()} {onClose}>
  <div class="space-y-4" data-testid="video-trim-sheet">
    <video
      bind:this={video}
      {src}
      muted
      playsinline
      preload="metadata"
      aria-label={m.video_trim_preview_alt()}
      class="bg-cn-surface-alt max-h-64 w-full rounded-lg object-contain {videoReady
        ? ''
        : 'opacity-0'}"
      onloadstart={() => (videoReady = false)}
      onloadeddata={() => (videoReady = true)}
      onloadedmetadata={onMetadata}
      onerror={() => {
        console.warn(`[VIDEO-TRIM] ${file.name}: the preview cannot read it`);
        unreadable = true;
      }}
      ontimeupdate={onTimeUpdate}
    ></video>

    {#if unreadable}
      <p class="text-red-err text-sm" role="alert">{m.video_trim_unreadable()}</p>
    {:else}
      <div class="flex items-center gap-3">
        <Button
          variant="secondary"
          size="compact"
          type="button"
          disabled={!ready}
          aria-label={playing ? m.video_trim_pause() : m.video_trim_play()}
          onclick={togglePreview}
        >
          {#if playing}<Pause size={16} />{:else}<Play size={16} />{/if}
        </Button>
        <p class="text-text-main text-sm font-semibold" data-testid="video-trim-duration">
          {m.video_trim_duration({ kept: formatClock(kept), total: formatClock(total) })}
        </p>
      </div>

      <div class="px-3 pt-2 pb-6">
        <div
          bind:this={track}
          class="bg-cn-surface-alt relative h-2 rounded-full"
          data-testid="video-trim-track"
        >
          <div
            class="bg-accent absolute inset-y-0 rounded-full"
            style="left: {startPct}%; right: {100 - endPct}%"
          ></div>
          {#each
            [
              {
                handle: 'start',
                pct: startPct,
                label: m.video_trim_start_handle(),
                now: range.startSeconds,
                min: 0,
                max: range.endSeconds,
              },
              {
                handle: 'end',
                pct: endPct,
                label: m.video_trim_end_handle(),
                now: range.endSeconds,
                min: range.startSeconds,
                max: total,
              },
            ] as h (h.handle)
          }
            <div
              role="slider"
              tabindex="0"
              aria-label={h.label}
              aria-orientation="horizontal"
              aria-valuemin={h.min}
              aria-valuemax={h.max}
              aria-valuenow={Math.round(h.now * 100) / 100}
              aria-valuetext={formatClock(h.now)}
              data-trim-handle={h.handle}
              class="bg-accent border-cn-surface focus-visible:ring-accent-icon absolute top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 touch-none rounded-full border-2 outline-none before:absolute before:-inset-2.5 before:content-[''] focus-visible:ring-2"
              style="left: {h.pct}%"
              onkeydown={(e) => onKey(e, h.handle as 'start' | 'end')}
              onpointerdown={(e) => drag(e, h.handle as 'start' | 'end')}
            ></div>
          {/each}
        </div>
      </div>
      <p class="text-text-muted text-xs">{m.video_trim_hint()}</p>

      {#if quality?.tooLong && maxBytes !== null}
        <p class="text-red-err text-sm" role="alert" data-testid="video-trim-too-long">
          {m.video_pick_too_long({ minutes: maxVideoMinutes(maxBytes) })}
        </p>
      {:else if quality?.reducedShortSide != null}
        <p class="text-amber-warn-text text-sm" role="status" data-testid="video-trim-reduced">
          {m.video_trim_quality_reduced({ resolution: quality.reducedShortSide })}
        </p>
      {:else if quality}
        <p class="text-text-muted text-sm" role="status" data-testid="video-trim-full">
          {m.video_trim_quality_full()}
        </p>
      {/if}
    {/if}
  </div>

  {#snippet footer()}
    <div class="flex justify-end gap-2">
      <Button variant="secondary" type="button" onclick={reset} disabled={unreadable}>
        {m.video_trim_reset()}
      </Button>
      <Button
        variant="primary"
        type="button"
        onclick={apply}
        disabled={!ready || unreadable || quality?.tooLong === true}
      >
        {m.video_trim_apply()}
      </Button>
    </div>
  {/snippet}
</Modal>
