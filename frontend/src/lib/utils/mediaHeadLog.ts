/**
 * HOW LONG A MEDIA GET WAITED FOR ITS RESPONSE HEAD - said only when it waited long, or was given up
 * on while it still had none.
 *
 * WHY (owner, 2026-11-09, Android: a CanaReel that never loads on a link showing "requests with no
 * response head"): the `[reel-view]` line says WHERE a view stopped, but a request that never got
 * its head leaves no line of its own - the abandoned fetch is silent, and a slow one looks like a
 * fast one once the body is in. This is the one decision point that tells "the server never
 * answered" from "the bytes were slow after the head". Nothing here decides or waits: the clock only
 * stamps what happened, and a fast head (the normal case) writes nothing.
 *
 * `info`, not `debug`: the in-app log keeps info and above only (`appLog.ts`). No url, no token, no
 * content: the media id (an opaque handle already in the `[reel-view]` line) and a duration.
 */

/** A head later than this is a slow link worth a line; a swipe away sooner is ordinary. */
export const SLOW_MEDIA_HEAD_MS = 3000;

/** How a media GET's wait for its head ended. */
export type MediaHeadOutcome =
  /** The head arrived. */
  | 'head'
  /** The holder left (a swipe, a closed viewer) while the request had no head. */
  | 'abandoned';

/**
 * The line for one media GET's wait, or `null` when it was not long enough to be evidence.
 *
 * @param waitedMs Milliseconds from the request leaving the gate's queue to its outcome.
 * @param status   The head's HTTP status, for `head`.
 */
export function describeMediaHead(
  mediaId: string,
  outcome: MediaHeadOutcome,
  waitedMs: number,
  status?: number
): string | null {
  if (waitedMs < SLOW_MEDIA_HEAD_MS) return null;
  const secs = (waitedMs / 1000).toFixed(1);
  return outcome === 'head'
    ? `[media] ${mediaId}: slow response head, ${secs} s (status ${status ?? '?'})`
    : `[media] ${mediaId}: given up on after ${secs} s with NO response head`;
}

/** Writes {@link describeMediaHead}'s line, when there is one. */
export function reportMediaHead(
  mediaId: string,
  outcome: MediaHeadOutcome,
  waitedMs: number,
  status?: number
): void {
  const line = describeMediaHead(mediaId, outcome, waitedMs, status);
  if (line) console.info(line);
}
