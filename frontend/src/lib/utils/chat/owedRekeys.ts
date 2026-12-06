import { accountStore } from '$lib/mls-client/accountStore';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/**
 * THE DM RE-KEYS WHOSE QUEUED ENTRIES ARE NOT ALL MOVED YET, as a durable fact.
 *
 * A DM re-key (a Welcome folding a duplicate onto the group it joined, the boot merge of a crossed
 * pair) re-addresses the outbox entries of the old group to the new one. The mapping old -> new is
 * known only at that instant (page memory afterwards, and a peer can have several groups, so no
 * later pass could decide the successor from stored facts). It is therefore WRITTEN BEFORE the move
 * is tried and dropped only once the move and everything that follows it have landed: a storage
 * error, a tab that never ran the move, a kill in between all leave it, and the outbox's next flush
 * (the leader's) redoes the move from it. Per account, in `localStorage` (shared by the tabs of one
 * browser, which is what a follower tab needs to hand the move to the leader).
 */

/** Old group id -> the group id the thread continues under. */
export type OwedRekeys = Record<string, string>;

/** The owed re-keys of `userId`, `{}` when none (or when the record is unreadable, said once per read). */
export function readOwedRekeys(userId: string): OwedRekeys {
  const s = accountStore();
  if (!s) return {};
  try {
    const parsed: unknown = JSON.parse(s.getItem(ACCOUNT_KEY.owedRekeys(userId)) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const owed: OwedRekeys = {};
    for (const [from, to] of Object.entries(parsed)) {
      if (typeof to === 'string' && to && to !== from) owed[from] = to;
    }
    return owed;
  } catch (e) {
    console.error(
      `[REKEY] the owed re-keys are UNREADABLE - queued messages of a re-keyed DM are not moved by the flush: ${String(e).slice(0, 120)}`
    );
    return {};
  }
}

function writeOwedRekeys(userId: string, owed: OwedRekeys): void {
  const s = accountStore();
  if (!s) return;
  const key = ACCOUNT_KEY.owedRekeys(userId);
  try {
    if (Object.keys(owed).length > 0) s.setItem(key, JSON.stringify(owed));
    else s.removeItem(key);
  } catch (e) {
    console.error(
      `[REKEY] the owed re-keys were NOT written - a move that fails is redone only by the next merge: ${String(e).slice(0, 120)}`
    );
  }
}

/** Notes that the entries of `fromId` are owed to `toId`. A newer re-key of the same group replaces it. */
export function recordOwedRekey(userId: string, fromId: string, toId: string): void {
  if (!userId || !fromId || !toId || fromId === toId) return;
  writeOwedRekeys(userId, { ...readOwedRekeys(userId), [fromId]: toId });
}

/** Drops the record of `fromId`: its entries moved and everything that follows the move landed. */
export function settleOwedRekey(userId: string, fromId: string): void {
  if (!userId) return;
  const owed = readOwedRekeys(userId);
  if (!(fromId in owed)) return;
  delete owed[fromId];
  writeOwedRekeys(userId, owed);
}
