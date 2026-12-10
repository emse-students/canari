import { connectivity } from '$lib/stores/connectivity.svelte';
import { Log } from '$lib/utils/Log';

/**
 * THE ONE QUESTION behind every action that cannot be queued: "may this control be offered right
 * now?". A payment needs the processor's live answer, a booking or a seat is granted by the server,
 * an admin acts on the server's current view, a call needs a live peer and adding a group member
 * needs a server-ordered commit - so offline they say so BEFORE the tap instead of failing after it
 * (owner decision 12 of 2026-11-30, docs/wiki/offline.md).
 *
 * It reads `connectivity.isOffline` and nothing else: that is the verdict of the connectivity
 * ladder (`navigator.onLine` is only its fast negative, never proof of reachability), so a captive
 * portal that reports `onLine` true is handled by the same source as everything else. Called inside
 * a `$derived` or a template it is reactive, because the getter reads Svelte state.
 *
 * It only gates the CONTROL; the request keeps classifying its own failure (a status is an answer,
 * a transport failure is not), so a link that drops between this read and the tap is still told.
 */
export function needsConnectionNow(): boolean {
  return connectivity.isOffline;
}

/**
 * The guard for a handler that can still be reached while the control is shown (a keyboard
 * submit, a form `onsubmit`): true means "go on", false means the action was refused up front.
 * The refusal is logged, because a swallowed tap is exactly what a bug report would need to see.
 *
 * @param action Short name of the action, for the debug line only.
 */
export function mayRunServerAction(action: string): boolean {
  if (!needsConnectionNow()) return true;
  Log.d('needsConnection', `${action}: refused before the request, the server is not reachable`);
  return false;
}

/**
 * A control disabled by the verdict must be able to lift it. While `needsConnectionNow()` is true
 * only because the SERVER was judged unreachable (the device itself has a link), the withheld tap
 * can no longer be the request that proves otherwise - so showing the gated control asks the
 * connectivity module for one probe run through its existing single-flight API (no timer, no loop
 * here). Call it from a component `$effect` that reads the blocked state; it re-runs only when that
 * state flips.
 *
 * @param reason Short name of the asking control, for the log line.
 */
export function askProbeWhileBlocked(reason: string): void {
  if (!needsConnectionNow()) return;
  connectivity.requestReachabilityProbe(reason);
}

/** The "Retry" of `NeedsConnectionNote`: one explicit probe run, same API, same bounds. */
export function retryReachability(): void {
  Log.d('needsConnection', 'retry asked by the user');
  connectivity.requestReachabilityProbe('retry tapped');
}
