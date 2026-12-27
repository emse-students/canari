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
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ACCEPTED_WIN_MS } from '../minesweeper.achievements';

/** The pointer that made a game's trusted presses (`playContext.ts` of the frontend). */
export const POINTER_TYPES = ['mouse', 'touch', 'pen', 'mixed'] as const;
export type PointerType = (typeof POINTER_TYPES)[number];

/** The kind of device a game was played on (`playContext.ts` of the frontend). */
export const DEVICE_CLASSES = [
  'android-app',
  'ios-app',
  'desktop-app',
  'web-mobile',
  'web-desktop',
] as const;
export type DeviceClass = (typeof DEVICE_CLASSES)[number];

/** The summary of how a mouse moved, bounded field by field (`pointer-signals.ts`). */
export class PointerSignalsDto {
  @IsInt()
  @Min(0)
  @Max(100000)
  presses!: number;

  @IsInt()
  @Min(0)
  @Max(1000000)
  moves!: number;

  @IsInt()
  @Min(0)
  @Max(60000)
  holdMedianMs!: number;

  @IsInt()
  @Min(0)
  @Max(100000)
  instantHolds!: number;

  @IsInt()
  @Min(0)
  @Max(100000)
  pressureHalf!: number;

  @IsInt()
  @Min(0)
  @Max(100000)
  samplesPerEvent100!: number;

  @IsInt()
  @Min(0)
  @Max(20000)
  mouseHz!: number;

  @IsInt()
  @Min(0)
  @Max(20000)
  eventHz!: number;

  @IsInt()
  @Min(0)
  @Max(100000)
  segments!: number;

  @IsInt()
  @Min(0)
  @Max(100)
  straightMedian100!: number;

  @IsInt()
  @Min(0)
  @Max(100)
  peakMedianPct!: number;

  @IsInt()
  @Min(0)
  @Max(1000)
  maxAvgMedian10!: number;

  /** -1 when the page was zoomed or scaled, where a fractional coordinate means nothing. */
  @IsInt()
  @Min(-1)
  @Max(100)
  fractionalPct!: number;
}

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
  @Max(ACCEPTED_WIN_MS)
  t!: number;
}

/**
 * Ranked submit body. The client timer is trusted only when it stays within a
 * capped window below the server wall-clock (network / generation lag).
 */
export class SubmitMinesweeperDto {
  @ValidateIf((o: SubmitMinesweeperDto) => o.packedMoves === undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20_000)
  @ValidateNested({ each: true })
  @Type(() => MinesweeperMoveDto)
  moves!: MinesweeperMoveDto[];

  /**
   * The log in `movePacking.ts`'s wire form, sent by builds since 1.9.3 in place of `moves` (a 20-40 KB JSON
   * body was refused by a filter in front of the service). The controller unpacks it into `moves` before
   * anything reads it; a text that does not unpack is a 400.
   */
  @IsOptional()
  @IsString()
  @MaxLength(200_000)
  packedMoves?: string;

  /** Local play timer from first dig to win: the scored time once the log is verified. */
  @Transform(({ value }) => Math.round(Number(value)))
  @IsInt()
  @Min(0)
  @Max(ACCEPTED_WIN_MS)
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

  /**
   * What the game was played with: the pointer of its trusted presses and the kind of device. CONTEXT a global admin
   * reads on the profile page, never a reason to refuse or mark. Absent from builds that predate it.
   */
  @IsOptional()
  @IsIn(POINTER_TYPES)
  pointerType?: PointerType;

  @IsOptional()
  @IsIn(DEVICE_CLASSES)
  deviceClass?: DeviceClass;

  /**
   * How the mouse moved (`frontend/src/lib/minesweeper/pointerSignals.ts`): a summary of bounded integers the server
   * reads in OBSERVE-ONLY mode (`pointer-signals.ts`), never a reason to refuse or mark a win. Absent from builds that
   * predate it, and from games played with a finger.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => PointerSignalsDto)
  pointerSignals?: PointerSignalsDto;
}
