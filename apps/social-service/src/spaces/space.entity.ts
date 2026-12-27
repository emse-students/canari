import { Entity, Column, PrimaryGeneratedColumn, Unique } from 'typeorm';

/**
 * A formation slug, as the grid holds it (`formations`): data since WP-D1b (owner, 2026-12-24), no
 * longer a closed list in the code. Validate against `Grid` (`grid/grid.ts`), never a constant.
 */
export type SpaceFormation = string;
/** A campus slug, as the grid holds it (`campuses`). */
export type SpaceCampus = string;

/**
 * A formation x campus pair (D16). It exists as long as its couple is attached in the grid and is governed by at
 * most one BDE association (D22). What a reader sees is the union of the spaces their cursus and
 * campus open (6b).
 */
@Entity('spaces')
@Unique(['formation', 'campus'])
export class Space {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 16 })
  formation: SpaceFormation;

  @Column({ type: 'varchar', length: 32 })
  campus: SpaceCampus;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  openedAt: Date;

  /** The association that governs this space; null until an admin designates it. */
  @Column({ type: 'uuid', nullable: true })
  bdeAssociationId: string | null;
}
