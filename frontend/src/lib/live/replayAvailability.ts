import { LIVE_ENABLED } from '$lib/features';

/**
 * WHETHER A LIVE REPLAY IS ASKED FOR AND DRAWN: the build's lives switch alone. The server's platform
 * switch for replays was removed (replays are always on); the server still enforces its own side - it
 * serves no replay to a client that did not ask (`withReplays`) - so this is the CLIENT's half.
 */
export function replaysAvailable(): boolean {
  return LIVE_ENABLED;
}

/** What the broadcaster's end screen says of the replay: one value, the server's. */
export type ReplayEndText = 'kept' | 'none' | 'pending';

/**
 * THE BROADCASTER'S END TEXT, from SERVER facts only - never a client clock, which runs from another
 * origin than the database's and would disagree near 30 s (owner, 2026-11-09: a live under
 * `LIVE_REPLAY_MIN_MS` keeps none). `keepsReplay` is the live's own, fixed by the server at its
 * start (a switch flipped during the live changes nothing for it); `verdict` is the end's answer,
 * decided once on the database clock from what the server received. A live that keeps none is
 * `none` at once; otherwise the screen waits for the verdict (`pending`) and then says it.
 */
export function replayEndText(keepsReplay: boolean, verdict: boolean | null): ReplayEndText {
  if (!keepsReplay || verdict === false) return 'none';
  return verdict === true ? 'kept' : 'pending';
}
