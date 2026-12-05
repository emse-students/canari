import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import { sealedDraftStore } from '$lib/utils/sealedDraftStore';
import type { ConversationSummary, MailAccount, MailConversation, MailFolder } from './mailTypes';

/**
 * THE SCHOOL MAILBOX, KEPT ON THE DEVICE (decision 14 of `docs/wiki/decisions/owner-decisions-of-2026-11-30.md`;
 * `docs/wiki/mail-client.md` D13; offline rows 45 and 48).
 *
 * What the mail screens drew last, so that the mailbox opens on something without the network: the
 * account, its folder tree, the latest {@link MAIL_COPY_LIST_SIZE} conversations of each folder opened
 * (the first page, as the server answered it), and the threads opened, newest-opened kept first
 * within a byte budget. The screens DRAW IT FIRST and replace it by the server's answer - the
 * community list's rule (`workspaceSnapshot.ts`) - so it is never a fallback for a failed read.
 *
 * SEALED under the device key exactly like the remembered password and the mail being written: one
 * entry per slot, through the shared sealed store (`$lib/utils/sealedDraftStore`), whose plaintext names
 * the Canari account, the slot AND the mailbox - a copy of one mailbox never opens as another's, and is
 * removed when it is tried. Keys hold only Zimbra's item ids and a sequence number, never a subject or
 * an address.
 *
 * ERASED with the mailbox: the mailbox sign-out (`MailSession.signOut`), a closed account (D8, the
 * allowlist of `mailLocalData.ts`), every Canari sign-out (`localDraftErase.ts`) and the account
 * deletion (`accountLocalKeys.ts`); re-sealed by every device key change (`pinChange.ts`).
 */

const store = sealedDraftStore({ keyOf: ACCOUNT_KEY.mailLocalCopy, label: 'mail copy' });

/** The conversations kept per folder: the first page the list loads (decision 14: "~50 per folder"). */
export const MAIL_COPY_LIST_SIZE = 50;
/** A thread whose plaintext is longer than this is not kept: one long mail must not evict the rest. */
export const MAIL_COPY_THREAD_MAX_CHARS = 256 * 1024;
/**
 * The characters the kept THREADS may take in storage, sealed: the oldest-opened go first. Bounded
 * because `localStorage` is shared with every other store of the app (a few MiB per origin).
 */
export const MAIL_COPY_THREADS_BUDGET_CHARS = 1_500_000;

const THREAD = 'thread:';
/** A sealed entry is base64 of the plaintext plus its envelope: the estimate an eviction plans with. */
const sealedSize = (plainChars: number) => Math.ceil(plainChars * 1.4) + 256;

/** The device copy of ONE mailbox of ONE Canari account. Every read resolves `null` when nothing is kept. */
export interface MailCopy {
  saveAccount(account: MailAccount): Promise<void>;
  loadAccount(): Promise<MailAccount | null>;
  saveFolders(folders: MailFolder[]): Promise<void>;
  loadFolders(): Promise<MailFolder[] | null>;
  /** Keeps the first {@link MAIL_COPY_LIST_SIZE} conversations of `folderId`, as listed now. */
  saveList(folderId: string, items: readonly ConversationSummary[]): Promise<void>;
  loadList(folderId: string): Promise<ConversationSummary[] | null>;
  /** Keeps `conversation` as the newest-opened thread, evicting the oldest-opened past the budget. */
  saveThread(conversation: MailConversation): Promise<void>;
  loadThread(id: string): Promise<MailConversation | null>;
  /** Forgets the kept threads of `ids` (a conversation deleted for good). */
  dropThreads(ids: readonly string[]): void;
}

/** The thread entries of `userId`: key, opening sequence, conversation id. */
function threadEntries(
  userId: string,
  storage: Storage
): { key: string; seq: number; id: string }[] {
  const prefix = ACCOUNT_KEY.mailLocalCopy(userId, THREAD);
  return store
    .keys(userId, storage)
    .filter((key) => key.startsWith(prefix))
    .map((key) => {
      const rest = key.slice(prefix.length);
      const colon = rest.indexOf(':');
      return { key, seq: Number(rest.slice(0, colon)), id: rest.slice(colon + 1) };
    })
    .filter((e) => Number.isSafeInteger(e.seq) && e.id.length > 0);
}

const isArray = (v: unknown): v is unknown[] => Array.isArray(v);

/** The value read back, when it is a conversation as this build writes it. */
function asConversation(raw: unknown): MailConversation | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const c = raw as Record<string, unknown>;
  return typeof c.id === 'string' && isArray(c.messages) ? (raw as MailConversation) : null;
}

/**
 * The copy of `mailbox` for `userId`, sealed under the key `deviceKey()` returns (`null` while the
 * Canari session is locked: nothing is then read or written).
 */
export function mailCopyFor(
  userId: string,
  deviceKey: () => string | null,
  mailbox: string,
  storage: Storage = localStorage
): MailCopy {
  const binding = mailbox.trim().toLowerCase();

  async function save(slot: string, value: unknown): Promise<void> {
    const key = deviceKey();
    if (!key) {
      Log.d('MAIL-COPY', 'the device key is not held - nothing kept');
      return;
    }
    await store.save(userId, key, slot, binding, value, storage);
  }

  async function load(slot: string): Promise<unknown | null> {
    const key = deviceKey();
    if (!key) return null;
    return store.load(userId, key, slot, binding, storage);
  }

  return {
    saveAccount: (account) => save('account', account),
    async loadAccount() {
      const raw = await load('account');
      return typeof raw === 'object' &&
        raw !== null &&
        typeof (raw as MailAccount).address === 'string'
        ? (raw as MailAccount)
        : null;
    },
    saveFolders: (folders) => save('folders', folders),
    async loadFolders() {
      const raw = await load('folders');
      return isArray(raw) ? (raw as MailFolder[]) : null;
    },
    saveList: (folderId, items) => save(`list:${folderId}`, items.slice(0, MAIL_COPY_LIST_SIZE)),
    async loadList(folderId) {
      const raw = await load(`list:${folderId}`);
      return isArray(raw) ? (raw as ConversationSummary[]) : null;
    },

    async saveThread(conversation) {
      const plain = JSON.stringify(conversation).length;
      const entries = threadEntries(userId, storage);
      // An older copy of the same thread is replaced, never kept beside the new one.
      for (const e of entries.filter((e) => e.id === conversation.id)) {
        store.clear(userId, `${THREAD}${e.seq}:${e.id}`, storage);
      }
      if (plain > MAIL_COPY_THREAD_MAX_CHARS) {
        Log.d('MAIL-COPY', `a thread of ${plain} characters is over the cap - not kept`);
        return;
      }
      const others = entries.filter((e) => e.id !== conversation.id).sort((a, b) => a.seq - b.seq);
      let used = others.reduce((sum, e) => sum + (storage.getItem(e.key)?.length ?? 0), 0);
      const needed = sealedSize(plain);
      let evicted = 0;
      while (others.length > 0 && used + needed > MAIL_COPY_THREADS_BUDGET_CHARS) {
        const oldest = others.shift()!;
        used -= storage.getItem(oldest.key)?.length ?? 0;
        store.clear(userId, `${THREAD}${oldest.seq}:${oldest.id}`, storage);
        evicted++;
      }
      if (evicted > 0)
        Log.d('MAIL-COPY', `${evicted} oldest-opened thread(s) evicted for the budget`);
      const seq = Math.max(0, ...entries.map((e) => e.seq)) + 1;
      await save(`${THREAD}${seq}:${conversation.id}`, conversation);
    },

    async loadThread(id) {
      const newest = threadEntries(userId, storage)
        .filter((e) => e.id === id)
        .sort((a, b) => b.seq - a.seq)[0];
      if (!newest) return null;
      return asConversation(await load(`${THREAD}${newest.seq}:${newest.id}`));
    },

    dropThreads(ids) {
      for (const e of threadEntries(userId, storage)) {
        if (ids.includes(e.id)) store.clear(userId, `${THREAD}${e.seq}:${e.id}`, storage);
      }
    },
  };
}

/** Every `localStorage` key of `userId`'s mailbox copy. */
export function mailLocalCopyKeys(userId: string, storage: Storage = localStorage): string[] {
  return store.keys(userId, storage);
}

/** Forgets the whole copy of `userId` (a mailbox sign-out, a closed mailbox); wins over writes in flight. */
export function eraseMailLocalCopy(userId: string, storage: Storage = localStorage): string[] {
  return store.erase(userId, storage);
}

/** Re-seals the copy of `userId` under the new device key - a step of every key change. */
export function resealMailLocalCopy(
  userId: string,
  oldDeviceKeyB64: string,
  newDeviceKeyB64: string,
  log: (msg: string) => void,
  storage: Storage = localStorage
): Promise<void> {
  return store.reseal(userId, oldDeviceKeyB64, newDeviceKeyB64, log, storage);
}
