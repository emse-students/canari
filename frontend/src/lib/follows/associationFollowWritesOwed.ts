/**
 * FOLLOWING AND UNFOLLOWING AN ASSOCIATION, OWED TO THE DURABLE BASE (`utils/chat/owedWrites.ts`).
 *
 * The follow of an association is a SET write on the pair (reader, association): the state WANTED
 * ({@link AssociationFollowWant}). One entry per association, LATEST WINS (follow then unfollow
 * offline owes the unfollow alone). The server answers a repeated follow with the same follow and an
 * unfollow of nothing with 404 (settled), so an entry replayed any number of times lands on the state
 * asked.
 *
 * The LEDGER (`followState.svelte.ts`) is written through a sink it registers, so this module stays
 * free of an import cycle. A refusal of a CURRENT entry is told here, so it also reaches a replay
 * after a kill. A follow that reset the bell to its default (`bellReset`) is kept for the tap that
 * asks for it ({@link takeBellReset}), so a picker still on screen takes the default level.
 */
import { followAssociation, unfollowAssociation } from '$lib/associations/api';
import { m } from '$lib/paraglide/messages';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { showToast } from '$lib/stores/toast.svelte';
import { currentUserId } from '$lib/stores/userState.svelte';
import {
  isOwedEntryCurrent,
  isTerminalRefusal,
  oweAndSend,
  type OwedWrite,
  type SetWriteResult,
} from '$lib/utils/chat/owedWrites';

/** Owed kind of an association follow state; target is the association id. */
export const OWED_ASSOCIATION_FOLLOW = 'association-follow';

/** What the tap wants: to follow, or to follow no more. */
export type AssociationFollowWant = 'follow' | 'unfollow';

interface AssociationFollowPayload {
  associationId: string;
  want: AssociationFollowWant;
}

/** Where a delivered or refused write leaves the pair: the ledger learns it through the sink below. */
type LedgerSink = (associationId: string, followed: boolean) => void;
let sink: LedgerSink | null = null;

/** The ledger registers itself here when it loads; it replaces any earlier sink. */
export function setAssociationFollowLedgerSink(next: LedgerSink | null): void {
  sink = next;
}

/** Associations whose last delivered follow reset the bell; read once by the tap that waits for it. */
const bellResets = new Set<string>();

/** Whether the last follow of `associationId` reset the bell to its default; true once, then cleared. */
export function takeBellReset(associationId: string): boolean {
  return bellResets.delete(associationId);
}

/** Whether the signed-in session is still the account that owes the write. */
function isSessionOf(userId: string): boolean {
  return (currentUserId() ?? '').toLowerCase() === userId.toLowerCase();
}

/** Writes the settled state into the ledger, unless the reader changed meanwhile (that ledger is not theirs). */
function tell(owner: string, associationId: string, followed: boolean): void {
  if (isSessionOf(owner)) sink?.(associationId, followed);
}

/** Handler of {@link OWED_ASSOCIATION_FOLLOW}: sends the state wanted; a refusal of a CURRENT entry is told. */
export async function deliverAssociationFollow(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as AssociationFollowPayload;
  const followed = p.want === 'follow';
  console.log(`[ASSO-FOLLOW-OWED] ${p.want} ${p.associationId.slice(0, 8)}`);
  bellResets.delete(p.associationId);
  try {
    if (followed) {
      const answer = await followAssociation(p.associationId);
      if (answer.bellReset) bellResets.add(p.associationId);
    } else {
      await unfollowAssociation(p.associationId);
    }
    tell(userId, p.associationId, followed);
  } catch (error) {
    if (!followed && error instanceof ApiRefusalError && error.status === 404) {
      console.log(`[ASSO-FOLLOW-OWED] ${entry.key}: no follow to leave - settled`);
      tell(userId, p.associationId, false);
      return;
    }
    if (isTerminalRefusal(error)) {
      console.warn(`[ASSO-FOLLOW-OWED] ${entry.key} refused: ${String(error)}`);
      // The server still holds what stood before the tap: the opposite of the state wanted.
      tell(userId, p.associationId, !followed);
      // Told only on the screen of the account that tapped: a session that moved on says nothing.
      if (isSessionOf(userId) && isOwedEntryCurrent(userId, entry)) {
        showToast(m.common_generic_error_label(), 'error');
      }
    }
    throw error;
  }
}

/** A tap on an association's follow control: `want` is the state wanted. */
export function tapAssociationFollow(
  readerId: string,
  associationId: string,
  want: AssociationFollowWant
): Promise<SetWriteResult> {
  return oweAndSend(readerId, {
    kind: OWED_ASSOCIATION_FOLLOW,
    target: associationId,
    payload: { associationId, want } satisfies AssociationFollowPayload,
  });
}
