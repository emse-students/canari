<script lang="ts">
  import { Captions, X } from '@lucide/svelte';
  import { onMount } from 'svelte';
  import { isTauriRuntime } from '$lib/utils/tauriRuntime';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { TRANSCRIPTION_TOTAL_BYTES } from '$lib/transcription/assets';
  import { formatFileSize } from '$lib/utils/fileSize';
  import {
    failureMessage,
    VoiceTranscription,
    type TranscriptionDeps,
  } from '$lib/transcription/voiceTranscription.svelte';
  import {
    nativeTranscriptionAvailable,
    nativeTranscriptionDeps,
    productionTranscriptionDeps,
    voiceTranscriptionAvailable,
  } from '$lib/transcription/voiceTranscriptionDeps';

  interface Props {
    /** The message the note belongs to: its transcript is kept under it, and goes when it goes. */
    conversationId: string;
    messageId: string;
    /** The decrypted note (a blob URL) the transcription reads. */
    src: string;
    /** A test's own wiring; production builds it from the page. */
    deps?: TranscriptionDeps;
  }

  let { conversationId, messageId, src, deps }: Props = $props();

  // The flow belongs to one note for as long as the block lives; a new note is a new block.
  // svelte-ignore state_referenced_locally
  const native = !deps && isTauriRuntime();
  // svelte-ignore state_referenced_locally
  const flow = new VoiceTranscription(
    { conversationId, messageId },
    deps ?? (native ? nativeTranscriptionDeps(() => src) : productionTranscriptionDeps(() => src))
  );
  /** On a phone the platform says whether it can transcribe offline; the web build knows at once. */
  let nativeReady = $state(false);
  onMount(() => {
    void flow.load();
    if (native) {
      void nativeTranscriptionAvailable().then((ok) => {
        console.debug('[transcription] the system recogniser is', ok ? 'available' : 'absent');
        nativeReady = ok;
      });
    }
    // A block leaving the screen ends what it started: the worker dies with the signal.
    return () => flow.cancel();
  });

  const percent = $derived(Math.max(0, Math.min(100, Math.round(flow.fraction * 100))));
  const progressLabel = $derived(
    flow.phase === 'downloading'
      ? m.voice_transcribe_downloading({ percent: String(percent) })
      : flow.phase === 'loading'
        ? m.voice_transcribe_loading()
        : native
          ? m.voice_transcribe_running_unknown()
          : m.voice_transcribe_running({ percent: String(percent) })
  );
</script>

{#if deps || (native ? nativeReady : voiceTranscriptionAvailable())}
  <div class="mt-1.5 min-w-0 text-xs" data-testid="voice-transcript">
    {#if flow.busy}
      <div
        class="flex items-center gap-3 rounded-lg border border-black/5 bg-black/5 px-3 py-2 dark:border-white/10 dark:bg-white/10"
      >
        <div class="min-w-0 flex-1">
          <p class="font-semibold" aria-live="polite">{progressLabel}</p>
          <div
            class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-black/10 dark:bg-white/20"
            role="progressbar"
            aria-label={progressLabel}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <div
              class="bg-accent h-full rounded-full {flow.phase === 'transcribing' && percent === 0
                ? 'animate-pulse'
                : ''}"
              style:width="{flow.phase === 'transcribing' && percent === 0 ? 100 : percent}%"
            ></div>
          </div>
          {#if flow.partial}
            <p
              class="mt-1.5 text-sm leading-relaxed wrap-break-word whitespace-pre-wrap select-text"
              data-testid="voice-transcript-partial"
            >
              {flow.partial}
            </p>
          {/if}
        </div>
        <Button
          variant="ghost"
          icon
          size="compact"
          onclick={(e) => {
            e.stopPropagation();
            flow.cancel();
          }}
          aria-label={m.voice_transcribe_cancel()}
          title={m.voice_transcribe_cancel()}
          class="shrink-0"
        >
          <X size={18} strokeWidth={2.5} />
        </Button>
      </div>
    {:else if flow.phase === 'done' && flow.text !== null}
      <Button
        variant="bare"
        onclick={(e) => {
          e.stopPropagation();
          flow.toggleShown();
        }}
        aria-expanded={flow.shown}
        class="inline-flex items-center gap-1.5 rounded-full px-2 py-1 font-bold opacity-70 transition-opacity outline-none hover:opacity-100 focus-visible:ring-2 focus-visible:ring-current"
      >
        <Captions size={14} strokeWidth={2.5} />
        {flow.shown ? m.voice_transcribe_hide() : m.voice_transcribe_show()}
      </Button>
      {#if flow.shown}
        <div
          class="mt-1 rounded-lg border border-black/5 bg-black/5 px-3 py-2 dark:border-white/10 dark:bg-white/10"
        >
          <p class="text-sm leading-relaxed wrap-break-word whitespace-pre-wrap select-text">
            {flow.text}
          </p>
          <p class="mt-1.5 opacity-70">{m.voice_transcribe_disclaimer()}</p>
          <Button
            variant="bare"
            onclick={(e) => {
              e.stopPropagation();
              void flow.start(flow.otherLanguage);
            }}
            class="mt-1 mr-3 font-bold underline opacity-70 hover:opacity-100"
          >
            {flow.otherLanguage === 'en'
              ? m.voice_transcribe_redo_en()
              : m.voice_transcribe_redo_fr()}
          </Button>
          {#if flow.kitOnDevice}
            <Button
              variant="bare"
              onclick={(e) => {
                e.stopPropagation();
                void flow.removeModel();
              }}
              class="mt-1 font-bold underline opacity-70 hover:opacity-100"
            >
              {m.voice_transcribe_remove_model({ size: formatFileSize(TRANSCRIPTION_TOTAL_BYTES) })}
            </Button>
          {/if}
        </div>
      {/if}
    {:else}
      <Button
        variant="bare"
        onclick={(e) => {
          e.stopPropagation();
          void flow.start();
        }}
        title={m.voice_transcribe_action_title()}
        class="inline-flex items-center gap-1.5 rounded-full px-2 py-1 font-bold opacity-70 transition-opacity outline-none hover:opacity-100 focus-visible:ring-2 focus-visible:ring-current"
      >
        <Captions size={14} strokeWidth={2.5} />
        {flow.phase === 'failed' ? m.voice_transcribe_retry() : m.voice_transcribe_action()}
      </Button>
      {#if flow.phase === 'failed' && flow.failure}
        <p class="mt-1 opacity-90" role="alert">{failureMessage(flow.failure)}</p>
      {/if}
    {/if}
  </div>
{/if}
