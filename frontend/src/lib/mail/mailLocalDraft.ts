import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { sealedDraftStore } from '$lib/utils/sealedDraftStore';
import type { MailAddress, OutgoingMessage } from './mailTypes';

/**
 * A MAIL BEING WRITTEN, KEPT ON THE DEVICE (owner, 2026-11-30, offline rule: whatever can be done
 * offline must be doable offline; decision 14 of `docs/wiki/decisions/owner-decisions-of-2026-11-30.md`).
 *
 * The composer saved a draft to the SERVER when closed, which needs the network: a close offline kept
 * the composer open, and a kill lost the text. This is the device copy of that text - recipients,
 * subject and body - written as it is typed and erased when the server holds the message (sent, or
 * saved as a draft).
 *
 * SEALED under the device key by the shared store (`$lib/utils/sealedDraftStore`), because a school mail
 * is private text. THE MAILBOX IS PART OF THE SLOT AND OF THE SEALED PLAINTEXT: a school mailbox is
 * whichever one the member signs in to (their own, or a shared one), so a draft written in one is never
 * offered in another - the open refuses an address mismatch and says so. Attachments are NOT kept (an
 * upload id is a server-side temporary), only what was typed.
 *
 * Erased by the mailbox sign-out (`MailSession.signOut`), with the mail data when the mailbox is closed
 * (`mailLocalData.ts`), at every Canari sign-out and by the account deletion; re-sealed by every device
 * key change (`pinChange.ts`). The raw device key never leaves this folder: the composer is handed a
 * {@link MailDraftStore} already bound to the account, its key and its mailbox.
 */

const store = sealedDraftStore({ keyOf: ACCOUNT_KEY.mailLocalDraft, label: 'mail being written' });

/** What is kept of an {@link OutgoingMessage}: the typed fields, and the ids that make a resend one send. */
export type MailLocalDraft = Pick<
  OutgoingMessage,
  'to' | 'cc' | 'bcc' | 'subject' | 'text' | 'origin' | 'draftId' | 'suid'
> & {
  /**
   * Only a send TAKEN BACK from the outbox carries these ({@link takenBackDraftOf}): its uploads are
   * minutes old, so they are kept with the text instead of costing the reader a re-attach.
   */
  attachments?: OutgoingMessage['attachments'];
  forwardedParts?: OutgoingMessage['forwardedParts'];
};

/**
 * The slot of a composer inside its mailbox: the KIND it opened as (new, reply, reply_all, forward) and
 * the mail it answers - a reply and a reply-all to one mail are two composers, and keep two drafts.
 */
export function mailDraftSlot(
  composerKind: string,
  initial: Pick<OutgoingMessage, 'origin'>
): string {
  return `${composerKind}:${initial.origin?.messageId ?? 'new'}`;
}

/** The typed fields of a message, for the sealed copy. */
export function localDraftOf(message: OutgoingMessage): MailLocalDraft {
  const { to, cc, bcc, subject, text, origin, draftId, suid } = message;
  return { to, cc, bcc, subject, text, origin, draftId, suid };
}

/**
 * The device copy a take-back leaves of a send leaving the outbox ({@link MailOutbox.cancelSend}):
 * the typed fields plus its uploads. Written BEFORE the outbox entry is cleared, so the content is
 * never in neither place.
 */
export function takenBackDraftOf(message: OutgoingMessage): MailLocalDraft {
  return {
    ...localDraftOf(message),
    attachments: message.attachments,
    forwardedParts: message.forwardedParts,
  };
}

/** The slot a taken-back send is kept under: the one its composer reopens from. */
export function takenBackSlot(message: OutgoingMessage): string {
  return mailDraftSlot(message.origin ? message.origin.kind : 'new', message);
}

const isAddresses = (v: unknown): v is MailAddress[] =>
  Array.isArray(v) && v.every((a) => typeof a === 'object' && a !== null && 'address' in a);

/** The value read back, when it has the shape this build writes. */
function asMailDraft(raw: unknown): MailLocalDraft | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const d = raw as Record<string, unknown>;
  if (!isAddresses(d.to) || !isAddresses(d.cc) || !isAddresses(d.bcc)) return null;
  if (typeof d.subject !== 'string' || typeof d.text !== 'string') return null;
  return d as unknown as MailLocalDraft;
}

/** The composer's view of the kept mails of ONE mailbox of ONE account. */
export interface MailDraftStore {
  /** Keeps the typed message (sealed); says whether it was written. Never throws. */
  save(slot: string, draft: MailLocalDraft): Promise<boolean>;
  /** The kept draft of `slot`, or `null`. */
  load(slot: string): Promise<MailLocalDraft | null>;
  /** Forgets the draft of `slot`; wins over a write in flight. */
  clear(slot: string): void;
}

/**
 * The kept mails of `mailbox` for `userId`, sealed under the key `deviceKey()` returns (`null` while
 * the Canari session is locked: nothing is then kept, and the composer says nothing).
 */
export function mailDraftStoreFor(
  userId: string,
  deviceKey: () => string | null,
  mailbox: string,
  storage: Storage = localStorage
): MailDraftStore {
  const address = mailbox.trim().toLowerCase();
  const fullSlot = (slot: string) => `${address}|${slot}`;
  return {
    async save(slot, draft) {
      const key = deviceKey();
      if (!key) return false;
      return store.save(userId, key, fullSlot(slot), address, draft, storage);
    },
    async load(slot) {
      const key = deviceKey();
      if (!key) return null;
      return asMailDraft(await store.load(userId, key, fullSlot(slot), address, storage));
    },
    clear: (slot) => store.clear(userId, fullSlot(slot), storage),
  };
}

/** Every `localStorage` key of `userId`'s kept mails. */
export function mailLocalDraftKeys(userId: string, storage: Storage = localStorage): string[] {
  return store.keys(userId, storage);
}

/** Forgets every kept mail of `userId` (a mailbox sign-out, a closed mailbox); wins over writes in flight. */
export function eraseMailLocalDrafts(userId: string, storage: Storage = localStorage): string[] {
  return store.erase(userId, storage);
}

/** Re-seals every kept mail of `userId` under the new device key - a step of every key change. */
export function resealMailLocalDrafts(
  userId: string,
  oldDeviceKeyB64: string,
  newDeviceKeyB64: string,
  log: (msg: string) => void,
  storage: Storage = localStorage
): Promise<void> {
  return store.reseal(userId, oldDeviceKeyB64, newDeviceKeyB64, log, storage);
}
