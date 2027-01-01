/**
 * WHEN THE LANDING PREVIEW COMES OFF THE SCREEN BEFORE THE SESSION IS UP, and why not while a send is held.
 *
 * A preview exists only to show the landing's target. The reader leaving the landing (a tile tap, Back,
 * another tab) or a second notification replacing it ends it - EXCEPT while a send is HELD on the
 * landing thread: the hold is released into that conversation at `mlsReady` (principle 2, the
 * essential is never lost), so its row stays until the session is up. The landing itself is over
 * (`notifNav` is cleared by the tap, nothing re-selects the preview); only the row is kept. A sign-out,
 * an account switch, a failed login and leaving the page still end the preview through their own
 * paths, which drop the holds with it.
 */

/** What the decision reads. */
export interface LandingPreviewState {
  /** The conversation key the preview was drawn for, or null when there is none. */
  previewed: string | null;
  /** The session (mlsReady) is up: a preview is then no longer one. */
  loggedIn: boolean;
  /** The landing target still pending in `notifNav`, or null. */
  pending: string | null;
  /** The target of each send held for the session (`heldSends`). */
  heldTargets: ReadonlyArray<string | null>;
}

/** The reason to discard the preview now (said on screen and in the log), or null to keep it. */
export function landingPreviewDiscardReason(s: LandingPreviewState): string | null {
  if (s.previewed === null || s.loggedIn) return null;
  if (s.pending === s.previewed) return null;
  if (s.pending === null) {
    if (s.heldTargets.includes(s.previewed)) return null;
    return 'the landing was left before the session came up';
  }
  return `another landing (${s.pending.slice(0, 8)}) replaced it before the session came up`;
}
