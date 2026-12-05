import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/**
 * THE OUTBOX'S SLOT NAMES, AND WHAT A KEY ALONE SAYS (`mailOutbox.svelte.ts`, D14). A slot is
 * `<sequence>:<kind>:<id>`: the sequence orders the owed items, the kind says a send from an action
 * without opening the sealed entry. Kept apart from the outbox so the Canari sign-out (`auth.ts`) can
 * count the owed sends without importing the mail client's graph, as `mailSignOut.ts` does.
 */

/** What an outbox slot holds. */
export type OutboxSlotKind = 'send' | 'act';

/** The slot of the `sequence`-th owed item. */
export function outboxSlot(sequence: number, kind: OutboxSlotKind, id: string): string {
  return `${String(sequence).padStart(12, '0')}:${kind}:${id}`;
}

/** The sequence of `slot` (0 when it is not one this build names). */
export function outboxSlotSequence(slot: string): number {
  const n = Number(slot.split(':')[0]);
  return Number.isSafeInteger(n) ? n : 0;
}

/** The kind of `slot`, read from its name. */
export function outboxSlotKind(slot: string): OutboxSlotKind | null {
  const kind = slot.split(':')[1];
  return kind === 'send' || kind === 'act' ? kind : null;
}

/** The slots of `userId`'s outbox, oldest first, read from the keys alone. */
export function outboxSlots(userId: string, storage: Storage = localStorage): string[] {
  const prefix = ACCOUNT_KEY.mailOutbox(userId, '');
  const found: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(prefix)) found.push(key.slice(prefix.length));
  }
  return found.sort();
}

/** Every account's outbox key starts with this (the builder's `<id>:<slot>` both empty, one colon less). */
const EVERY_OUTBOX = ACCOUNT_KEY.mailOutbox('', '').slice(0, -1);

/**
 * How many sends are on this device and not answered (owed or held), EVERY ACCOUNT's: exactly what
 * a chosen Canari sign-out erases (`clearLocalDrafts` sweeps the outbox prefix of every account), said
 * in its confirmation before it does. Read from the keys alone: the PIN gate's sign-out has no key.
 */
export function owedMailSendCountOnDevice(storage: Storage = localStorage): number {
  let count = 0;
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(EVERY_OUTBOX) && /:\d{12}:send:/.test(key)) count++;
  }
  return count;
}
