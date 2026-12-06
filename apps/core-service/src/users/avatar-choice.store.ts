import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AvatarChoice } from './entities/avatar-choice.entity';

/**
 * The one thing Canari remembers of a member's profile-photo choice: "show no photo". Any other
 * choice is made at MiGallery, which serves it through the avatar route Canari already proxies, so a
 * member with no row is served exactly as before. Rows: `avatar_choices` (migration 043).
 */
@Injectable()
export class AvatarChoiceStore {
  private readonly logger = new Logger(AvatarChoiceStore.name);

  constructor(@InjectRepository(AvatarChoice) private readonly rows: Repository<AvatarChoice>) {}

  /** Which of `userIds` chose "no photo" (members with no row are not in the set). */
  async noneAmong(userIds: readonly string[]): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const found = await this.rows.find({ where: { userId: In([...userIds]) } });
    return new Set(found.map((row) => row.userId));
  }

  /** Records "no photo": the gallery is never asked for this member again, until they undo it. */
  async saveNone(userId: string): Promise<void> {
    this.logger.log(`[AVATAR_CHOICE] ${userId.slice(0, 8)}: no photo chosen`);
    await this.rows.upsert({ userId, mode: 'none', updatedAt: new Date() }, ['userId']);
  }

  /** Back to MiGallery's own choice or pick: the row is deleted, which is what "chose nothing" means. */
  async clear(userId: string): Promise<void> {
    this.logger.log(`[AVATAR_CHOICE] ${userId.slice(0, 8)}: back to the gallery's photo`);
    await this.rows.delete({ userId });
  }
}
