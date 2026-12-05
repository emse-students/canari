/**
 * The ONE reading of a base-store answer, from either door that stores an external-join base:
 * chat-delivery's `POST /api/mls/group-info` (a conversation) and social-service's distribution-group
 * route (a key group), which forwards delivery's answer.
 *
 * `stored` is `true` only for the literal `true`. `refused` is the one `stored: false` that names its
 * cause, read from the server's typed field (`base_ahead_of_group`) into the client's own word -
 * never from a message, and never from a word this build does not know (that is a plain
 * `stored: false`, the monotonic rule's answer).
 */

/** Why the server refused a base, when it names a cause: the stored base never runs ahead of the group. */
export type BaseStoreRefusal = 'base-ahead-of-group';

/** A base-store answer, typed. */
export type BaseStoreAnswer = { stored: boolean; refused?: BaseStoreRefusal };

/** Reads a base-store answer's JSON body into {@link BaseStoreAnswer}. */
export function readBaseStoreAnswer(data: unknown): BaseStoreAnswer {
  const body = (data ?? null) as { stored?: unknown; refused?: unknown } | null;
  const stored = body?.stored === true;
  return !stored && body?.refused === 'base_ahead_of_group'
    ? { stored, refused: 'base-ahead-of-group' }
    : { stored };
}
