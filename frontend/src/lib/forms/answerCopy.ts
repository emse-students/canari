/**
 * AN ANONYMOUS FORM'S ANSWER, COPIED TO ITS SENDER THROUGH "MES NOTES" (owner, 2026-11-21).
 *
 * The server keeps no link between an account and an anonymous answer (principle 1), so the member
 * can only be given their answer back by the one channel that is theirs alone: their end-to-end
 * encrypted conversation with themselves. The flow, each step replayable after a kill (idempotence
 * is durable state, never a clock; `notepadMigration.ts` is the model):
 *
 * 1. the fill page, once the server holds the answer, SEALS the answer's text into the device-side
 *    outbox ({@link queueAnswerCopy}, `answerCopyStore.ts`), under a message id DERIVED from the
 *    account, the form and a nonce ({@link answerCopyMessageId});
 * 2. the leader tab drains the outbox ({@link drainAnswerCopies}): it asks its own store first
 *    (`heldAs`) so a replay never queues twice, posts into "Mes notes" under the derived id, and
 *    deletes the row once the chat's own encrypted outbox owns the message (any settlement);
 * 3. the fill page reads the copy back by that id ({@link readAnswerCopy}): the waiting row, else
 *    the chat outbox, else the stored message.
 *
 * A single-answer form has ONE copy, so its nonce is fixed and the page finds it again; a form that
 * takes several answers gets a random nonce per answer: each is posted, none is read back (the page
 * there is a blank form for the next answer).
 *
 * `docs/wiki/frontend/modules/forms.md`, "An anonymous answer's copy in Mes notes".
 */
import { decryptData, encryptData, PayloadUnreadableError } from '$lib/encryption';
import { m } from '$lib/paraglide/messages';
import { answerText, commentText, otherText, type AnswerQuestion } from '$lib/forms/answerText';
import { isFormBlock } from '$lib/forms/formBlocks';
import type { AnswerCopyRow, AnswerCopyStore } from '$lib/forms/answerCopyStore';
import { derivedMessageId } from '$lib/utils/chat/derivedMessageId';
import type { OutboxSettlement } from '$lib/utils/chat/outbox';

/** The nonce of a form that takes ONE answer per member: the page finds its copy again. */
export const SINGLE_ANSWER_NONCE = 'single';

/** The id of the message carrying one answer copy: the same on every device and every replay. */
export async function answerCopyMessageId(
  userId: string,
  formId: string,
  nonce: string
): Promise<string> {
  return derivedMessageId(`canari-form-answer-copy:${userId}:${formId}:${nonce}`);
}

/** The questions of a form as this reader needs them. */
export type AnswerCopyItem = AnswerQuestion & {
  id: string;
  label: string;
  type?: string;
};

/**
 * The text posted into "Mes notes": a heading naming the form, then one `question: answer` line per
 * question the member answered (a question left empty is not listed; a file reads as a word, never
 * as its id). User-visible words come from Paraglide.
 */
export function answerCopyText(
  formTitle: string,
  items: readonly AnswerCopyItem[],
  answers: Record<string, unknown>
): string {
  const words = {
    file: m.form_answer_copy_file(),
    fileDeleted: m.form_answer_copy_file(),
    deletedFiles: new Set<string>(),
  };
  const lines: string[] = [];
  for (const item of items) {
    if (isFormBlock(item)) continue;
    const text = answerText(answers[item.id], item, words, null, otherText(answers, item.id));
    const comment = commentText(answers, item.id);
    if (text === '' && comment === '') continue;
    lines.push(`${item.label}: ${[text, comment].filter((part) => part !== '').join(' - ')}`);
  }
  return `${m.form_answer_copy_heading({ title: formTitle })}\n\n${lines.join('\n')}`;
}

/** What queuing and draining need that is known elsewhere (injected by the tests). */
export interface AnswerCopyQueueDeps {
  store: Pick<AnswerCopyStore, 'put'>;
  userId: string;
  deviceKeyB64: string;
  log(line: string): void;
  /** Wakes the leader tab's drain (`announceAnswerCopyQueued`). */
  announce(): void;
}

/**
 * Seals `text` and writes it to the outbox as the copy of the answer named by `(formId, nonce)`.
 * Never throws: a copy is a convenience and must never undo a sent answer; a failure is logged.
 *
 * @returns the derived message id, or null when nothing was kept.
 */
export async function queueAnswerCopy(
  deps: AnswerCopyQueueDeps,
  formId: string,
  nonce: string,
  text: string
): Promise<string | null> {
  deps.log(
    `[FORM-ANSWER-COPY] queue the copy of form ${formId.slice(0, 8)} (${nonce.slice(0, 8)})`
  );
  try {
    const id = await answerCopyMessageId(deps.userId, formId, nonce);
    const sealed = await encryptData({ text }, deps.deviceKeyB64);
    const row: AnswerCopyRow = { id, createdAt: Date.now(), ...sealed };
    await deps.store.put(row);
    deps.announce();
    return id;
  } catch (e) {
    deps.log(
      `[FORM-ANSWER-COPY] the copy could not be kept, the answer itself is sent: ${String(e)}`
    );
    return null;
  }
}

/** How one drain pass ended, for its log line and its test. */
export type AnswerCopyDrainOutcome =
  | 'empty'
  | 'drained'
  | 'waiting-for-notes'
  | 'kept'
  /** The account or key the pass was bound to is no longer the session's: nothing more was handed over. */
  | 'aborted';

/** The facts and acts one drain pass needs, each from where it is known. */
export interface AnswerCopyDrainDeps {
  store: Pick<AnswerCopyStore, 'list' | 'delete'>;
  deviceKeyB64: string;
  /** The key of a self conversation this device can post into, or why there is none yet. */
  ensureSelfConversation(): Promise<{ key: string } | { waiting: string }>;
  /** What this device's store holds of message `messageId` (`useMessaging.heldAs`); null = nothing. */
  heldAs(messageId: string): Promise<OutboxSettlement | null>;
  /** Queues `text` under `messageId` (`useMessaging.sendTextTo`). */
  send(
    text: string,
    conversationKey: string,
    messageId: string
  ): Promise<OutboxSettlement | 'not-queued' | 'gone'>;
  /**
   * Whether the account and device key this pass was BOUND to at its start are still the session's:
   * read before every row and again just before a post, so no text of the old account is ever
   * handed to a new session.
   */
  isCurrent(): boolean;
  log(line: string): void;
}

/**
 * One pass over the waiting copies. Never throws: each row is handled apart (a row that fails is
 * logged and stays for the next pass; one that can never be opened is dropped, LOGGED). A row is
 * deleted once the chat's own encrypted outbox owns the message - settled `sent`, `pending` or
 * `failed` (parked with a visible retry) - or when the chat already held it. `not-queued` and `gone`
 * keep it: nothing took the message yet.
 */
export async function drainAnswerCopies(
  deps: AnswerCopyDrainDeps
): Promise<AnswerCopyDrainOutcome> {
  let rows: AnswerCopyRow[];
  try {
    rows = await deps.store.list();
  } catch (e) {
    deps.log(`[FORM-ANSWER-COPY] the outbox could not be read, next pass: ${String(e)}`);
    return 'kept';
  }
  if (rows.length === 0) return 'empty';
  deps.log(`[FORM-ANSWER-COPY] ${rows.length} copy(ies) waiting for "Mes notes"`);
  const self = await deps.ensureSelfConversation().catch((e: unknown) => ({
    waiting: `self conversation failed: ${String(e)}`,
  }));
  if ('waiting' in self) {
    deps.log(`[FORM-ANSWER-COPY] "Mes notes" is not on this device yet (${self.waiting}) - kept`);
    return 'waiting-for-notes';
  }
  let kept = 0;
  for (const row of rows) {
    if (!deps.isCurrent()) {
      deps.log(
        '[FORM-ANSWER-COPY] the session changed under the pass - aborted, nothing more handed over'
      );
      return 'aborted';
    }
    try {
      const held = await deps.heldAs(row.id);
      let settled: OutboxSettlement | 'not-queued' | 'gone' | null = held;
      if (held === null) {
        const text = await openCopyText(row, deps.deviceKeyB64);
        if (text === null) {
          deps.log(
            `[FORM-ANSWER-COPY] ${row.id.slice(0, 8)}... can never be opened under this device key - dropped`
          );
          await deps.store.delete(row.id);
          continue;
        }
        if (!deps.isCurrent()) {
          deps.log('[FORM-ANSWER-COPY] the session changed before the post - aborted');
          return 'aborted';
        }
        settled = await deps.send(text, self.key, row.id);
      }
      deps.log(
        `[FORM-ANSWER-COPY] ${row.id.slice(0, 8)}... ${held === null ? 'queued into "Mes notes"' : 'already held here'} - ${settled}`
      );
      if (settled === 'not-queued' || settled === 'gone') {
        kept += 1;
        continue;
      }
      await deps.store.delete(row.id);
    } catch (e) {
      kept += 1;
      deps.log(`[FORM-ANSWER-COPY] ${row.id.slice(0, 8)}... not finished, next pass: ${String(e)}`);
    }
  }
  return kept === 0 ? 'drained' : 'kept';
}

/** The sealed text of a row, or null when this device key can never open it. */
async function openCopyText(row: AnswerCopyRow, deviceKeyB64: string): Promise<string | null> {
  try {
    const payload = (await decryptData(row.cipherText, row.iv, deviceKeyB64)) as { text?: unknown };
    return typeof payload.text === 'string' ? payload.text : null;
  } catch (e) {
    if (e instanceof PayloadUnreadableError) return null;
    throw e;
  }
}

/** The facts the fill page reads a copy back from. */
export interface AnswerCopyReadDeps {
  store: Pick<AnswerCopyStore, 'get'>;
  deviceKeyB64: string;
  /** The text of the chat's own queued message `id`, or null. */
  outboxText(id: string): Promise<string | null>;
  /** The text of the stored message `id` this account authored, or null. */
  storedText(id: string): Promise<string | null>;
  log(line: string): void;
}

/**
 * The copy of one answer, as text: still waiting in the outbox, else queued in the chat, else posted.
 * Null when there is none (an answer given before the copy existed, another device's). Never throws.
 */
export async function readAnswerCopy(deps: AnswerCopyReadDeps, id: string): Promise<string | null> {
  try {
    const row = await deps.store.get(id);
    if (row) {
      const text = await openCopyText(row, deps.deviceKeyB64);
      if (text !== null) return text;
    }
    return (await deps.outboxText(id)) ?? (await deps.storedText(id));
  } catch (e) {
    deps.log(
      `[FORM-ANSWER-COPY] the copy ${id.slice(0, 8)}... could not be read back: ${String(e)}`
    );
    return null;
  }
}

// ── The wake-up of the leader tab's drain ───────────────────────────────────────────────────────

const CHANNEL = 'canari-form-answer-copies';
const localListeners = new Set<() => void>();

/**
 * Tells the drain a copy was queued: this realm's listeners at once, and every other tab through a
 * BroadcastChannel (the leader tab may not be the one the member answered in).
 */
export function announceAnswerCopyQueued(): void {
  for (const listener of localListeners) listener();
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage('queued');
  channel.close();
}

/** Calls `listener` whenever a copy is queued, in this tab or another; returns the unsubscribe. */
export function onAnswerCopyQueued(listener: () => void): () => void {
  localListeners.add(listener);
  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = () => listener();
  }
  return () => {
    localListeners.delete(listener);
    channel?.close();
  };
}
