import { Injectable, Logger } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { GALLERY_CATEGORY, recipientsOptedIn } from '../push/notification-category';

/**
 * THE ONE-TIME INVITATION TO TURN ON THE MIGALLERY NEW-PHOTOS NOTICE (docs/wiki/migallery-notices.md,
 * "The invitation"; charter principles 1 and 3).
 *
 * The `gallery` category stays OFF by default. When a notice batch NAMES an account that has it off,
 * the batch cannot notify it, and the account would never learn that photos wait on MiGallery. So the
 * receiver records ONE flag for that account ({@link flagOptedOut}): a row in
 * `gallery_notice_invitations` holding the account id and nothing about the batch (no count, no
 * album, no photo, no key). The app then offers the switch ONCE, as a card on the notifications page.
 *
 * Durable state decides everything, never a clock: the row's existence is "named while opted out",
 * `answeredAt` is "answered" (accepted or dismissed), and an answered row is never reopened because
 * the flag is written by `INSERT ... ON CONFLICT DO NOTHING`.
 */
@Injectable()
export class GalleryInvitationService {
  private readonly logger = new Logger(GalleryInvitationService.name);

  constructor(private readonly db: DataSource) {}

  /**
   * Whether the card is shown to `userId`: flagged, not answered, and the category still off. An
   * account that switched the notice on by itself (Settings) is never invited to what it already
   * has. Throws on a failed read: the route answers 5xx and the app draws no card.
   */
  async shouldInvite(userId: string): Promise<boolean> {
    this.logger.debug('[GALLERY_INVITE] status read');
    const rows: { answeredAt: Date | null }[] = await this.db.query(
      `SELECT "answeredAt" FROM gallery_notice_invitations WHERE "userId" = $1`,
      [userId]
    );
    if (rows.length === 0 || rows[0].answeredAt !== null) {
      this.logger.debug(
        `[GALLERY_INVITE] no card: ${rows.length === 0 ? 'never flagged' : 'already answered'}`
      );
      return false;
    }
    const optedIn = await recipientsOptedIn(this.db, GALLERY_CATEGORY, [userId]);
    if (optedIn.length > 0) {
      this.logger.debug('[GALLERY_INVITE] no card: the account already turned the notice on');
      return false;
    }
    return true;
  }

  /**
   * Records the answer, accepted or dismissed alike (the app turns the category on itself when it
   * was accepted): the card is never shown again. Idempotent; answering with no flag is a no-op,
   * logged, and creates nothing.
   */
  async answer(userId: string): Promise<void> {
    const res: unknown = await this.db.query(
      `UPDATE gallery_notice_invitations SET "answeredAt" = now()
        WHERE "userId" = $1 AND "answeredAt" IS NULL RETURNING 1`,
      [userId]
    );
    const changed = Array.isArray(res) && Array.isArray(res[0]) ? res[0].length : 0;
    this.logger.log(
      changed > 0
        ? '[GALLERY_INVITE] answered: the card will not be shown again'
        : '[GALLERY_INVITE] answer with nothing open (already answered or never flagged): no change'
    );
  }
}

/**
 * Flags, in the caller's transaction, every known account a notice batch named while it had the
 * category off. ONE flag per account and nothing else; an existing row (open OR answered) is left
 * exactly as it is, so a replayed or later batch changes nothing. Returns how many were NEWLY flagged.
 */
export async function flagOptedOut(
  em: Pick<EntityManager, 'query'>,
  optedOutIds: readonly string[]
): Promise<number> {
  if (optedOutIds.length === 0) return 0;
  const res: unknown = await em.query(
    `INSERT INTO gallery_notice_invitations ("userId")
     SELECT u FROM unnest($1::varchar[]) AS u
     ON CONFLICT DO NOTHING RETURNING 1`,
    [[...optedOutIds]]
  );
  return Array.isArray(res) ? res.length : 0;
}
