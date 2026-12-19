import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * A player's choice of medals (migration 236): the five of the profile strip and the ones hidden from the other
 * members. Written only by the achievements service, on the player's own request.
 */
@Entity('minesweeper_medal_prefs')
export class MinesweeperMedalPrefs {
  @PrimaryColumn({
    type: 'varchar',
    length: 255,
    primaryKeyConstraintName: 'minesweeper_medal_prefs_pkey',
  })
  userId!: string;

  /** The chosen strip, at most five achievement ids; null = the default (the rarest the player holds). */
  @Column({ type: 'text', array: true, nullable: true })
  strip!: string[] | null;

  /** The achievement ids hidden from every other member's view. */
  @Column({ type: 'text', array: true, default: () => `'{}'` })
  masked!: string[];

  @Column({ type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;
}
