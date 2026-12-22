/**
 * The data key a push carries when it may leave ONLY as a content-free wake-up (owner, 2026-11-07:
 * the MiGallery notice goes only to devices on content-free push, docs/wiki/migallery-notices.md).
 *
 * Read and REMOVED by `MessagingService.sendPushToUser` like the floor and the untraced flag (it
 * never reaches a device). A token that would be sent the FULL push - the estate's `push_mode` is not
 * `wake`, or the binary cannot fetch an envelope - is skipped and the skip is logged, never sent the
 * content in its place. social-service spells it `WAKE_ONLY_DATA_KEY` too
 * (`notification-client-floor.spec.ts` pins both).
 */
export const WAKE_ONLY_DATA_KEY = 'wakeOnly';

/** Whether a push's raw data asks for a wake-only send ({@link WAKE_ONLY_DATA_KEY}). */
export function isWakeOnlyPush(data: Record<string, string> | undefined): boolean {
  return data?.[WAKE_ONLY_DATA_KEY] === 'true';
}
