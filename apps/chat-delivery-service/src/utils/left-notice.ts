import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

/** The `code` of {@link LeftNoticeIdInUseException}. */
export const LEFT_NOTICE_ID_IN_USE = 'LEFT_NOTICE_ID_IN_USE';

/**
 * 409 - the `leftNotice` id of a self-leave already names a message SOMEBODY ELSE sent into the
 * group. A departure recorded under it would be drawn in that message's place on a device that does
 * not hold the message yet. Our client mints a fresh id for every leave, so only a forged request
 * meets this.
 */
export class LeftNoticeIdInUseException extends ConflictException {
  constructor() {
    super({
      code: LEFT_NOTICE_ID_IN_USE,
      message: 'leftNotice already names a message of this group',
    });
  }
}

/**
 * What the server's receipts (`SentFrameReceipt`) say about a self-leave's notice id: `fresh` (no
 * message of the group bears it) or `delivered` (the leaver's own send was accepted, so the members
 * get the signed notice and no departure is owed - the case of an answer lost on the way back).
 * Receipts are the only message ids the server holds, and it holds them for the retention window.
 *
 * @throws {LeftNoticeIdInUseException} another sender's message bears the id.
 */
export async function readLeftNoticeId(
  manager: EntityManager,
  groupId: string,
  userId: string,
  noticeId: string
): Promise<'fresh' | 'delivered'> {
  const rows = (await manager.query(
    `SELECT "senderId" FROM dm_sent_frame_receipt WHERE "groupId" = $1::uuid AND "messageId" = $2`,
    [groupId, noticeId]
  )) as Array<{ senderId: string }>;
  if (rows.some((r) => r.senderId.toLowerCase() !== userId.toLowerCase())) {
    throw new LeftNoticeIdInUseException();
  }
  return rows.length > 0 ? 'delivered' : 'fresh';
}
