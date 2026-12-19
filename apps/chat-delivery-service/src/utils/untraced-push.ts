/**
 * The data key a push carries when NOTHING of it may be dated on this server: the referents' neutral
 * "new activity" push of the VSS scheme (docs/wiki/vss-referents-space.md#notifications). Its time is
 * the time an anonymous depositor wrote, and a dossier is dated to the week and no finer, so a
 * log line, an envelope row or a device's `lastPushSentAt` written at the second would date it.
 *
 * Read and REMOVED by `MessagingService.sendPushToUser` like the floor (it never reaches a device).
 * With it set the send logs nothing when it works, wakes no envelope (an envelope row has a time; the
 * full push carries the same neutral words) and stamps no device; a failure is logged by its code
 * alone, never the account. social-service spells it `UNTRACED_DATA_KEY` too (`notification-client-floor.spec.ts` pins both).
 */
export const UNTRACED_DATA_KEY = 'untraced';

/** Whether a push's raw data asks for an untraced send ({@link UNTRACED_DATA_KEY}). */
export function isUntracedPush(data: Record<string, string> | undefined): boolean {
  return data?.[UNTRACED_DATA_KEY] === 'true';
}
