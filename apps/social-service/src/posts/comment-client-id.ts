import { ConflictException, GoneException } from '@nestjs/common';

/**
 * A COMMENT SENT TWICE IS ONE COMMENT: the id is the client's, so a resend is recognised by DURABLE
 * STATE (the stored row's id), never by a time window or a content match. The same rule as a
 * queued post's (`post-client-id.ts`), for the app's background publish queue, which sends a
 * comment that carries a picture after the picture is uploaded and sends it again when an answer
 * was lost.
 *
 * A DELETED COMMENT STAYS DELETED. A comment lives inside its post's `jsonb` array, so no row
 * delete can leave a tombstone: the author's delete and the queue's withdrawal write the id to
 * `deleted_comment_ids` (migration 199), and a create under such an id is a 410.
 *
 * WHO MAY REPLAY. Only the writer the row was written for: the same id from anyone else is a 409.
 * The id is a random UUIDv4, so that answer is an existence oracle on an unguessable value.
 */
export type CommentClientIdVerdict = 'create' | 'replay';

/**
 * What an add carrying a client id must do, given the comment already stored under that id (or
 * none) and whether that id belongs to a comment that was deleted.
 *
 * @throws ConflictException when the id belongs to another writer's comment.
 * @throws GoneException when no comment holds the id and a deleted one did.
 */
export function commentClientIdVerdict(
  existing: { userId?: string | null } | null,
  deleted: boolean,
  writerId: string
): CommentClientIdVerdict {
  if (existing) {
    if (existing.userId === writerId) return 'replay';
    throw new ConflictException('This comment id is already taken');
  }
  if (deleted) throw new GoneException('This comment was deleted');
  return 'create';
}

/** Matches the ids a tombstone may hold: only a client-minted (uuid) id is ever written. */
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The ids of `ids` a tombstone may hold (uuid-shaped: server-minted ones are too, others are skipped). */
export function tombstonableCommentIds(ids: readonly string[]): string[] {
  return ids.filter((id) => UUID_SHAPE.test(id));
}
