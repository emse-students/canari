/**
 * The data key a push carries when it may leave ONLY as a content-free wake-up (owner, 2026-11-07:
 * the MiGallery notice goes only to devices on content-free push, docs/wiki/migallery-notices.md).
 *
 * Read and REMOVED by `MessagingService.sendPushToUser` like the floor and the untraced flag (it
 * never reaches a device). A token that would be sent the FULL push - the binary
 * cannot fetch an envelope - is skipped and the skip is logged, never sent the
 * content in its place. social-service spells it `WAKE_ONLY_DATA_KEY` too
 * (`notification-client-floor.spec.ts` pins both).
 */
export const WAKE_ONLY_DATA_KEY = 'wakeOnly';

/** Whether a push's raw data asks for a wake-only send ({@link WAKE_ONLY_DATA_KEY}). */
export function isWakeOnlyPush(data: Record<string, string> | undefined): boolean {
  return data?.[WAKE_ONLY_DATA_KEY] === 'true';
}

/**
 * The data key a push carries when it is for devices that do NOT compose a reaction notice themselves:
 * its value is the first wake version that does, and only a token declaring a LOWER one is sent it.
 * `notify-reaction` sets it, so a capable device (`wakeVersion >= REACTION_NOTICE_WAKE_VERSION`) is
 * rung once by the reaction frame itself and never twice.
 *
 * Read and REMOVED by `MessagingService.sendPushToUser` like the floor and the wake-only flag.
 */
export const WAKE_BELOW_DATA_KEY = 'wakeBelow';

/** The version asked by {@link WAKE_BELOW_DATA_KEY}, or null when the push does not carry one. */
export function wakeBelowOf(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}
