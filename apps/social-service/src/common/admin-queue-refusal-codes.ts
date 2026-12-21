/**
 * THE STABLE `code` OF THE REFUSALS OF THE ADMIN QUEUES (SEEN MARKERS AND THE QUEUE GATE).
 *
 * Each used to be a bare English sentence thrown at one site, so a client could tell it from another
 * only by its prose. A code is a TYPE: the client words it (or ignores it) by the code and never reads
 * the sentence. One code per cause, additive, never renamed. The row is `[status, sentence]`: the
 * status is the one the exception class carries and the sentence is the dev-facing English old
 * clients already read, kept for logs. A site with a dynamic detail passes it as `message`; the code
 * does not move. No code here repeats one of another registry (`refusal-body.spec.ts` checks it).
 */
import { defineRefusals } from './refusal-body';

export const ADMIN_QUEUE_REFUSALS = {
  ADMIN_QUEUE_IDS_INVALID: [400, '"ids" must be a list of at most ... ids'],
  ADMIN_QUEUE_NO_SEEN_MARKER: [400, 'No seen marker for the queue "..."'],
  ADMIN_QUEUE_NOT_OPEN: [403, 'The ... queue is not open to this account'],
} as const;

export type AdminQueueRefusalCode = keyof typeof ADMIN_QUEUE_REFUSALS;

/**
 * Builds the body of a refusal of the admin queues (seen markers and the queue gate).
 *
 * @param code A key of `ADMIN_QUEUE_REFUSALS`; it decides the status and the default sentence.
 * @param message A site's own sentence (a key, a number) for logs, when it must say more.
 */
export const adminQueueRefusal = defineRefusals(ADMIN_QUEUE_REFUSALS);
