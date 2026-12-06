import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AvatarChoice } from './entities/avatar-choice.entity';

/** The square a member cut, per-mille integers (see `AvatarChoice`). */
export interface AvatarCrop {
  readonly x: number;
  readonly y: number;
  readonly s: number;
}

/**
 * What the proxy needs to know about one member's choice. A member with no row chose nothing: the
 * automatic pick stays, and that absence is `null` here, never a `mode` of its own.
 */
export type AvatarChoiceRead =
  | { readonly mode: 'none' }
  | {
      readonly mode: 'photo';
      readonly assetId: string;
      readonly crop: AvatarCrop;
      /** MiGallery already said once that this photo is gone. */
      readonly lapsed: boolean;
    };

/** The one cache key of a chosen square, so a changed choice can never be answered from the old one. */
export function chosenCacheKey(userId: string, assetId: string, crop: AvatarCrop): string {
  return `${userId}|${assetId}:${crop.x}:${crop.y}:${crop.s}`;
}

/** Rows of `avatar_choices`: reads for the proxy, writes for the member's own gestures. */
@Injectable()
export class AvatarChoiceStore {
  private readonly logger = new Logger(AvatarChoiceStore.name);

  constructor(@InjectRepository(AvatarChoice) private readonly rows: Repository<AvatarChoice>) {}

  private static read(row: AvatarChoice | null): AvatarChoiceRead | null {
    if (!row) return null;
    if (row.mode === 'none') return { mode: 'none' };
    if (row.assetId === null || row.cropX === null || row.cropY === null || row.cropSize === null) {
      // The table's CHECK forbids it; reading it as "chose nothing" keeps a face drawn rather than failing a render.
      return null;
    }
    return {
      mode: 'photo',
      assetId: row.assetId,
      crop: { x: row.cropX, y: row.cropY, s: row.cropSize },
      lapsed: row.lapsedAt !== null,
    };
  }

  /** The member's choice, or `null` when they chose nothing. */
  async choiceOf(userId: string): Promise<AvatarChoiceRead | null> {
    return AvatarChoiceStore.read(await this.rows.findOne({ where: { userId } }));
  }

  /** The choices of several members at once (the presence list), by id; members who chose nothing are absent. */
  async choicesOf(userIds: readonly string[]): Promise<Map<string, AvatarChoiceRead>> {
    const out = new Map<string, AvatarChoiceRead>();
    if (userIds.length === 0) return out;
    for (const row of await this.rows.find({ where: { userId: In([...userIds]) } })) {
      const read = AvatarChoiceStore.read(row);
      if (read) out.set(row.userId, read);
    }
    return out;
  }

  /** Records the member's photo and square; clears any earlier lapse. */
  async savePhoto(userId: string, assetId: string, crop: AvatarCrop): Promise<void> {
    this.logger.log(`[AVATAR_CHOICE] ${userId.slice(0, 8)}: photo chosen`);
    await this.rows.upsert(
      {
        userId,
        mode: 'photo',
        assetId,
        cropX: crop.x,
        cropY: crop.y,
        cropSize: crop.s,
        lapsedAt: null,
        updatedAt: new Date(),
      },
      ['userId']
    );
  }

  /** Records "no photo": the automatic pick never comes back for this member. */
  async saveNone(userId: string): Promise<void> {
    this.logger.log(`[AVATAR_CHOICE] ${userId.slice(0, 8)}: no photo chosen`);
    await this.rows.upsert(
      {
        userId,
        mode: 'none',
        assetId: null,
        cropX: null,
        cropY: null,
        cropSize: null,
        lapsedAt: null,
        updatedAt: new Date(),
      },
      ['userId']
    );
  }

  /** Back to the automatic pick: the row is deleted, which is what "chose nothing" means. */
  async clear(userId: string): Promise<void> {
    this.logger.log(`[AVATAR_CHOICE] ${userId.slice(0, 8)}: back to the automatic photo`);
    await this.rows.delete({ userId });
  }

  /**
   * MiGallery said the chosen photo is gone. Logged ONCE at info (the transition), never per request,
   * and nothing else is picked in its place: the initials are the whole answer (owner, 2026-12-06).
   */
  async markLapsed(userId: string): Promise<void> {
    const changed = await this.rows
      .createQueryBuilder()
      .update(AvatarChoice)
      .set({ lapsedAt: () => 'now()' })
      .where('"userId" = :userId AND "mode" = \'photo\' AND "lapsedAt" IS NULL', { userId })
      .execute();
    if ((changed.affected ?? 0) > 0) {
      this.logger.log(
        `[AVATAR_CHOICE] ${userId.slice(0, 8)}: the chosen photo is gone from MiGallery (deleted, hidden or face consent withdrawn) - initials drawn, no other photo picked`
      );
    }
  }

  /** The chosen photo is served again (a face re-matched): the lapse is over. */
  async clearLapse(userId: string): Promise<void> {
    const changed = await this.rows
      .createQueryBuilder()
      .update(AvatarChoice)
      .set({ lapsedAt: null })
      .where('"userId" = :userId AND "lapsedAt" IS NOT NULL', { userId })
      .execute();
    if ((changed.affected ?? 0) > 0) {
      this.logger.log(`[AVATAR_CHOICE] ${userId.slice(0, 8)}: the chosen photo is served again`);
    }
  }
}
