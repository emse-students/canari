<script lang="ts">
  import { m } from '$lib/paraglide/messages';
  import { nativePick } from '$lib/utils/chat/nativePickState.svelte';
  import VideoPreparationProgress from './VideoPreparationProgress.svelte';

  /**
   * The line a composer shows from the moment the native picker (iOS) is opened until the picked
   * files are ready: "Preparing your selection" while the system copies, then the video's own
   * progress and cancel once it is encoded. See `nativePickState.svelte.ts`.
   */
</script>

{#if nativePick.phase === 'waiting'}
  <div
    class="bg-cn-bg text-cn-dark mb-2 rounded-lg px-3 py-2"
    data-testid="native-pick-waiting"
    aria-live="polite"
  >
    <p class="text-sm font-semibold">{m.native_pick_waiting()}</p>
  </div>
{:else if nativePick.phase === 'preparing'}
  <VideoPreparationProgress fraction={nativePick.fraction} oncancel={() => nativePick.cancel()} />
{/if}
