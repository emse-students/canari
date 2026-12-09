import { Type, Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

/** One timed dig / flag action from the client move log. */
export class MinesweeperMoveDto {
  @IsIn(['reveal', 'flag'])
  type!: 'reveal' | 'flag';

  @IsInt()
  @Min(0)
  @Max(63)
  x!: number;

  @IsInt()
  @Min(0)
  @Max(63)
  y!: number;

  /**
   * Milliseconds since the first dig (which is 0), when the player made this move. Checked against
   * the claimed game length and kept with the score for a moderator's replay (`timingsFault`).
   */
  @IsInt()
  @Min(0)
  @Max(7_200_000)
  t!: number;
}

/**
 * Ranked submit body. The client timer is trusted only when it stays within a
 * capped window below the server wall-clock (network / generation lag).
 */
export class SubmitMinesweeperDto {
  /**
   * The move log as ONE compact string (`move-log.ts`): a body with more than 1000 JSON leaves is
   * refused by the shared host's WAF, and an array of moves has four leaves each.
   */
  @IsOptional()
  @IsString()
  @MaxLength(400_000)
  moveLog?: string;

  /**
   * LEGACY (docs/wiki/legacy-compatibility.md): the move array of builds before 2026-12-09. Exactly one
   * of `moveLog` and `moves` is accepted (`movesOfSubmit`). The array is bounded so that the WAF's
   * 1000-leaf ceiling is the only reason an old build's long game is refused: the guard
   * (`request-body-leaves.spec.ts`) lists this field as a known legacy exception.
   */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20_000)
  @ValidateNested({ each: true })
  @Type(() => MinesweeperMoveDto)
  moves?: MinesweeperMoveDto[];

  /** Local play timer from first dig to win: the scored time once the log is verified. */
  @Transform(({ value }) => Math.round(Number(value)))
  @IsInt()
  @Min(0)
  @Max(7_200_000)
  claimedDurationMs!: number;

  /**
   * Measured client RTT for `POST /challenges`, sent by builds up to 1.8.3 and IGNORED since the
   * scored time is the claimed one. Kept so those builds' submits still validate.
   */
  @IsOptional()
  @Transform(({ value }) =>
    value === undefined || value === null ? undefined : Math.round(Number(value))
  )
  @IsInt()
  @Min(0)
  @Max(60_000)
  challengeRoundTripMs?: number;

  /**
   * Whether the client saw something other than the game draw on the board (`domAudit.ts` of the frontend). An
   * evidence for a moderator's list, never a reason to refuse: extensions touch pages too. Absent from builds that
   * predate it.
   */
  @IsOptional()
  @IsBoolean()
  domTampered?: boolean;
}
