import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Logger,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { UsersService } from './users.service';
import { CanaquizCharacterStore } from './canaquiz-character.store';
import { userIdRuleBroken } from './user-id';
import {
  CANAQUIZ_CHARACTER_INVALID,
  validateCharacter,
  type CanaquizCharacter,
} from './canaquiz-character';

/** The most ids one batch read may carry: a refusal, never a truncation (as `GET /users/batch`). */
export const MAX_CHARACTER_BATCH = 100;

/**
 * THE MEMBER'S CANAQUIZ CHARACTER (owner, 2026-12-10; docs/wiki/frontend/modules/canaquiz.md,
 * "Characters"). Declared before `UsersController`, whose `:id` route would otherwise swallow
 * `canaquiz-characters`. The writes are `me/...` only and read the member from the authenticated
 * header; no route takes an id to WRITE. Reading another member's character is open where reading their
 * display name is: the same review-cohort boundary (`UsersService.profilesOpenTo`).
 */
@Controller('users')
@UseGuards(NginxAuthGuard)
export class CanaquizCharacterController {
  private readonly logger = new Logger(CanaquizCharacterController.name);

  constructor(
    private readonly store: CanaquizCharacterStore,
    private readonly users: UsersService
  ) {}

  /** `{ character }`: the caller's own, or `null` when they never chose one. */
  @Get('me/canaquiz-character')
  async mine(
    @Headers('x-user-id') userId: string
  ): Promise<{ character: CanaquizCharacter | null }> {
    const found = await this.store.read([userId]);
    return { character: found.get(userId) ?? null };
  }

  /** Replaces the caller's character; a spec outside the catalogue is a typed 400, nothing stored. */
  @Put('me/canaquiz-character')
  async save(
    @Headers('x-user-id') userId: string,
    @Body() body: unknown
  ): Promise<{ character: CanaquizCharacter }> {
    const checked = validateCharacter(body);
    if (!checked.ok) {
      this.logger.warn(
        `[CANAQUIZ_CHARACTER] ${userId.slice(0, 8)}: refused ${checked.refusal.reason} (${checked.refusal.field ?? 'body'})`
      );
      throw new BadRequestException({
        code: CANAQUIZ_CHARACTER_INVALID,
        reason: checked.refusal.reason,
        field: checked.refusal.field,
        message: 'The character is outside the catalogue',
      });
    }
    await this.store.save(userId, checked.character);
    return { character: checked.character };
  }

  /**
   * `{ characters: { id: character } }` for `?ids=a,b`: the accounts the caller may read the profile of
   * and that chose one. An id with no character, unknown, malformed or across the review cohort's
   * boundary is simply absent, so the answer never says which of those it was.
   */
  @Get('canaquiz-characters')
  async many(
    @Query('ids') ids: string,
    @Headers('x-user-id') requesterId: string
  ): Promise<{ characters: Record<string, CanaquizCharacter> }> {
    if (typeof ids !== 'string') {
      throw new BadRequestException('ids must be a comma-separated list');
    }
    const requested = [
      ...new Set(
        ids
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean)
      ),
    ];
    if (requested.length > MAX_CHARACTER_BATCH) {
      throw new BadRequestException(
        `too many ids (${requested.length} > ${MAX_CHARACTER_BATCH}) - split the request`
      );
    }
    const wellFormed = requested.filter((id) => userIdRuleBroken(id) === null);
    const open = await this.users.profilesOpenTo(requesterId, wellFormed);
    const found = await this.store.read(open);
    this.logger.debug(
      `[CANAQUIZ_CHARACTER] ${requesterId.slice(0, 8)}: ${requested.length} asked, ${found.size} answered`
    );
    return { characters: Object.fromEntries(found) };
  }
}
