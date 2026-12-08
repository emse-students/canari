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
