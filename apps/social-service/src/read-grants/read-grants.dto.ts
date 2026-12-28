import { IsBoolean, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import type { SpaceCampus, SpaceFormation } from '../spaces/space.entity';

/**
 * Sets ONE cell of the grid for ONE named account: grant it (`granted: true`) or revoke it. Setting
 * a state rather than toggling keeps a double click, a retry and two admins idempotent.
 */
export class SetReadGrantDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  userId!: string;

  @IsString()
  @MaxLength(32)
  campus!: SpaceCampus;

  /** Absent or `null` is "the whole campus". */
  @IsOptional()
  @IsString()
  @MaxLength(16)
  formation?: SpaceFormation | null;

  @IsBoolean()
  granted!: boolean;
}

/**
 * Sets ONE named reader's switch "voit les commentaires" (owner, 2026-11-04). A state, not a toggle,
 * for the reason `SetReadGrantDto` gives.
 */
export class SetReadGrantCommentsDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  userId!: string;

  @IsBoolean()
  seesComments!: boolean;
}
