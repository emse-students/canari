import { Column, Entity, Index, JoinColumn, OneToOne, PrimaryGeneratedColumn } from 'typeorm';
import { MinesweeperChallenge } from './minesweeper-challenge.entity';

/**
 * Verified personal-best (or attempt) time. `durationMs` is the CLAIMED game length of the verified
 * log (since 2026-11-30): the server's elapsed time is no evidence for a spare or a late win, so the
 * replay and the timings are what bind the claim.
 */
@Entity('minesweeper_scores')
export class MinesweeperScore {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index({ unique: true })
  @Column({ type: 'uuid' })
  challengeId!: string;

  @OneToOne(() => MinesweeperChallenge)
  @JoinColumn({ name: 'challengeId' })
  challenge?: MinesweeperChallenge;

  @Index()
  @Column({ type: 'varchar', length: 255 })
  userId!: string;

  /** Claimed clear time in milliseconds (the verified log's last move). */
  @Index()
  @Column({ type: 'int' })
  durationMs!: number;

  @Column({ type: 'int' })
  moveCount!: number;

  @Column({ type: 'timestamptz' })
  verifiedAt!: Date;

  /**
   * Whether the server saw the game begin and the claimed length fits in the time since (`witnessStart`).
   * NULL for a score written before the column, false for a game played offline or reported late.
   */
  @Column({ type: 'boolean', nullable: true })
  witnessed!: boolean | null;

  /**
   * The chance an honest player survives the guesses of this game (1 when it needed none). NULL for a score
   * written before the column: a moderator's list never accuses it.
   */
  @Column({ type: 'double precision', nullable: true })
  honestOdds!: number | null;

  /**
   * Whether the client reported that something other than the game drew on the board during the win. NULL for a
   * score from a build that did not say. Evidence for the review list, never a refusal.
   */
  @Column({ type: 'boolean', nullable: true })
  domTampered!: boolean | null;

  /**
   * How the time between moves follows their distance (`travelRho`, rank correlation). NULL for a score written
   * before the column or a game too short to say; a moderator's list never accuses it.
   */
  @Column({ type: 'double precision', nullable: true })
  travelRho!: number | null;

  /**
   * The share of the gaps between moves that are long pauses (`gapTailShare`). NULL for a score written before the
   * column or a game too short to say; a moderator's list never accuses it.
   */
  @Column({ type: 'double precision', nullable: true })
  gapTail!: number | null;

  /**
   * The marks of 2026-12-10 (migration 209, `minesweeper.review.ts`): moves a second over the whole game, the median
   * gap between moves (ms), the 90th percentile of the gaps over their median, and the share of the moves that were
   * explicit flags or taps without effect. NULL for a score written before the columns or a game under 100 moves; a
   * moderator's list never accuses it.
   */
  @Column({ type: 'double precision', nullable: true })
  gamePace!: number | null;

  @Column({ type: 'double precision', nullable: true })
  medianGapMs!: number | null;

  @Column({ type: 'double precision', nullable: true })
  gapShape!: number | null;

  @Column({ type: 'double precision', nullable: true })
  flagTapShare!: number | null;

  /**
   * What the game was played with (migration 210): the pointer of its trusted presses (`mouse`, `touch`, `pen`,
   * `mixed`) and the kind of device (`android-app`, `ios-app`, `desktop-app`, `web-mobile`, `web-desktop`). NULL for
   * a build that did not say. Context for a global admin, never a refusal or a mark.
   */
  @Column({ type: 'varchar', length: 16, nullable: true })
  pointerType!: string | null;

  @Column({ type: 'varchar', length: 16, nullable: true })
  deviceClass!: string | null;

  /** Guesses the replay survived (`CheatWatch.guesses`, migration 217). NULL for a score written before. */
  @Column({ type: 'int', nullable: true })
  guessCount!: number | null;

  /** Flags set or lifted, plus mines a chord flagged (migration 217). NULL for a score written before. */
  @Column({ type: 'int', nullable: true })
  flagActions!: number | null;

  /**
   * Flags the player PUT on the board in this win (a flag set on a hidden cell, and the mines a chord flagged; a lifted
   * flag is not subtracted) (migration 231). NULL until the win's replay has been read: the profile's replay-derived totals
   * count only the rows where it is set.
   */
  @Column({ type: 'int', nullable: true })
  flagsPlaced!: number | null;

  /**
   * True once the replay of this win could not be read for its facts (migration 231): a terminal mark, so it is tried and
   * reported ONCE. The profile does not count the win as readable.
   */
  @Column({ type: 'boolean', nullable: true })
  factsUnreadable!: boolean | null;

  /** Moves that changed nothing useful (migration 217, `minesweeper.achievements.ts`). NULL before. */
  @Column({ type: 'int', nullable: true })
  wastedMoves!: number | null;

  /** Flags set on a cell that was not a mine, at the end of the win (migration 217). NULL before. */
  @Column({ type: 'int', nullable: true })
  wrongFlags!: number | null;

  /** True when every mine was flagged BEFORE the last move (the engine auto-flags at the win). NULL before. */
  @Column({ type: 'boolean', nullable: true })
  allMinesFlagged!: boolean | null;

  /** The 3BV of the board (the fewest clicks that clear it), read from the replay; NULL until read (migration 254). */
  @Column({ type: 'int', nullable: true })
  bbbv!: number | null;

  /** True when the board held a safe cell showing 8 ("Super 8"). NULL before. */
  @Column({ type: 'boolean', nullable: true })
  hasEight!: boolean | null;
}
