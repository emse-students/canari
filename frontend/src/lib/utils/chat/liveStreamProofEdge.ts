/**
 * THE EDGE AT WHICH A SALON'S LAST-MESSAGE PROOF MUST BE ASKED FOR (home card preview, owner rule
 * 2026-12-08: a deleted message is never a preview).
 *
 * A proof is trusted only from an answer asked with the live stream up (`noteSalonStreamState`). The
 * answer of a boot that ran before the stream was up proves nothing, so the moment the stream is up
 * AND the account is signed in - whichever way it got there: a baseline reading that is already up
 * (a remount with a connected socket), a login while the stream is up, or a reconnect - one
 * reconcile must be asked. Pure state, no clock.
 */
export interface LiveStreamProofEdge {
  /**
   * Feeds one reading.
   * @returns true exactly when the stream is up and signed in now, and was not at the last reading.
   */
  observe(up: boolean, loggedIn: boolean): boolean;
}

/** Creates the edge detector; the first reading counts against "not live". */
export function createLiveStreamProofEdge(): LiveStreamProofEdge {
  let wasLive = false;
  return {
    observe(up, loggedIn) {
      const live = up && loggedIn;
      const edge = live && !wasLive;
      wasLive = live;
      return edge;
    },
  };
}
