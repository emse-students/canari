import { IsInt, IsUUID, Max, Min } from 'class-validator';
import { MAX_LOSS_DURATION_MS } from '../minesweeper.figures';

/**
 * The summary of a ranked game the phone lost or left. Every field is a bounded integer (the table repeats the bounds);
 * the server checks them against the challenge's own board, and works the share cleared out itself.
 */
export class RecordMinesweeperLossDto {
  @IsUUID()
  challengeId!: string;

  @IsInt()
  @Min(0)
  @Max(MAX_LOSS_DURATION_MS)
  durationMs!: number;

  @IsInt()
  @Min(0)
  @Max(100_000)
  cellsOpened!: number;

  @IsInt()
  @Min(0)
  @Max(100_000)
  minesFound!: number;

  @IsInt()
  @Min(0)
  @Max(100_000)
  flagsPlaced!: number;
}
