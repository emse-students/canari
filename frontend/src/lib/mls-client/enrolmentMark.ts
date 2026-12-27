/**
 * "THIS DEVICE ID WAS MINTED AND ITS FIRST STATE IS NOT ON DISK YET" - the durable mark that tells an
 * enrolment a reload interrupted from a device that LOST its state.
 *
 * `resolveDeviceId` writes it beside the id it mints (mark first, then id, so a reload between the two
 * writes can never leave an id with no mark); the first checkpoint that lands clears it. A boot that
 * finds the id beside its mark completes the enrolment under the same id instead of rotating it
 * ([admission-fix-forward](docs/wiki/protocols/admission-fix-forward.md)). Free functions and not a
 * service method, so a checkpoint run on a partial test double still reaches them.
 */
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/** Records that `deviceId` was just minted for `userId` and has no written state yet. */
export function markEnrolmentPending(userId: string, deviceId: string): void {
  localStorage.setItem(ACCOUNT_KEY.enrolmentPending(userId), deviceId);
}

/** Whether `deviceId` is the id of an enrolment still waiting for its first state. */
export function isEnrolmentPending(userId: string, deviceId: string): boolean {
  return localStorage.getItem(ACCOUNT_KEY.enrolmentPending(userId)) === deviceId;
}

/**
 * Clears the mark when it names `deviceId` (its first state landed). Said once, never a reason to
 * fail a write that already landed: a failure is logged and the next boot completes the enrolment
 * under the same id.
 *
 * @returns whether a mark was cleared.
 */
export function clearEnrolmentMark(userId: string, deviceId: string): boolean {
  try {
    if (!isEnrolmentPending(userId, deviceId)) return false;
    localStorage.removeItem(ACCOUNT_KEY.enrolmentPending(userId));
    console.log(`[MLS] first state of ${deviceId.slice(0, 12)} written - enrolment complete`);
    return true;
  } catch (e) {
    console.warn(
      `[MLS] could not clear the enrolment mark - the next boot completes it under the same id: ${String(e).slice(0, 120)}`
    );
    return false;
  }
}
