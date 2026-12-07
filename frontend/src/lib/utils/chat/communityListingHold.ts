/**
 * Whether the post-login community listing waits for a notification landing to be on screen.
 *
 * A notification tapped on a killed app starts the listing on the ACCESS TOKEN, before MLS is ready
 * (`ChatBackgroundService`, community-open-budget F2). For a DM or group target that listing
 * has nothing to give the landing: the target comes from the local store, and the answer (a score
 * of requests, their JSON, the sidebar and unread bookkeeping) runs on the SAME main thread as the
 * `/chat` route's first mount, the one thing the reader is waiting for. The same reasoning as the
 * feed's first draw (`feedHeldForLanding`), one step later in the boot.
 *
 * THE HOLD ENDS BY STATE, NEVER BY A CLOCK, AND IT CAN NEVER OUTLIVE THE LANDING'S WAY:
 *  - the target is on screen, or nothing is pending (abandoned, signed out);
 *  - the landing's route request ended without arriving (the reader went elsewhere mid-`goto`, or a
 *    `goto` that no-oped);
 *  - the reader left the route after the arrival: `notifNav.pending` stays set in that case for
 *    ever, so the route is read too;
 *  - a salon target is never held: a salon exists only in that listing.
 * Once the listing is asked for, the gate stays idle for the rest of the rise of its trigger: a
 * release is final, so a restore that rebuilds the map and un-displays the target cannot hold again.
 *
 * docs/wiki/frontend/notification-to-conversation-latency.md
 */
export interface ListingHoldInput {
  /** Whether the listing's own trigger is on (`listingMayStart`). */
  listingMayStart: boolean;
  /** The landing's identity (`notifNav.landing`): one per tap. */
  landing: number;
  /** The landing's target (`notifNav.pending`), or null when none is pending. */
  pendingTarget: string | null;
  /** Whether that target is a community salon. */
  targetIsChannel: boolean;
  /** Whether the target's conversation is the selected one - drawn, preview or real. */
  targetDisplayed: boolean;
  /** `notifNav.enRoute`: pending and its route not reached yet. */
  enRoute: boolean;
  /** The page on screen is the target's route. */
  onTargetRoute: boolean;
  /**
   * The landing's `goto` has ENDED (`notifNav.routingSettled`). Not `navigating.to`: SvelteKit sets
   * that only after `goto` has resolved the intent, so right after the call it still reads null.
   */
  routingSettled: boolean;
}

/** What the shell does this pass: nothing, say the hold once, hold quietly, or ask for the listing. */
export type ListingGateAnswer = 'idle' | 'hold-announce' | 'hold' | 'start';

/** The pure rule, before the latch: whether this landing still waits for its screen. */
export function communityListingHeldForLanding(
  input: Omit<ListingHoldInput, 'listingMayStart' | 'landing'>
): boolean {
  if (input.pendingTarget === null) return false;
  if (input.targetIsChannel) return false;
  if (input.targetDisplayed) return false;
  // The landing asked for its route, nothing is carrying it there and the page is not it: the
  // reader left. `enRoute` alone cannot say so - it stays true for ever after a leave mid-`goto`.
  if (input.routingSettled && !input.onTargetRoute) return false;
  // Arrived and still on the target's route: waiting for the pane. Left the route: released.
  if (!input.enRoute) return input.onTargetRoute;
  return true;
}

/**
 * The listing's gate: the rule plus what makes it safe to call on every reactive pass - one request
 * per rise of the trigger, one announcement per wait, and a release that holds for its landing.
 */
export function createCommunityListingGate(): {
  evaluate: (input: ListingHoldInput) => ListingGateAnswer;
} {
  let requested = false;
  let announcedLanding: number | null = null;
  return {
    evaluate(input) {
      if (!input.listingMayStart) {
        requested = false;
        announcedLanding = null;
        return 'idle';
      }
      if (requested) return 'idle';
      if (communityListingHeldForLanding(input)) {
        if (announcedLanding === input.landing) return 'hold';
        announcedLanding = input.landing;
        return 'hold-announce';
      }
      requested = true;
      return 'start';
    },
  };
}
