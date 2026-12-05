import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Lifecycle of a ranked Minesweeper attempt. `open` is issued (possibly a spare held in advance),
 * `played` is reported started by the client, `submitted` has its score, `rejected` failed
 * verification. Nothing is ever voided or refused for its age (a win is never lost). `expired` is the
 * label of builds before 2026-11-30 and is submittable like `open`. A free-text column: no migration.
 */
export type MinesweeperChallengeStatus = 'open' | 'played' | 'submitted' | 'rejected' | 'expired';

/**
 * Server-issued ranked challenge. The client never invents the seed: anti-cheat
 * regenerates the board from `(seed, first reveal)` and replays submitted moves.
 */
@Entity('minesweeper_challenges')
export class MinesweeperChallenge {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** OIDC subject of the player. */
  @Index()
  @Column({ type: 'varchar', length: 255 })
  userId!: string;

  /** Opaque hex seed used by the shared mulberry32 generator. */
  @Column({ type: 'varchar', length: 64 })
  seed!: string;

  @Column({ type: 'int' })
  width!: number;

  @Column({ type: 'int' })
  height!: number;

  @Column({ type: 'int' })
  mineCount!: number;

  @Column({ type: 'timestamptz' })
  startedAt!: Date;

  @Column({ type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ type: 'varchar', length: 16, default: 'open' })
  status!: MinesweeperChallengeStatus;

  /**
   * The mine-placement generator the board is replayed with: part of the challenge, because the same
   * (seed, first click) makes a different board under each. 1 for a challenge issued before versions.
   */
  @Column({ type: 'smallint', default: 1 })
  generatorVersion!: number;

  /**
   * When the server first received the report of the first dig (`started`). NULL until then, and for
   * a challenge that predates the column. The time since ISSUE (`startedAt`) bounds nothing, as a spare
   * may be held for hours; this does: a game cannot be longer than the time since the server heard it begin.
   */
  @Column({ type: 'timestamptz', nullable: true })
  playedAt!: Date | null;
}
