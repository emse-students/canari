/**
 * FOLLOWING, ASKING AND LEAVING A PERSON, OWED TO THE DURABLE BASE (`utils/chat/owedWrites.ts`).
 *
 * The three taps on a person - ask to follow, withdraw the request, unfollow - are SET writes on the
 * pair (reader, person): the state WANTED ({@link PersonFollowWant}). One entry per person, LATEST
 * WINS (ask then withdraw offline owes the withdraw alone). Each is idempotent on the server's side:
 * asking twice is the same request, a withdraw with no request answers 404 (settled), a withdraw
 * that raced the person's acceptance answers 409 (it is a follow now, NOT undone), and leaving a
 * follow that is not there answers 404 (settled).
 *
 * The LEDGER (`followState.svelte.ts`) is written through a sink it registers, so this module stays
 * free of an import cycle and a page life that never loaded the ledger has nothing to update.
 * A refusal of a CURRENT entry is told here, so it also reaches a replay after a kill.
 */
import {
  askToFollow,
  FOLLOW_REQUEST_ANSWERED,
  FOLLOW_REQUEST_NOT_FOUND,
  leaveFollow,
  withdrawFollowRequest,
  type FollowStatus,
} from '$lib/follows/api';
import { describeFollowRefusal } from '$lib/follows/followButton';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { refusalCode } from '$lib/utils/apiRefusal';
import { showToast } from '$lib/stores/toast.svelte';
import { currentUserId } from '$lib/stores/userState.svelte';
import {
  isOwedEntryCurrent,
  isTerminalRefusal,
  oweAndSend,
  type OwedWrite,
  type SetWriteResult,
} from '$lib/utils/chat/owedWrites';

/** Owed kind of a follow state; target is the other person's id. */
export const OWED_PERSON_FOLLOW = 'person-follow';

/** What the tap wants: a request, no request, or no follow. */
export type PersonFollowWant = 'ask' | 'withdraw' | 'leave';

interface PersonFollowPayload {
  userId: string;
  want: PersonFollowWant;
  /** Where the pair stood at the tap: what the ledger goes back to when the server refuses the write. */
  was: FollowStatus | null;
}

/** Where a delivered write leaves the pair: the ledger learns it through the sink below. */
type LedgerSink = (userId: string, status: FollowStatus | null) => void;
let sink: LedgerSink | null = null;

/** The ledger registers itself here when it loads; it replaces any earlier sink. */
export function setPersonFollowLedgerSink(next: LedgerSink | null): void {
  sink = next;
}

/** Whether the signed-in session is still the account that owes the write. */
function isSessionOf(userId: string): boolean {
  return (currentUserId() ?? '').toLowerCase() === userId.toLowerCase();
}

/** Writes the settled state into the ledger, unless the reader changed meanwhile (that ledger is not theirs). */
function tell(owner: string, personId: string, status: FollowStatus | null): void {
  if (isSessionOf(owner)) sink?.(personId, status);
}

/** Handler of {@link OWED_PERSON_FOLLOW}: sends the state wanted; a refusal of a CURRENT entry is told. */
export async function deliverPersonFollow(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as PersonFollowPayload;
  console.log(`[FOLLOW-OWED] ${p.want} ${p.userId.slice(0, 8)}`);
  try {
    if (p.want === 'ask') {
      tell(userId, p.userId, await askToFollow(p.userId));
    } else if (p.want === 'withdraw') {
      await withdrawFollowRequest(p.userId);
      tell(userId, p.userId, null);
    } else {
      await leaveFollow(p.userId);
      tell(userId, p.userId, null);
    }
  } catch (error) {
    const code = refusalCode(error);
    if (p.want === 'withdraw' && code === FOLLOW_REQUEST_ANSWERED) {
      console.log(`[FOLLOW-OWED] ${entry.key}: accepted meanwhile - it is a follow now, settled`);
      tell(userId, p.userId, 'accepted');
      return;
    }
    if (p.want === 'withdraw' && code === FOLLOW_REQUEST_NOT_FOUND) {
      console.log(`[FOLLOW-OWED] ${entry.key}: no request to withdraw - settled`);
      tell(userId, p.userId, null);
      return;
    }
    if (p.want === 'leave' && error instanceof ApiRefusalError && error.status === 404) {
      console.log(`[FOLLOW-OWED] ${entry.key}: no follow to leave - settled`);
      tell(userId, p.userId, null);
      return;
    }
    if (isTerminalRefusal(error)) {
      console.warn(`[FOLLOW-OWED] ${entry.key} refused: ${String(error)}`);
      // The server still holds what stood before the tap: the ledger goes back to it.
      tell(userId, p.userId, p.was);
      // Told only on the screen of the account that tapped: a session that moved on says nothing.
      if (isSessionOf(userId) && isOwedEntryCurrent(userId, entry))
        showToast(describeFollowRefusal(code), 'error');
    }
    throw error;
  }
}

/** A tap on a person's follow control: `want` is the state wanted, `was` where the pair stood. */
export function tapPersonFollow(
  readerId: string,
  personId: string,
  want: PersonFollowWant,
  was: FollowStatus | null = null
): Promise<SetWriteResult> {
  return oweAndSend(readerId, {
    kind: OWED_PERSON_FOLLOW,
    target: personId,
    payload: { userId: personId, want, was } satisfies PersonFollowPayload,
  });
}
