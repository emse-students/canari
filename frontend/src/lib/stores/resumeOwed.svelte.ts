/**
 * Whether a return to the screen stopped on a FAILED step and is owed again (`screenLifecycle.ts`):
 * the app is on screen, its socket paused and its MLS work parked until the return runs again (a
 * touch, the network back). The connection ring and its announcement read it as `reconnecting`, so
 * the member sees why nothing moves (review of #4249). Written by `ChatBackgroundService` only.
 */
let owed = $state(false);

export const resumeOwed = {
  /** The fact now - reactive. */
  get value(): boolean {
    return owed;
  },
  /** Set by the leave/return sequence when a return becomes owed, or stops being. */
  set(next: boolean): void {
    owed = next;
  },
};
