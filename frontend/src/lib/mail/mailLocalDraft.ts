import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { sealedDraftStore } from '$lib/utils/sealedDraftStore';
import { Log } from '$lib/utils/Log';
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
  /**
   * The date (ms) of the SERVER draft this copy was typed on top of, written by a composer opened on a
   * draft ({@link RESUMED_KIND}). A draft edited elsewhere is a draft with another date (and another id:
   * every save replaces it), so a copy whose base is not the draft being opened is OLDER than the server's
   * and loses to it. `null`: the composer saved the draft itself since, and trusts the id.
   */
  basedDate?: number | null;
};

/**
 * Whether the kept copy of a resumed draft still describes the server's draft being opened: the same id
 * (a save elsewhere replaces the id) and, when the copy knows the date it was based on, the same date
 * (an edit in place). False: the server's draft is the newer one and the copy must not overwrite it.
 */
export function keptCopyIsCurrent(
  kept: Pick<MailLocalDraft, 'draftId' | 'basedDate'>,
  opened: { draftId: string | null; date: number | null }
): boolean {
  if (kept.draftId !== opened.draftId) return false;
  return kept.basedDate == null || kept.basedDate === opened.date;
}

/**
 * Moves the kept copy of `from` to `to` (written first, then the old slot is cleared, so a kill between
 * the two leaves both, never neither). Returns whether a copy moved; a copy that cannot be written stays.
 */
export async function moveKeptCopy(
  store: MailDraftStore,
  from: string,
  to: string,
  change?: Partial<MailLocalDraft>
): Promise<boolean> {
  if (from === to) return false;
  const kept = await store.load(from);
  if (!kept) return false;
  if (!(await store.save(to, { ...kept, ...change }))) {
    Log.w('MAIL-DRAFT', 'a kept copy could not move to its new slot - left where it is');
    return false;
  }
  store.clear(from);
  Log.d('MAIL-DRAFT', 'a kept copy moved to its new slot');
  return true;
}

/**
 * The slot of a composer inside its mailbox: the KIND it opened as (new, reply, reply_all, forward) and
 * the mail it answers - a reply and a reply-all to one mail are two composers, and keep two drafts.
 */
export function mailDraftSlot(
  composerKind: string,
  initial: Pick<OutgoingMessage, 'origin'> & Partial<Pick<OutgoingMessage, 'draftId'>>
): string {
  // A draft reopened from the Drafts folder is ONE composition per server draft, whatever it answers.
  if (composerKind === RESUMED_KIND && initial.draftId) return `${RESUMED_KIND}:${initial.draftId}`;
  return `${composerKind}:${initial.origin?.messageId ?? 'new'}`;
}

/** The kind of a composer opened on a draft of the server (the Drafts folder): its own slot. */
export const RESUMED_KIND = 'draft';

/**
 * ONE COMPOSITION, ONE DRAFT: when a draft is opened from the Drafts folder, a kept device copy of the
 * SAME draft written under another slot (the composer it was first typed in: new, or a reply) is the
 * newer text - the server's draft is only as old as its last save. It moves to the resumed draft's
 * slot, so the composer restores it and nothing else keeps a second copy that would later be saved
 * as a second draft. A copy of ANOTHER composition (another `draftId`, or none) is never touched.
 * The old slot is cleared only once the new one is written. Returns whether a copy moved.
 */
export async function adoptKeptCopy(
  store: MailDraftStore,
  resumed: Pick<OutgoingMessage, 'origin'> & Partial<Pick<OutgoingMessage, 'draftId'>>
): Promise<boolean> {
  const draftId = resumed.draftId;
  if (!draftId) return false;
  const to = mailDraftSlot(RESUMED_KIND, resumed);
  // The slots the composition could have been typed in: a new message, or an answer to its original.
  const from = [
    ...new Set(['new', 'reply', 'reply_all', 'forward'].map((k) => mailDraftSlot(k, resumed))),
  ];
  Log.d('MAIL-DRAFT', `looking for a kept copy of draft ${draftId} in ${from.length} slot(s)`);
  for (const slot of from) {
    if (slot === to) continue;
    const kept = await store.load(slot);
    if (!kept || kept.draftId !== draftId) continue;
    return moveKeptCopy(store, slot, to);
  }
  return false;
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
