/**
 * The fill page's two calls into the answer-copy flow (`answerCopy.ts`), bound to the signed-in
 * session: queue the copy of an anonymous answer just sent, and read it back on a later visit.
 * Both are no-ops without a session (no account, no device key, no store): a copy is never a reason
 * to refuse or undo an answer.
 */
import { globalSession } from '$lib/stores/globalChatSingleton.svelte';
import { answerCopyStore } from '$lib/forms/answerCopyStore';
import {
  announceAnswerCopyQueued,
  answerCopyMessageId,
  answerCopyText,
  queueAnswerCopy,
  readAnswerCopy,
  SINGLE_ANSWER_NONCE,
  type AnswerCopyItem,
} from '$lib/forms/answerCopy';
import { envelopeBodyText } from '$lib/envelope';
import { ownStoredMessage } from '$lib/utils/chat/ownStoredMessage';
import { appendLog } from '$lib/utils/sessionLog';

/**
 * Queues the copy of an anonymous answer the server now holds. `single`: the form takes one answer
 * per member, so the copy has a fixed nonce and can be read back; otherwise each answer gets its own.
 */
export async function queueAnonymousAnswerCopy(
  form: { id: string; title: string },
  items: readonly AnswerCopyItem[],
  answers: Record<string, unknown>,
  single: boolean
): Promise<void> {
  const userId = globalSession.userId;
  const deviceKeyB64 = globalSession.deviceKeyB64;
  if (!userId || !deviceKeyB64) {
    appendLog('[FORM-ANSWER-COPY] no session to seal a copy under - none kept');
    return;
  }
  await queueAnswerCopy(
    {
      store: answerCopyStore(userId),
      userId,
      deviceKeyB64,
      log: appendLog,
      announce: announceAnswerCopyQueued,
    },
    form.id,
    single ? SINGLE_ANSWER_NONCE : crypto.randomUUID(),
    answerCopyText(form.title, items, answers)
  );
}

/** The copy of this account's single answer to anonymous form `formId`, or null. */
export async function readOwnAnonymousAnswerCopy(formId: string): Promise<string | null> {
  const userId = globalSession.userId;
  const deviceKeyB64 = globalSession.deviceKeyB64;
  const storage = globalSession.storage;
  if (!userId || !deviceKeyB64) return null;
  const id = await answerCopyMessageId(userId, formId, SINGLE_ANSWER_NONCE);
  return readAnswerCopy(
    {
      store: answerCopyStore(userId),
      deviceKeyB64,
      outboxText: async (messageId) =>
        storage
          ? ((await storage.getOutboxEntry(messageId, deviceKeyB64, { withFile: false }))?.text ??
            null)
          : null,
      storedText: async (messageId) => {
        const row = storage
          ? await ownStoredMessage(storage, messageId, userId, deviceKeyB64)
          : null;
        return row ? envelopeBodyText(row.content) : null;
      },
      log: appendLog,
    },
    id
  );
}
