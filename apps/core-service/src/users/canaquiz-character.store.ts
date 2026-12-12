import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { CanaquizCharacterRow } from './entities/canaquiz-character.entity';
import { validateCharacter, type CanaquizCharacter } from './canaquiz-character';

/**
 * The rows of `canaquiz_characters` (migration 048): one cosmetic choice per account. A stored spec
 * that no longer validates (the catalogue shrank, a row was edited by hand) reads as "no character",
 * never as a half-drawn one, and says so at warn.
 */
@Injectable()
export class CanaquizCharacterStore {
  private readonly logger = new Logger(CanaquizCharacterStore.name);

  constructor(
    @InjectRepository(CanaquizCharacterRow) private readonly rows: Repository<CanaquizCharacterRow>
  ) {}

  /** The characters of `userIds`, by id; an account with no (valid) row is absent. */
  async read(userIds: readonly string[]): Promise<Map<string, CanaquizCharacter>> {
    const out = new Map<string, CanaquizCharacter>();
    if (userIds.length === 0) return out;
    this.logger.debug(`[CANAQUIZ_CHARACTER] reading ${userIds.length} character(s)`);
    const found = await this.rows.find({ where: { userId: In([...userIds]) } });
    for (const row of found) {
      const checked = validateCharacter(row.spec);
      if (checked.ok) out.set(row.userId, checked.character);
      else {
        this.logger.warn(
          `[CANAQUIZ_CHARACTER] ${row.userId.slice(0, 8)}: stored spec refused (${checked.refusal.reason}), read as none`
        );
      }
    }
    return out;
  }

  /** Records the account's character, replacing any earlier one. */
  async save(userId: string, character: CanaquizCharacter): Promise<void> {
    this.logger.log(`[CANAQUIZ_CHARACTER] ${userId.slice(0, 8)}: character saved`);
    await this.rows.upsert({ userId, spec: character, updatedAt: new Date() }, ['userId']);
  }
}
