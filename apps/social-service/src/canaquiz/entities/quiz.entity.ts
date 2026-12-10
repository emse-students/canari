import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * A quiz someone authored (migration 208, `docs/wiki/frontend/modules/canaquiz.md`). It is PERSONAL
 * (`associationId` null, its owner manages it) or an ASSOCIATION's (`associationId` set, the members
 * holding MANAGE_FORMS manage it): the authority of forms, reused as is.
 */
@Entity('quizzes')
export class Quiz {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'quizzes_pkey' })
  id: string;

  @Column({ type: 'varchar', length: 255 })
  @Index('quizzes_owner')
  ownerId: string;

  @Column({ type: 'uuid', nullable: true })
  @Index('quizzes_association')
  associationId: string | null;

  @Column({ type: 'varchar', length: 120 })
  title: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  description: string | null;

  /** Seconds a question gives its players when it names none of its own. */
  @Column({ type: 'int', default: 20 })
  defaultTimeLimitSec: number;

  /**
   * Counts the saves: an edit names the revision it was made on and is refused when another save
   * got there first (`CANAQUIZ_REVISION_CONFLICT`), so two editors never overwrite each other.
   */
  @Column({ type: 'int', default: 1 })
  revision: number;

  /** Soft delete: a quiz a game once played keeps its row (slice 3); every read filters it out. */
  @Column({ type: 'timestamptz', nullable: true })
  deletedAt: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
