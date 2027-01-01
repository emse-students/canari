/**
 * What a push tells Google and Apple: NOTHING (owner, 2026-12-24, docs/wiki/protocols/content-free-push.md
 * section 12). The wake-up push is the app's normal behaviour on both platforms; the estate switch
 * `platform_config.push_mode` that chat-delivery used to read on every push is GONE from this service
 * (the column stays, inert, until a held migration drops it).
 *
 * The one remaining lock is the token's own declaration, `push_token.wakeVersion`: a device that
 * declared {@link MLS_WAKE_VERSION} is sent an MLS frame as a wake, one that declared
 * {@link ENVELOPE_WAKE_VERSION} is sent a `sendPushToUser` push as a wake. A device BELOW that
 * version (a build under the `1.12.0` floor that registered before the floor, enforced client-side
 * only) is sent NOTHING since 2026-12-27 (owner: Google and Apple see no content, for every device),
 * counted in `push_delivery_daily` under the failure code `wake-undeclared`
 * (docs/wiki/legacy-compatibility.md, the push row; content-free-push.md section 15).
 */

/**
 * The wake a binary understands, as its registration declares it (`push_token.wakeVersion`,
 * migration 046). Cumulative: a binary at {@link ENVELOPE_WAKE_VERSION} understands the MLS wake too.
 *
 * - {@link MLS_WAKE_VERSION}: an MLS frame may be sent as a wake (`queuedMessageId`) - step 1.
 * - {@link ENVELOPE_WAKE_VERSION}: a `sendPushToUser` push may be too (`envelopeId`) - WP-W3.
 */
export const MLS_WAKE_VERSION = 1;
/** See {@link MLS_WAKE_VERSION}. The highest version this server serves. */
export const ENVELOPE_WAKE_VERSION = 2;
/**
 * A device at this version composes a REACTION's notification itself: it is woken visibly for a
 * reaction frame, decrypts it and draws "X reacted <emoji>" (docs/wiki/protocols/content-free-push-2026-12.md,
 * "The server no longer reads a reaction's emoji"). Below it a device is never woken visibly for a
 * reaction frame (it would draw an ordinary unread message); `notify-reaction` serves it instead.
 * Cumulative like the others, and the highest version this server serves.
 */
export const REACTION_NOTICE_WAKE_VERSION = 3;

/**
 * Whether a token's binary understands the ENVELOPE wake (`envelopeId`), by its declared
 * `wakeVersion` - the one test every envelope sender applies. The legacy `wakeCapable` column
 * is read and written by nothing (WP-W3c steps 1 and 2); a held migration drops it.
 */
export function isEnvelopeCapable(token: { wakeVersion: number }): boolean {
  return token.wakeVersion >= ENVELOPE_WAKE_VERSION;
}

/**
 * The wake version a registration declares, from its body.
 *
 * - `wakeVersion`, an integer from 0 up: the declaration of a binary that knows versions. A version
 *   above the highest this server serves is stored as that highest, because versions are cumulative
 *   (a future binary understands everything below it) - a newer app against an older server is
 *   woken for what the server can send, never for what it cannot.
 * - anything else, an absent field included, is 0 (the step-1 `wake: true` declaration of a build
 *   below the `1.12.0` floor is no longer read: that device is sent nothing) - a build that predates the wake, or a downgrade,
 *   is never sent a frame it would drop. `malformed` says the body tried and failed, so the
 *   registration can accuse it.
 */
export function parseWakeVersion(body: { wakeVersion?: unknown }): {
  version: number;
  malformed: boolean;
} {
  const declared = body.wakeVersion;
  if (declared !== undefined) {
    if (typeof declared === 'number' && Number.isInteger(declared) && declared >= 0) {
      return { version: Math.min(declared, REACTION_NOTICE_WAKE_VERSION), malformed: false };
    }
    return { version: 0, malformed: true };
  }
  return { version: 0, malformed: false };
}
