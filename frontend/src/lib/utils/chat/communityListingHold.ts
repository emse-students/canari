/**
 * Whether the post-login community listing waits for a notification landing to be on screen.
 *
 * A notification tapped on a killed app starts the listing on the ACCESS TOKEN, before MLS is ready
 * (`ChatBackgroundService`, community-open-budget F2). For a DM or a group target that listing
 * has nothing to give the landing: the target comes from the local store, and the answer (a score
 * of requests, their JSON, the sidebar and unread bookkeeping) runs on the SAME main thread as the
 * `/chat` route's first mount, the one thing the reader is waiting for. The same reasoning as the
 * feed's first draw ({@link feedHeldForLanding}), one step later in the boot.
 *
 * THE HOLD ENDS BY STATE, NEVER BY A CLOCK: the target is on screen (selected, the local preview
 * included), or the landing is gone (nothing pending - abandoned, or the reader went elsewhere).
 * A CHANNEL TARGET IS NEVER HELD: a salon exists only in that listing, so holding it would wait for
 * the thing it is waiting for. A landing that never displays and is never abandoned cannot hold
 * the listing for ever either: `landingRecovery` abandons a DM once the conversation sources have
 * settled, and none of those sources is the listing.
 *
 * docs/wiki/frontend/notification-to-conversation-latency.md
 */
export function communityListingHeldForLanding(opts: {
  /** The landing's target (`notifNav.pending`), or null when none is pending. */
  pendingTarget: string | null;
  /** Whether that target is a community salon (`isChannelConversationId`). */
  targetIsChannel: boolean;
  /** Whether the target's conversation is the selected one - drawn, preview or real. */
  targetDisplayed: boolean;
}): boolean {
  if (opts.pendingTarget === null) return false;
  if (opts.targetIsChannel) return false;
  return !opts.targetDisplayed;
}
