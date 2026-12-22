<script lang="ts">
  /**
   * AN HONEST "NO CANAREELS YET": the CanaReels entry found no live reel to open the viewer on
   * (`ReelsEntryButton`), and the one place a reel is made is one tap away - the camera
   * (`CAMERA_PLACE`), which the feed otherwise reaches only by a swipe.
   */
  import { Camera, Clapperboard } from '@lucide/svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import { resolve } from '$app/paths';
  import { CAMERA_PLACE } from '$lib/navigation/places';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
</script>

<EmptyState
  icon={Clapperboard}
  titleLevel="h3"
  title={m.posts_reels_empty_title()}
  description={m.posts_reels_empty_hint()}
  data-reels-empty
>
  <Button variant="secondary" href={resolve(CAMERA_PLACE.href)}>
    <Camera size={16} />
    {m.posts_reels_empty_camera()}
  </Button>
</EmptyState>
