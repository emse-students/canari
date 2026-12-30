/**
 * THE QUEUE IDS A CHECKPOINT COVERS, KEPT INSIDE THE CHECKPOINT (2026-12-30).
 *
 * A drained frame is acknowledged AFTER the checkpoint that holds its effect, and until now that ack
 * lived only in memory: a tab closed between the checkpoint landing and the ack reaching the server
 * lost the ids, so the next session met EVERY frame again (a `SecretReuseError` each, healed by the
 * seen ledger, still a mailbox that never shrank and a log full of accusations). The ids are now
 * written INTO the checkpoint that covers them (`stateLedgers.ts`, one document, one write), so a
 * state read back from disk knows exactly which rows it already holds, and the first pull after
 * load acknowledges them before it lists.
 *
 * The ledger is a bound on what a write carries, not a log: it holds only what is applied and not yet
 * acknowledged, and shrinks at the next checkpoint once the ack landed.
 */
import { readStateLedger, stageStateLedger, STATE_LEDGER } from './stateLedgers';

/**
 * The most ids one checkpoint carries. A queue id is a 36 character uuid, so this is about 58 kB of
 * the 64 kB the seen-ledger budget keeps free for the ledgers it does not bound
 * (`seenLedgerBounds.ts`). Past it the OLDEST are NOT recorded and it says so once per session: the server redelivers those
 * rows exactly as it did before this ledger existed, and the seen ledger still heals them.
 */
export const MAX_ACK_OWED_IDS = 1500;

/**
 * The most bytes the ledger takes inside the state: key and value as CBOR stores them. A uuid id costs
 * 36 characters, two quotes and a comma (39 bytes), so 1 500 of them are 58.5 kB, plus the brackets
 * and two string headers: under this 60 kB. It is SUBTRACTED from the seen ledgers' budget
 * (`seenLedgerBounds.ts`), so seen ledgers at their full budget + this + the send ledger's counts
 * and the format key (the 64 kB the budget keeps for them, about 50 bytes per group: 1 300 groups)
 * stay within `APP_LEDGERS_BYTE_BUDGET`.
 */
export const ACK_OWED_MAX_BYTES = 60 * 1024;

/** What {@link encodeAckOwed} hands the checkpoint. */
export interface EncodedAckOwed {
  /** The ledger value, or `null` when nothing is owed (the key is removed). */
  value: string | null;
  /** How many ids the value carries. */
  kept: number;
  /** How many were left out for want of room (the bound above). */
  dropped: number;
}

/** Encodes `ids` (oldest first) as the ledger value, keeping at most {@link MAX_ACK_OWED_IDS}. */
export function encodeAckOwed(ids: readonly string[]): EncodedAckOwed {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return { value: null, kept: 0, dropped: 0 };
  // THE NEWEST ARE KEPT: acks go out oldest first (chunks of `ACK_CHUNK_IDS`), so after a tab closed
  // mid-ack it is the newest ids that are still owed; the oldest were most likely acknowledged.
  const kept = unique.slice(-MAX_ACK_OWED_IDS);
  return { value: JSON.stringify(kept), kept: kept.length, dropped: unique.length - kept.length };
}

/**
 * The ids a loaded state owes, or none when the ledger is absent or unreadable (said: an unreadable
 * ledger costs the redelivery it was meant to prevent, never a wrong ack).
 */
export function decodeAckOwed(raw: string | undefined, log: (msg: string) => void): string[] {
  if (raw === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('not an array');
    return parsed.filter((id): id is string => typeof id === 'string' && id.length > 0);
  } catch (e) {
    log(`[ACK] the ack-owed ledger of the opened state is unreadable - ignored: ${String(e)}`);
    return [];
  }
}

/**
 * Stages `owed` as the ack-owed ledger of the checkpoint about to be taken, unless the state already
 * carries exactly that value (a checkpoint with no news writes nothing more). Says what it recorded,
 * and what it could not for want of room.
 */
let droppedSaid = false;

/** A new session of the ledger: the room warning may be said again. */
export function resetAckOwedWarning(): void {
  droppedSaid = false;
}

export function stageAckOwed(userId: string, owed: readonly string[]): void {
  const encoded = encodeAckOwed(owed);
  if (encoded.dropped > 0 && !droppedSaid) {
    droppedSaid = true;
    console.warn(
      `[ACK] ${encoded.dropped} owed id(s) not recorded in the checkpoint (bound ${MAX_ACK_OWED_IDS}) - the server redelivers those rows if this tab closes before their ack, and the seen ledger heals them`
    );
  }
  if (encoded.value === (readStateLedger(userId, STATE_LEDGER.ackOwed) ?? null)) return;
  stageStateLedger(userId, STATE_LEDGER.ackOwed, encoded.value);
  console.log(
    `[ACK] checkpoint records ${encoded.kept} queue id(s) whose ack is not confirmed yet`
  );
}
