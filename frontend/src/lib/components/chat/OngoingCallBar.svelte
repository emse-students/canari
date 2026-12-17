<script lang="ts">
  /**
   * "A GROUP CALL IS UNDER WAY HERE - JOIN": the way into a group call once its ring is behind it.
   *
   * A member who missed or declined the ring, or was admitted after it, had no control to reach a
   * call that goes on (the ring's window is not the call's life). The bar asks the server, when the
   * conversation opens and again whenever this device's own call state changes (a ring that ended
   * unanswered, a call left), whether this member may join one now, and offers it. Never a timer: a
   * call that starts while the conversation is open is offered at the next of those events.
   *
   * The server lists a call as JOINABLE, which is not "occupied": the relay's own count at the join
   * is the proof (`CallService.endIfAnsweredIntoEmptyRoom` ends a room found empty, with a toast).
   */
  import { Phone } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import { globalSession } from '$lib/stores/globalChatSingleton.svelte';
  import { appendLog } from '$lib/utils/sessionLog';
  import type { CallService, CallState, OngoingGroupCall } from '$lib/services/CallService';

  let { groupId }: { groupId: string } = $props();

  const service = $derived(globalSession.callService as CallService | null);
  /** This device's own call state, mirrored from the service's store. */
  let callState = $state<CallState>('idle');
  $effect(() => {
    const svc = service;
    if (!svc) return;
    return svc.callState.subscribe((v) => (callState = v));
  });

  let ongoing = $state<OngoingGroupCall | null>(null);

  // Re-asked on a conversation change and on a change of THIS device's call state: both are events,
  // and the answer is read for the conversation that was on screen when it was asked.
  $effect(() => {
    const svc = service;
    const gid = groupId;
    const state = callState;
    ongoing = null;
    if (!svc || !gid || state !== 'idle') return;
    let live = true;
    void svc.findOngoingGroupCall(gid).then((found) => {
      if (live) ongoing = found;
    });
    return () => {
      live = false;
    };
  });

  function join() {
    if (!service || !ongoing) return;
    appendLog(`[Call] join tapped on the ongoing-call bar call=${ongoing.callId}`);
    const target = ongoing;
    ongoing = null;
    service.joinOngoingGroupCall(groupId, target);
  }
</script>

{#if ongoing}
  <div
    class="bg-accent-tint text-text-main flex items-center gap-3 px-4 py-2"
    data-testid="ongoing-call-bar"
    role="region"
    aria-label={m.call_ongoing_bar_text()}
  >
    <Phone size={18} class="text-accent-icon shrink-0" aria-hidden="true" />
    <span class="min-w-0 flex-1 text-sm font-medium">{m.call_ongoing_bar_text()}</span>
    <button
      type="button"
      class="text-on-accent bg-accent min-h-9 shrink-0 rounded-full px-4 text-sm font-semibold"
      data-testid="ongoing-call-join"
      onclick={join}
    >
      {m.call_ongoing_bar_join()}
    </button>
  </div>
{/if}
