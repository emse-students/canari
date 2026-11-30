import { liveDeviceKey, withDeviceKeyHeld } from '$lib/db/deviceKeyGate';
import { openSealedBytes, sealBytes } from '$lib/encryption';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import { fromB64, toB64 } from './sealedMailPassword';
import type { OutgoingMessage } from './mailTypes';

/**
 * A MAIL BEING WRITTEN, KEPT ON THE DEVICE (owner, 2026-11-30, offline rule: whatever can be done
 * offline must be doable offline; decision (c) of `docs/wiki/decisions/owner-decisions-of-2026-11-30.md`).
 *
 * The composer saved a draft to the SERVER when closed, which needs the network: a close offline kept
 * the composer open, and a kill lost the text. This is the device copy of that text - recipients,
 * subject and body - written as it is typed and erased when the server holds the message (sent, or
 * saved as a draft).
 *
 * SEALED under the device key like the remembered mailbox password (`sealedMailPassword.ts`: the same
 * `sealBytes`, the same gate, re-sealed by every device key change), because a school mail is private
 * text that must not sit in the clear in `localStorage`. The sealed plaintext names the Canari
 * account and the slot it was written for, both checked when it is opened. Attachments are NOT kept
 * (an upload id is a server-side temporary), only what was typed.
 *
 * Erased with the mail data when the mailbox is closed (`mailLocalData.ts`), at every sign-out
 * (`localDraftErase.ts` takes this prefix too) and by the account deletion
 * ({@link ACCOUNT_KEY}`.mailLocalDraft` is a swept prefix).
 */

/** The stored shape: AES-GCM under the device key, base64. */
interface SealedDraft {
  v: 1;
  iv: string;
  ct: string;
}

/** What is kept of an {@link OutgoingMessage}: the typed fields, and the ids that make a resend one send. */
export type MailLocalDraft = Pick<
  OutgoingMessage,
  'to' | 'cc' | 'bcc' | 'subject' | 'text' | 'origin' | 'draftId' | 'suid'
>;

/** The slot a composer's draft lives in: the mail it answers, or `new`. One slot per composer. */
export function mailDraftSlot(initial: Pick<OutgoingMessage, 'origin'>): string {
  return initial.origin ? `${initial.origin.kind}:${initial.origin.messageId}` : 'new';
}

/** The typed fields of a message, for the sealed copy. */
export function localDraftOf(message: OutgoingMessage): MailLocalDraft {
  const { to, cc, bcc, subject, text, origin, draftId, suid } = message;
  return { to, cc, bcc, subject, text, origin, draftId, suid };
}

function readSealed(store: Storage, key: string): SealedDraft | null {
  const raw = store.getItem(key);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SealedDraft>;
    if (parsed.v === 1 && typeof parsed.iv === 'string' && typeof parsed.ct === 'string') {
      return parsed as SealedDraft;
    }
  } catch {
    // Reported by the caller with the other shape refusal.
  }
  return null;
}

async function openWith(
  sealed: SealedDraft,
  userId: string,
  slot: string,
  deviceKeyB64: string
): Promise<MailLocalDraft | null> {
  const plain = await openSealedBytes(fromB64(sealed.ct), fromB64(sealed.iv), deviceKeyB64);
  if (!plain) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(plain)) as {
      userId?: string;
      slot?: string;
      draft?: MailLocalDraft;
    };
    if (parsed.userId === userId && parsed.slot === slot && parsed.draft) return parsed.draft;
  } catch {
    // A plaintext that is not ours: the same answer as a tag that does not verify.
  }
  return null;
}

async function writeSealed(
  store: Storage,
  userId: string,
  slot: string,
  draft: MailLocalDraft,
  deviceKeyB64: string
): Promise<void> {
  const plaintext = new TextEncoder().encode(JSON.stringify({ userId, slot, draft }));
  const { iv, cipherText } = await sealBytes(plaintext, deviceKeyB64);
  const sealed: SealedDraft = { v: 1, iv: toB64(iv), ct: toB64(cipherText) };
  store.setItem(ACCOUNT_KEY.mailLocalDraft(userId, slot), JSON.stringify(sealed));
}

/**
 * Keeps `draft`, sealed, inside the device-key gate. Never throws: a failure is LOGGED (the text is
 * still on the page, which is all the copy ever backed up).
 */
export async function saveMailLocalDraft(
  userId: string,
  deviceKeyB64: string,
  slot: string,
  draft: MailLocalDraft,
  store: Storage = localStorage
): Promise<void> {
  try {
    await withDeviceKeyHeld(userId, () =>
      writeSealed(store, userId, slot, draft, liveDeviceKey(deviceKeyB64))
    );
    Log.d('MAIL', `a mail being written is kept on this device (${slot.split(':')[0]})`);
  } catch (err) {
    Log.w('MAIL', 'ERROR: the mail being written could not be kept on this device', err);
  }
}

/**
 * The kept draft of `slot`, or `null` (none, or one this device key does not open - removed and
 * said, as a stale ciphertext has no use).
 */
export async function loadMailLocalDraft(
  userId: string,
  deviceKeyB64: string,
  slot: string,
  store: Storage = localStorage
): Promise<MailLocalDraft | null> {
  const key = ACCOUNT_KEY.mailLocalDraft(userId, slot);
  try {
    return await withDeviceKeyHeld(userId, async () => {
      if (store.getItem(key) === null) return null;
      const sealed = readSealed(store, key);
      if (!sealed) {
        Log.w('MAIL', 'ERROR: a kept mail is not an entry this build wrote - removed');
        store.removeItem(key);
        return null;
      }
      const draft = await openWith(sealed, userId, slot, liveDeviceKey(deviceKeyB64));
      if (!draft) {
        Log.w('MAIL', 'ERROR: a kept mail does not open under the device key - removed');
        store.removeItem(key);
        return null;
      }
      Log.d('MAIL', 'a mail kept on this device is restored');
      return draft;
    });
  } catch (err) {
    Log.w('MAIL', 'ERROR: the kept mail could not be read', err);
    return null;
  }
}

/** Forgets the kept draft of `slot`: the server holds the message now, or the writer discarded it. */
export function clearMailLocalDraft(
  userId: string,
  slot: string,
  store: Storage = localStorage
): void {
  const key = ACCOUNT_KEY.mailLocalDraft(userId, slot);
  if (store.getItem(key) === null) return;
  store.removeItem(key);
  Log.d('MAIL', 'the mail kept on this device is cleared');
}

/** Every `localStorage` key of `userId`'s kept mails. */
export function mailLocalDraftKeys(userId: string, store: Storage = localStorage): string[] {
  const prefix = ACCOUNT_KEY.mailLocalDraft(userId, '');
  const keys: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

/**
 * Re-seals every kept mail of `userId` from the old device key to the new one - a step of every key
 * change, beside the sealed password. IDEMPOTENT: an entry already under the new key is left, one
 * under neither (or not ours) is REMOVED and logged.
 */
export async function resealMailLocalDrafts(
  userId: string,
  oldDeviceKeyB64: string,
  newDeviceKeyB64: string,
  log: (msg: string) => void,
  store: Storage = localStorage
): Promise<void> {
  const prefix = ACCOUNT_KEY.mailLocalDraft(userId, '');
  for (const key of mailLocalDraftKeys(userId, store)) {
    const slot = key.slice(prefix.length);
    const sealed = readSealed(store, key);
    if (!sealed) {
      store.removeItem(key);
      log('[MAIL] ERROR: a kept mail is not an entry this build wrote - removed');
      continue;
    }
    const underOld = await openWith(sealed, userId, slot, oldDeviceKeyB64);
    if (underOld) {
      await writeSealed(store, userId, slot, underOld, newDeviceKeyB64);
      log('[MAIL] a kept mail is re-sealed under the new device key');
      continue;
    }
    if (await openWith(sealed, userId, slot, newDeviceKeyB64)) continue;
    store.removeItem(key);
    log('[MAIL] ERROR: a kept mail opens under neither key - removed');
  }
}
