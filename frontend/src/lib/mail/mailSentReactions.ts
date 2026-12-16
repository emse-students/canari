import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';

/**
 * THE LEDGER OF REACTIONS THE SERVER ANSWERED (owner, 2026-12-16: a reaction to a mail already sent
 * is shown as sent and is never sent twice, the mail reopened included).
 *
 * The durable fact is "the mailbox answered the send of THIS reaction", written by the outbox the
 * moment it does (`MailOutbox`), before the owed entry is removed - never a timer, never the
 * disappearance of a pending pill. It is keyed by the reaction's `suid` (`reactionSuid`: a hash of the
 * target's Message-ID and the emoji), so nothing readable is kept: no address, no subject. The other
 * durable fact is the mailbox itself - the thread folds the account's own reaction into a chip, which
 * the screen also reads - so a reaction sent from another device is known too.
 *
 * Plain `localStorage`, account-scoped, erased with the rest of the mail data (D8,
 * `mailLocalData.ts`). Capped at {@link MAX_SENT_REACTIONS}, the oldest forgotten first: the chip of
 * the thread takes over for what the ledger no longer remembers.
 */

/** How many answered reactions a device remembers. */
export const MAX_SENT_REACTIONS = 2000;

/** The remembered `suid`s of `userId`, oldest first. An unreadable record is logged and read as empty. */
export function readSentReactions(userId: string, storage: Storage = localStorage): string[] {
  const raw = storage.getItem(ACCOUNT_KEY.mailSentReactions(userId));
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((x) => typeof x === 'string')) return parsed;
    Log.w(
      'MAIL-REACTION',
      'ERROR: the ledger of sent reactions is not a list of ids - read as empty'
    );
  } catch (err) {
    Log.w(
      'MAIL-REACTION',
      'ERROR: the ledger of sent reactions is unreadable - read as empty',
      err
    );
  }
  return [];
}

/**
 * Adds `suid` to the ledger and returns the list now held. A write the storage refuses is logged at
 * ERROR and the list is still returned (the screen then knows it for this document).
 */
export function recordSentReaction(
  userId: string,
  suid: string,
  storage: Storage = localStorage
): string[] {
  const held = readSentReactions(userId, storage);
  if (held.includes(suid)) return held;
  const next = [...held, suid].slice(-MAX_SENT_REACTIONS);
  try {
    storage.setItem(ACCOUNT_KEY.mailSentReactions(userId), JSON.stringify(next));
    Log.d('MAIL-REACTION', 'a sent reaction is recorded on this device');
  } catch (err) {
    Log.w('MAIL-REACTION', 'ERROR: a sent reaction could not be recorded (storage refused)', err);
  }
  return next;
}
