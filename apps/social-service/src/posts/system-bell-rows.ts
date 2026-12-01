import type { EntityManager } from 'typeorm';
import { recipientsWithCategoryOn } from '../push/notification-category';
import type { NotificationType } from '../push/notification-client-floor';
import { PostNotification } from './entities/post-notification.entity';
import { SYSTEM_ACTOR_NAME } from './post-notifications.service';

/** Who a platform notice names as its actor: nobody acted on the reader, the platform tells. */
export const SYSTEM_ACTOR_ID = 'system';

/** One platform notice, written as one bell row per recipient. */
export interface SystemBellRows {
  type: NotificationType;
  /** What the row is about (a form, an association): what its bell gate re-asks. */
  postId: string;
  /** The row's one piece of data (a title, a name); the client builds the sentence around it. */
  text: string;
  /** The structured facts the gate and the client read. */
  meta: Record<string, unknown>;
  recipients: readonly string[];
}

/**
 * Writes a PLATFORM notice's bell rows (actor `system`, no push) INSIDE the caller's transaction, so
 * the claim that decided it and its rows commit together: a notice is told if and only if its claim
 * exists, and a process dying between the two loses neither. The recipients a switched-off category
 * withholds are dropped first (`recipientsWithCategoryOn`). Answers how many rows were written.
 *
 * The one writer of the notices claimed by a sweep or a transition - the question put to a form left
 * open, the delegation request, the cash queue - where `PostNotificationsService.createNotifications`
 * writes outside any transaction of the caller's.
 */
export async function writeSystemBellRows(m: EntityManager, rows: SystemBellRows): Promise<number> {
  const recipients = await recipientsWithCategoryOn(m, rows.type, rows.recipients);
  if (recipients.length === 0) return 0;
  await m.save(
    PostNotification,
    recipients.map((recipientId) =>
      m.create(PostNotification, {
        recipientId,
        type: rows.type,
        postId: rows.postId,
        actorId: SYSTEM_ACTOR_ID,
        actorName: SYSTEM_ACTOR_NAME,
        text: rows.text,
        meta: rows.meta,
      })
    )
  );
  return recipients.length;
}
