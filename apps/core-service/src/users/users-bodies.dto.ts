import { BadRequestException } from '@nestjs/common';
import { IsOptional } from 'class-validator';
import { BoundedArray, NoStrayKeys } from '../common/loose-body';
import { CANAQUIZ_CHARACTER_INVALID, CHARACTER_FIELDS } from './canaquiz-character';

/**
 * The JSON bodies of the user routes that were typed inline or as `unknown`, declared so the WAF leaf
 * guard (`request-body-leaves.spec.ts`) can MEASURE them and the global `ValidationPipe` whitelist
 * keeps exactly the fields a handler reads (docs/wiki/infrastructure/request-body-ceiling.md).
 *
 * Every field is `@IsOptional()` on purpose: each handler already checks its values and answers a
 * typed 400, so the classes only declare the properties and bound the arrays.
 */

/** The addresses a sender lookup may carry: the ceiling, above the handler's own bound (50). */
export const MAIL_SENDERS_BODY_ADDRESSES_MAX = 1000;

/** `{ addresses }`: the senders a mail screen asks the member behind. */
export class MailSendersBodyDto {
  @BoundedArray(MAIL_SENDERS_BODY_ADDRESSES_MAX)
  addresses?: unknown;
}

/** `{ accountUuid }`: MiConnect's push of a new Alumni account. */
export class AlumniAccountCreatedBodyDto {
  @IsOptional()
  accountUuid?: unknown;
}

/** MiConnect's push of an Alumni merge: five scalar fields. */
export class AlumniMergePushBodyDto {
  @IsOptional()
  duplicateUuid?: unknown;

  @IsOptional()
  targetUuid?: unknown;

  @IsOptional()
  mergeId?: unknown;

  @IsOptional()
  duplicateSubject?: unknown;

  @IsOptional()
  targetSubject?: unknown;
}

/** `{ targetUuid, reason }`: an admin merges an Alumni duplicate into an account. */
export class MergeAlumniDuplicateBodyDto {
  @IsOptional()
  targetUuid?: unknown;

  @IsOptional()
  reason?: unknown;
}

/** `{ note }`: why a profile correction request was refused. */
export class ProfileCorrectionRefuseBodyDto {
  @IsOptional()
  note?: unknown;
}

/** `{ message }`: what a member asks to have corrected. */
export class ProfileCorrectionRequestBodyDto {
  @IsOptional()
  message?: unknown;
}

const strayCharacterKey = () =>
  new BadRequestException({
    code: CANAQUIZ_CHARACTER_INVALID,
    reason: 'unknown_field',
    field: null,
    message: 'The character is outside the catalogue',
  });
const noStray = () => NoStrayKeys(CHARACTER_FIELDS, strayCharacterKey);

/**
 * `{ skin, hair, hairColor, hat, outfit, outfitColor, accessory }`: a character, one index per slot.
 * The contract is strict (`validateCharacter` refuses a field outside the catalogue), so a stray key
 * is refused here with the same code, never dropped by the whitelist.
 */
export class CanaquizCharacterBodyDto {
  @noStray()
  @IsOptional()
  skin?: unknown;

  @noStray()
  @IsOptional()
  hair?: unknown;

  @noStray()
  @IsOptional()
  hairColor?: unknown;

  @noStray()
  @IsOptional()
  hat?: unknown;

  @noStray()
  @IsOptional()
  outfit?: unknown;

  @noStray()
  @IsOptional()
  outfitColor?: unknown;

  @noStray()
  @IsOptional()
  accessory?: unknown;
}
