<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  /**
   * THE CALL, MINIMISED: a slim bar at the top of the app while the rest of it stays usable -
   * "Bob - 02:13", a tap returns to the full screen, and mute and hang-up are on the bar itself.
   *
   * It is a ROW OF THE ROOT LAYOUT'S BANNER COLUMN, in flow, so it pushes the page down rather than
   * painting over its header, and the column publishes its height (`--app-banner-height`) to every
   * fixed card that follows the top of the content. That is also why its controls cannot end up
   * under anything native: on iOS the tab bar and the conversation's glass pieces are native views
   * drawn ABOVE the WebView at the web layout's rects, and the old bottom-right card sat exactly
   * under the tab bar with its hang-up unreachable (CALL-IOS-HANGUP). Nothing native is drawn above
   * the content's top edge, and the glass pieces follow their web twins down when this row appears.
   *
   * It decides for itself whether to render, like its neighbours: only while a call is up AND
   * minimised (`callView`). The full screen, with the call's one audio sink, is `CallOverlay`.
   *
   * A VIDEO CALL MINIMISED keeps its camera on (as on every phone), so the bar carries the camera
   * button in BOTH states (owner, 2026-11-08: it used to vanish once the camera was off, leaving
   * full screen as the only way back) - the user browsing the app can cut it and restore it without
   * going back - and a
   * thumbnail of the peer's picture when there is one, muted like every `<video>` of a call; the
   * peer's avatar in its place until that picture has a frame (`utils/callVideoElement.ts`).
   */
  import { Mic, MicOff, Phone, PhoneOff, Video, VideoOff } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import { globalConvs, globalSession } from '$lib/stores/globalChatSingleton.svelte';
  import { currentUserId } from '$lib/stores/user';
  import { callView } from '$lib/stores/callView.svelte';
  import { useCallModel } from '$lib/composables/useCallModel.svelte';
  import { callMicNotice, callStatusText } from '$lib/utils/callStatusText';
  import { resolveCallPeers } from '$lib/utils/chat/callPeers';
  import { getUserDisplayNameSync } from '$lib/utils/users/displayName';
  import { appendLog } from '$lib/utils/sessionLog';
  import { callVideoAvailable } from '$lib/utils/callsAvailability';
  import { serverCallsMode } from '$lib/stores/appVersionCheck.svelte';
  import { bindCallVideo } from '$lib/utils/callVideoElement';
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import type { CallService } from '$lib/services/CallService';

  const service = $derived(globalSession.callService as CallService | null);
  const call = useCallModel(() => service);

  const visible = $derived(!!service && call.callState !== 'idle' && !callView.showsFullScreen);
  const isIncoming = $derived(call.callState === 'incoming');

  const peer = $derived.by(() => {
    if (!visible || !service) return null;
    const peers = resolveCallPeers({
      userId: globalSession.userId || currentUserId() || '',
      callGroupId: service.currentGroupId,
      conversations: globalConvs.conversations.values(),
      incomingCallerId: service.incomingCallerId,
      nameOf: getUserDisplayNameSync,
    });
    return peers[0] ?? null;
  });
  const peerName = $derived(visible ? peer?.displayName || m.call_label() : '');
  const statusText = $derived(
    callStatusText(call.kind, call.duration, peer?.displayName, call.connectingWaitsFor)
  );
  /** An OS holding a microphone, either side, in place of the timer while it lasts. */
  const micNotice = $derived(
    callMicNotice(call.kind, call.localMicSuspended, call.peerMicSuspended, peerName)
  );

  // THE BAR IS NEVER UNDER A LAYER (CALL-BAR-COVERED, Mi 9T and iPhone, 2026-10-19): with the
  // new-post composer or its camera open, the bar sat under that layer and its hang-up could not be
  // reached. `data-call-bar` lifts the banner column to `--z-call` and pushes every covering
  // surface's top inset below it (app.css, "A MINIMISED CALL IS ABOVE EVERY LAYER").
  $effect(() => {
    const root = document.documentElement;
    root.toggleAttribute('data-call-bar', visible);
    if (visible) appendLog('[Call] top bar up - above every covering layer');
    return () => root.removeAttribute('data-call-bar');
  });

  function expand() {
    appendLog('[Call] banner tapped - back to the full screen');
    callView.expand();
  }

  function hangUp() {
    appendLog(`[Call] ${isIncoming ? 'declined' : 'hung up'} from the top banner`);
    service?.endCall();
  }

  // The peer's thumbnail, bound to its TRACK (the full screen's element is gone while minimised).
  // The peer's avatar shows until the element has a FRAME to paint: a track unmuted by packets that
  // never decode drew a black square here (production, 2026-11-07) - `bindCallVideo`, the rule the
  // full screen uses too.
  let thumb: HTMLVideoElement | undefined = $state();
  let thumbFrame = $state(false);
  $effect(() => {
    const el = thumb;
    const track = call.remoteVideoTrack;
    thumbFrame = false;
    if (!el || !track) return;
    return bindCallVideo(el, track, 'bar thumbnail', () => (thumbFrame = true));
  });

  /** The full screen's own handler (`toggleVideo`): off and back on share one path. */
  function toggleCamera() {
    appendLog(`[Call] camera ${call.isVideoOff ? 'turned on' : 'turned off'} from the top banner`);
    void service?.toggleVideo();
  }

  function accept() {
    if (!service) return;
    appendLog('[Call] accepted from the top banner');
    callView.expand();
    void service.acceptCall(service.currentGroupId ?? '', service.currentCallId ?? '');
  }
</script>

{#if visible}
  <div
    class="flex items-center gap-1 px-2 py-1 text-white {call.callState === 'ended'
      ? 'bg-neutral-700'
      : 'bg-emerald-700'}"
    data-testid="call-banner"
    data-app-banner
    role="region"
    aria-label={m.call_banner_region_label()}
  >
    <Button
      variant="bare"
      type="button"
      class="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left hover:bg-white/10"
      aria-label={m.call_banner_return_label({ name: peerName })}
      onclick={expand}
    >
      {#if call.remoteVideoTrack && call.callState !== 'ended'}
        <!-- The element plays from the start (it must, to receive a frame) but stays transparent over
             the peer's avatar until its first frame: never a black square for a picture that does
             not decode. -->
        <span class="relative size-9 shrink-0 overflow-hidden rounded-lg" aria-hidden="true">
          {#if !thumbFrame && peer}
            <Avatar userId={peer.userId} fill shape="soft" fallbackLabel={peer.displayName} />
          {/if}
          <video
            bind:this={thumb}
            autoplay
            playsinline
            muted
            data-testid="call-banner-video"
            data-first-frame={thumbFrame}
            class="absolute inset-0 h-full w-full object-cover {thumbFrame
              ? 'bg-black'
              : 'opacity-0'}"
          ></video>
        </span>
      {/if}
      <span class="relative flex size-2.5 shrink-0" aria-hidden="true">
        {#if call.kind !== 'live' && call.kind !== 'ended'}
          <span class="absolute inset-0 rounded-full bg-white/70 motion-safe:animate-ping"></span>
        {/if}
        <span class="relative size-2.5 rounded-full bg-white"></span>
      </span>
      <span class="text-fade min-w-0 text-sm font-semibold">{peerName}</span>
      <span class="shrink-0 text-sm text-white/85" aria-hidden="true">·</span>
      <span
        class="text-sm text-white/85 tabular-nums {micNotice ? 'text-fade min-w-0' : 'shrink-0'}"
        data-testid="call-banner-status"
      >
        {callView.audioBlocked ? m.call_tap_to_hear() : (micNotice ?? statusText)}
      </span>
      <span class="ml-auto hidden shrink-0 text-xs text-white/75 sm:inline">
        {m.call_banner_return_hint()}
      </span>
    </Button>
    {#if isIncoming}
      <Button
        variant="bare"
        type="button"
        class="ui-icon-button shrink-0 rounded-full bg-red-500 text-white hover:bg-red-400"
        aria-label={m.call_decline_incoming_label()}
        onclick={hangUp}
      >
        <PhoneOff size={20} />
      </Button>
      <Button
        variant="bare"
        type="button"
        class="ui-icon-button shrink-0 rounded-full bg-white text-emerald-700 hover:bg-white/90"
        aria-label={m.call_accept_incoming_label()}
        onclick={accept}
      >
        <Phone size={20} class="fill-current" />
      </Button>
    {:else if call.callState !== 'ended'}
      <!-- Same gate as the full screen: the switch gates turning the camera ON, never OFF. -->
      {#if callVideoAvailable(serverCallsMode()) || !call.isVideoOff}
        <Button
          variant="bare"
          type="button"
          class="ui-icon-button shrink-0 rounded-full {call.isVideoOff
            ? 'text-white hover:bg-white/15'
            : 'text-cn-ink bg-white hover:bg-white/90'}"
          aria-label={call.isVideoOff
            ? m.call_enable_camera_label()
            : m.call_disable_camera_label()}
          aria-pressed={!call.isVideoOff}
          data-testid="call-banner-camera"
          onclick={toggleCamera}
        >
          {#if call.isVideoOff}<VideoOff size={20} />{:else}<Video size={20} />{/if}
        </Button>
      {/if}
      <Button
        variant="bare"
        type="button"
        class="ui-icon-button shrink-0 rounded-full {call.micShownMuted
          ? 'bg-white text-emerald-700'
          : 'text-white hover:bg-white/15'}"
        aria-label={call.micShownMuted ? m.call_unmute_label() : m.call_mute_label()}
        aria-pressed={call.micShownMuted}
        data-testid="call-banner-mute"
        onclick={() => service?.muteButtonTap()}
      >
        {#if call.micShownMuted}<MicOff size={20} />{:else}<Mic size={20} />{/if}
      </Button>
      <Button
        variant="bare"
        type="button"
        class="ui-icon-button shrink-0 rounded-full bg-red-500 text-white hover:bg-red-400"
        aria-label={m.call_hang_up_label()}
        onclick={hangUp}
      >
        <PhoneOff size={20} />
      </Button>
    {/if}
  </div>
{/if}
