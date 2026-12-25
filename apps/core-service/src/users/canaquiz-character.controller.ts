import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Logger,
  Put,
  UseGuards,
} from '@nestjs/common';
import { CanaquizCharacterBodyDto } from './users-bodies.dto';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { CanaquizCharacterStore } from './canaquiz-character.store';
import {
  CANAQUIZ_CHARACTER_INVALID,
  validateCharacter,
  type CanaquizCharacter,
} from './canaquiz-character';

/**
 * THE MEMBER'S CANAQUIZ CHARACTER (owner, 2026-12-10; docs/wiki/frontend/modules/canaquiz.md,
 * "Characters"). The routes are `me/...` only and read the member from the authenticated
 * header; no route takes an id. The batch read of other members' characters (`canaquiz-characters?ids=`)
 * was removed 2026-12-23: no client ever called it, and it can return with its caller.
 */
@Controller('users')
@UseGuards(NginxAuthGuard)
export class CanaquizCharacterController {
  private readonly logger = new Logger(CanaquizCharacterController.name);

  constructor(private readonly store: CanaquizCharacterStore) {}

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
    @Body() body: CanaquizCharacterBodyDto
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
}
