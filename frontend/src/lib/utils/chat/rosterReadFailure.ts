import { AwaitingAdmissionError } from '$lib/mls-client/mlsDeliveryApi';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { isTransportFailure, transportFailureEvidence } from '$lib/utils/transportFailure';

/** The statuses by which the gateway says this device is not, or no longer, in the group. */
const MEMBERSHIP_STATUSES: ReadonlySet<number> = new Set([403, 404, 410]);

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
 * the group had no members until the next read, when nobody had said so. Only the gateway's definite
 * answer about membership (403, 404 or 410 from the app, or the admission wait) replaces the list; any other
 * refusal (401, 429, 5xx, an edge answer) keeps it and says so; no answer keeps the last list,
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
  if (error instanceof AwaitingAdmissionError) {
    // Answered, and definitive about THIS seat: it awaits a member's admission, so there is no roster
    // to show (the list was emptied for it before this verdict existed, and stays so).
    return {
      replaceList: true,
      level: 'warn',
      line: `[GroupMembers] roster of ${group} refused (HTTP ${error.status} ${error.code}) - seat awaits admission, list emptied`,
    };
  }
  if (error instanceof ApiRefusalError) {
    const status = `HTTP ${error.status}${error.code ? ` ${error.code}` : ''}, ${error.origin}`;
    // Only the app's own gateway saying 403/404/410 is an answer ABOUT MEMBERSHIP. A 401 mid-refresh,
    // a 429, a 5xx, or anything the edge proxy answered says nothing about who is in the group.
    if (error.origin === 'gateway' && MEMBERSHIP_STATUSES.has(error.status)) {
      return {
        replaceList: true,
        level: 'warn',
        line: `[GroupMembers] roster of ${group} refused (${status}) - list emptied`,
      };
    }
    return {
      replaceList: false,
      level: 'warn',
      line: `[GroupMembers] roster of ${group} not answered about membership (${status}) - keeping the last list`,
    };
  }
  return {
    replaceList: false,
    level: 'error',
    line: `[GroupMembers] roster of ${group} failed with an unclassified ${error instanceof Error ? error.name : typeof error} - keeping the last list`,
  };
}
