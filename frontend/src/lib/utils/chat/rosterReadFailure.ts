import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { isTransportFailure, transportFailureEvidence } from '$lib/utils/transportFailure';

/** What a failed roster read means for the list the screen already holds. */
export interface RosterReadVerdict {
  /** True only for an AUTHORITATIVE answer: the server answered and refused, so the list is replaced. */
  replaceList: boolean;
  /** The console method that accuses at the right level. */
  level: 'warn' | 'error';
  /** The log line, ids sliced, never a message from the error. */
  line: string;
}

/**
 * Decides what a failed `GET .../user-members` does to the member list on screen.
 *
 * A STATUS IS AN ANSWER, A TRANSPORT FAILURE IS NOT: an empty list on a weak network told the reader
 * the group had no members until the next read, when nobody had said so. Only the server's own refusal
 * (a 403 for a device removed from the group, a 404) replaces the list; no answer keeps the last list,
 * and an error of no known class keeps it too and is logged at error level, since it is a defect
 * here, not a fact about the group. Classified by TYPE at the throw, never by its message.
 */
export function rosterReadVerdict(groupId: string, error: unknown): RosterReadVerdict {
  const group = groupId.slice(0, 8);
  if (isTransportFailure(error)) {
    return {
      replaceList: false,
      level: 'warn',
      line: `[GroupMembers] roster of ${group} not read (${transportFailureEvidence(error as Error)}) - keeping the last list`,
    };
  }
  if (error instanceof ApiRefusalError) {
    return {
      replaceList: true,
      level: 'warn',
      line: `[GroupMembers] roster of ${group} refused (HTTP ${error.status}${error.code ? ` ${error.code}` : ''}) - list emptied`,
    };
  }
  return {
    replaceList: false,
    level: 'error',
    line: `[GroupMembers] roster of ${group} failed with an unclassified ${error instanceof Error ? error.name : typeof error} - keeping the last list`,
  };
}
