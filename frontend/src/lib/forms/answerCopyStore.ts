/**
 * THE DEVICE-SIDE OUTBOX OF AN ANONYMOUS FORM'S ANSWER COPY (owner, 2026-11-21 "Attendre la
 * discussion", unblocked by "Mes notes" in 1.8.2): the server keeps no link between the account and
 * an anonymous answer (principle 1), so the only copy the member can have travels END TO END to
 * their own conversation with themselves. Between the send and that post the copy waits HERE.
 *
 * ONE DATABASE PER ACCOUNT, `CanariDBFormAnswerCopies_<userId>`, erased at sign-out
 * ({@link eraseAnswerCopies}) and with the account (`accountIndexedDbNames`). A row is SEALED under
 * the device key (AES-256-GCM, `encryption.ts`): the text of an answer is never written in the clear,
 * and the row names no form - the message id it is keyed by is a hash of the account, the form and a
 * nonce. The store refuses every operation once its account is no longer the one signed in, so a
 * store captured before a sign-out can neither recreate the erased database nor read it into
 * another account's session.
 *
 * `docs/wiki/frontend/modules/forms.md`, "An anonymous answer's copy in Mes notes".
 */
import { idbCommitted, idbRequest } from '$lib/db/outboxBlob';
import { IdbConnection } from '$lib/db/idbConnection';
import { currentUserId } from '$lib/stores/userState.svelte';
import { deleteIndexedDbByName } from '$lib/utils/indexedDbDelete';
import { appendLog } from '$lib/utils/sessionLog';
import { Log } from '$lib/utils/Log';

const DB_PREFIX = 'CanariDBFormAnswerCopies_';
const DB_VERSION = 1;
const COPIES = 'copies';

/** The answer copies' database for `userId` - also what the account wipe deletes. */
export function answerCopiesDbName(userId: string): string {
  return DB_PREFIX + userId;
}

/** One copy waiting for "Mes notes": its sealed text, keyed by the message id it will be posted under. */
export interface AnswerCopyRow {
  /** The derived message id (`answerCopyMessageId`): the row's key and the posted message's id. */
  id: string;
  createdAt: number;
  /** AES-GCM IV of the sealed text. */
  iv: Uint8Array;
  /** The sealed `{ text }` payload. */
  cipherText: Uint8Array;
}

/** Refused: the store's account is no longer the one signed in. */
export class AnswerCopyAccountGoneError extends Error {
  constructor(userId: string) {
    super(`the answer copies of ${userId.slice(0, 8)} belong to an account no longer signed in`);
    this.name = 'AnswerCopyAccountGoneError';
  }
}

/** The answer copies of one account. */
export class AnswerCopyStore {
  private readonly connection: IdbConnection;

  /** @param signedIn whether `userId` is the account signed in NOW (the tests inject it). */
  constructor(
    readonly userId: string,
    private readonly signedIn: () => boolean = () => currentUserId() === userId
  ) {
    this.connection = new IdbConnection({
      name: answerCopiesDbName(userId),
      version: DB_VERSION,
      upgrade: (db) => {
        if (!db.objectStoreNames.contains(COPIES)) db.createObjectStore(COPIES, { keyPath: 'id' });
      },
      // A `deleteDatabase` (sign-out, account wipe) asks every connection to go: this one ends, and
      // the module forgets it, so nothing re-creates the erased database.
      onVersionChange: (event) => {
        if (event.newVersion !== null) return 'close';
        appendLog('[FORM-ANSWER-COPY] store closed: the database is being deleted');
        if (cached === this) cached = null;
        return 'end';
      },
    });
  }

  private guard(): void {
    if (this.signedIn()) return;
    void this.connection.close();
    throw new AnswerCopyAccountGoneError(this.userId);
  }

  private async transaction(mode: IDBTransactionMode): Promise<IDBTransaction> {
    // Never `indexedDB.open` for a signed-out account: it would recreate the erased database.
    this.guard();
    const tx = await this.connection.transaction(COPIES, mode);
    this.guard();
    return tx;
  }

  /** Writes `row`, replacing the one its id held (a replayed queue names the same message). */
  async put(row: AnswerCopyRow): Promise<void> {
    Log.d('FORM-ANSWER-COPY', `queue ${row.id.slice(0, 8)}`);
    const tx = await this.transaction('readwrite');
    const done = idbCommitted(tx);
    tx.objectStore(COPIES).put(row);
    await done;
  }

  /** The row keyed `id`, or null. */
  async get(id: string): Promise<AnswerCopyRow | null> {
    const tx = await this.transaction('readonly');
    return (
      ((await idbRequest(tx.objectStore(COPIES).get(id))) as AnswerCopyRow | undefined) ?? null
    );
  }

  /** Every row this account holds, oldest first. */
  async list(): Promise<AnswerCopyRow[]> {
    const tx = await this.transaction('readonly');
    const rows = (await idbRequest(tx.objectStore(COPIES).getAll())) as AnswerCopyRow[];
    return rows.sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Deletes the row keyed `id`. */
  async delete(id: string): Promise<void> {
    Log.d('FORM-ANSWER-COPY', `delete ${id.slice(0, 8)}`);
    const tx = await this.transaction('readwrite');
    const done = idbCommitted(tx);
    tx.objectStore(COPIES).delete(id);
    await done;
  }
}

let cached: AnswerCopyStore | null = null;

/** The store of `userId`, one per realm and account. */
export function answerCopyStore(userId: string): AnswerCopyStore {
  if (cached?.userId !== userId) cached = new AnswerCopyStore(userId);
  return cached;
}

/**
 * Deletes every answer copy of `userId` (sign-out). Never rejects; a failure is logged with the
 * account's prefix.
 */
export async function eraseAnswerCopies(userId: string | null, why: string): Promise<void> {
  if (!userId) return;
  if (cached?.userId === userId) cached = null;
  if (typeof indexedDB === 'undefined') {
    Log.d('FORM-ANSWER-COPY', `copies of ${userId.slice(0, 8)}: no IndexedDB here, none stored`);
    return;
  }
  const deleted = await deleteIndexedDbByName(answerCopiesDbName(userId), 'FORM-ANSWER-COPY');
  Log.d('FORM-ANSWER-COPY', `copies of ${userId.slice(0, 8)} erased (${why}): ${deleted}`);
}
