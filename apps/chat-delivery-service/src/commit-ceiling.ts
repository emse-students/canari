import { BadRequestException, Logger } from '@nestjs/common';
import { MAX_DEVICES_PER_USER } from './retention.constants';

/**
 * The most people one group is sized for. A CHOSEN number, not mirrored from any enforced bound (no
 * server limit on a group's roster exists: `MAX_MEMBERS_PER_ASSO` in social-service only trims a
 * poster list and is no premise here). A group that outgrows it raises this constant, and the
 * packed-route caps move with it because they are derived from it, not chosen a second time.
 */
export const MAX_GROUP_PEOPLE = 1000;

/**
 * The most entries any ONE of a commit's three lists (`admits`, `removes`, `excludeDeviceIds`) may
 * hold: every device of every person of the largest group (a list names a device, or a person for
 * `removes`, and a group cannot hold more leaves than this). A commit over it is not a bigger group
 * commit, it is an abuse or a bug, and is refused by the gate with a code.
 */
export const MAX_COMMIT_LIST_ENTRIES = MAX_GROUP_PEOPLE * MAX_DEVICES_PER_USER;

/** The three lists a commit body carries that name devices or people. */
export const COMMIT_LISTS = ['admits', 'removes', 'excludeDeviceIds'] as const;

/**
 * Scalar leaves one entry of each list costs in a packed envelope: an `admits` or `removes` entry is
 * `{userId, deviceId}` (2 leaves), an `excludeDeviceIds` entry one string. The packed-route leaf cap
 * is derived from these, so it moves with {@link MAX_COMMIT_LIST_ENTRIES}.
 */
export const COMMIT_LEAVES_PER_ENTRY = 2 + 2 + 1;

/** Leaves of a commit body that are not list entries (ids, epoch, proto, group info, flags). */
export const COMMIT_FIXED_LEAVES = 64;

/**
 * Characters one entry costs in the packed TEXT (two uuid-sized ids, their keys, quotes escaped once
 * by the envelope) - an upper figure, not a mean. Three lists of entries.
 */
export const COMMIT_CHARS_PER_ENTRY = 150;

/**
 * Characters allowed to the commit proto and the group info together: the two long base64 leaves.
 * The 10 MB body parser still holds above the total. NOT a constant of the lists: the commit proto
 * and the group info GROW with the number of Adds (one leaf, one path and one Welcome secret each),
 * so a very large Add commit may need this raised together with {@link MAX_GROUP_PEOPLE}.
 */
export const COMMIT_FIXED_CHARS = 1_000_000;

/**
 * Refuses a commit whose `admits`, `removes` or `excludeDeviceIds` exceeds
 * {@link MAX_COMMIT_LIST_ENTRIES}, with a 400 carrying the code `commit_list_too_large`. Logged at
 * WARN with the list and its size, never the entries (they are user and device ids).
 * @param body the commit body as it arrived (any list may be absent or not an array)
 * @param logger the caller's logger, so the line carries the caller's context
 * @param traceId the commit's trace id, for the log line
 * @throws BadRequestException when a list is over the ceiling
 */
export function assertCommitListCeiling(
  body: Record<string, unknown>,
  logger: Pick<Logger, 'warn'>,
  traceId: string
): void {
  for (const field of COMMIT_LISTS) {
    const list = body[field];
    if (Array.isArray(list) && list.length > MAX_COMMIT_LIST_ENTRIES) {
      logger.warn(
        `[COMMIT][${traceId}] REJECT commit_list_too_large field=${field} count=${list.length} max=${MAX_COMMIT_LIST_ENTRIES}`
      );
      throw new BadRequestException({
        error: 'commit_list_too_large',
        message: `${field} holds more than ${MAX_COMMIT_LIST_ENTRIES} entries`,
        field,
        max: MAX_COMMIT_LIST_ENTRIES,
      });
    }
  }
}
