/**
 * The push that tells a message's author somebody reacted to it.
 *
 * ITS OWN MODULE ON PURPOSE. It lived in `messaging.ts`, which is the outbox side of chatting and
 * drags in the whole chat graph: importing it from `useChannelWorkspaces.svelte.ts` closed the
 * cycle `useChannelWorkspaces -> messaging -> outboxMirror -> globalChatSingleton ->
 * useChannelWorkspaces`, and since the singleton is built at MODULE scope the cycle was entered at
 * import time, not at call time. It broke the whole test file rather than one assertion. This
 * function is a leaf - one authenticated POST - so it belongs where both callers can reach it
 * without pulling anything else in.
 */

import { apiFetch } from '$lib/utils/apiFetch';
import { deliveryUrl } from '$lib/utils/apiUrl';
import { refusalFromResponse } from '$lib/utils/apiRefusalError';

/**
 * Notifies the author of a message that the current user reacted to it.
 *
 * IT SENDS AN ID, NEVER A COPY - and it used to send a copy. `messagePreview` carried 80
 * characters of the DECRYPTED message to the server, which built a sentence around them and put
 * that sentence in the FCM data map and in the APNs alert body. So plaintext from an end-to-end
 * encrypted conversation reached this server, Google and Apple on every reaction, three lines
 * under a comment asserting that it did not. The recipient is the message's AUTHOR and therefore
 * already holds the message: `messageId` is enough, and the device renders the reaction against
 * its own copy in its own language.
 *
 * THE EMOJI IS NOT AN ARGUMENT (owner, 2026-12-30): the server no longer reads it. A private
 * conversation's reaction also notifies through its own frame (`reactionNotice`, a clear
 * `notifyUserId` hint, the emoji sealed) for the author's devices that compose it themselves
 * (`wakeVersion >= 3`); this route serves the OTHER devices (the server skips the capable ones) and
 * every salon, and its sentence carries no emoji.
 *
 * Two callers: a DM reaction (`addReaction`) and a channel reaction
 * (`useChannelWorkspaces.toggleChannelReaction`), which notifies the author and nobody else.
 */
export async function notifyReaction(params: {
  groupId: string;
  targetSenderId: string;
  /** The reacted-to message, so the author's devices can find their own copy of it. */
  messageId: string;
  // No actor name: the server names the actor from the caller's own account (#5199).
  /**
   * The reaction's own instant - the `at` its frame carries - so the author's device recognises the
   * push and the frame of ONE reaction as one line (Android's `alreadyPosted`, keyed on the stamp).
   */
  at: number;
  /**
   * True when the reaction's FRAME carries the `notifyUserId` hint (a conversation's reaction from a
   * build that sends it): the server then skips the author's devices that compose the notice from the
   * frame. Absent for a salon, and for an entry an older build left owed.
   */
  frameRings?: boolean;
}): Promise<void> {
  // THROWS: the one caller is the owed-writes handler (`reactionNoticeOwed.ts`), which decides by TYPE
  // what a failure means - no answer keeps the notice for the reconnect, a refusal drops it. This used
  // to swallow every failure, so a reaction made offline lost its push to the author for good.
  //
  // apiFetch attaches the Bearer token (in memory, never in a cookie) and replays once on 401
  // after refresh. A raw fetch went out without Authorization -> nginx auth_request failed -> 401.
  //
  // The base is `deliveryUrl()`: a relative path resolved against the app's own asset server on
  // Android and iOS and never reached the API (`apiFetch` now refuses a relative url).
  const resp = await apiFetch(`${deliveryUrl()}/api/mls/notify-reaction`, {
    method: 'POST',
    body: JSON.stringify(params),
  });
  if (!resp.ok) throw await refusalFromResponse(resp, `notify-reaction refused (${resp.status})`);
}
