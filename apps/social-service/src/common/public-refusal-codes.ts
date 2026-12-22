/**
 * THE STABLE `code` OF THE REFUSALS OF THE PUBLIC (UNAUTHENTICATED) ROUTES.
 *
 * Each used to be a bare English sentence thrown at one site, so a client could tell it from another
 * only by its prose. A code is a TYPE: the client words it (or ignores it) by the code and never reads
 * the sentence. One code per cause, additive, never renamed. The row is `[status, sentence]`: the
 * status is the one the exception class carries and the sentence is the dev-facing English old
 * clients already read, kept for logs. A site with a dynamic detail passes it as `message`; the code
 * does not move. No code here repeats one of another registry (`refusal-body.spec.ts` checks it).
 */
import { defineRefusals } from './refusal-body';

export const PUBLIC_REFUSALS = {
  PUBLIC_SLUG_AND_SUB_REQUIRED: [400, 'assoSlug and sub are required'],
  PUBLIC_CARTE_NOT_FOUND: [404, 'No published carte for this space'],
  PUBLIC_POST_IMAGE_NOT_FOUND: [404, 'Post image not found'],
  PUBLIC_API_KEY_INVALID: [403, 'Forbidden'],
} as const;

export type PublicRefusalCode = keyof typeof PUBLIC_REFUSALS;

/**
 * Builds the body of a refusal of the public (unauthenticated) routes.
 *
 * @param code A key of `PUBLIC_REFUSALS`; it decides the status and the default sentence.
 * @param message A site's own sentence (a key, a number) for logs, when it must say more.
 */
export const publicAreaRefusal = defineRefusals(PUBLIC_REFUSALS);
