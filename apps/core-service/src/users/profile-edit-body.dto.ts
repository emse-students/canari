import { IsOptional } from 'class-validator';
import { BoundedArray, BoundedString, NestedEach, StrictBody } from '../common/loose-body';

/**
 * Body of `PUT /users/:id/profile` (global admin): the whole profile plus, when the edit answers a
 * correction request, its `requestId`. The only caller, `frontend/src/lib/profile/profileEdit.ts`
 * (`saveProfile`), sends exactly these keys. Every field is `@IsOptional()`: `validateProfileEdit`
 * keeps its typed per-field refusals. Strict: a key outside the set is refused and logged by name.
 */

/**
 * One cursus entry: `{ formation, promo, campus }`. `campus` is the grid campus the couple is followed on
 * (D6 amended 2026-12-24); the client's `CursusEntry` sends it and the 1.12.4 strict body refused it.
 * Its grid membership is checked by `validateProfileEdit`, the pipe only bounds it.
 */
export class CursusEntryBodyDto {
  @IsOptional()
  formation?: unknown;

  @IsOptional()
  promo?: unknown;

  @IsOptional()
  @BoundedString(256)
  campus?: unknown;
}
StrictBody()(CursusEntryBodyDto);

/** The handler's `CURSUS_MAX` is 20; the pipe bound sits above it so its typed refusal stays the one seen. */
export const PROFILE_CURSUS_BODY_MAX = 50;
/** The posts are three known values; the bound sits above, the handler refuses an unknown one. */
export const PROFILE_POSTS_BODY_MAX = 20;

/** The profile an admin sets. */
export class SetProfileBodyDto {
  @IsOptional()
  @BoundedString(256)
  campus?: unknown;

  @NestedEach(CursusEntryBodyDto, PROFILE_CURSUS_BODY_MAX)
  cursus?: unknown;

  @BoundedArray(PROFILE_POSTS_BODY_MAX)
  posts?: unknown;

  @IsOptional()
  @BoundedString(1024)
  firstName?: unknown;

  @IsOptional()
  @BoundedString(1024)
  lastName?: unknown;

  /** The correction request this edit answers (WP4b). */
  @IsOptional()
  @BoundedString(256)
  requestId?: unknown;
}
StrictBody()(SetProfileBodyDto);
