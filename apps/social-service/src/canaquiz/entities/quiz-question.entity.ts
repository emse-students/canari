import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** One question (or slide) of a {@link Quiz}, in play order; `config` holds what its `kind` needs. */
@Entity('quiz_questions')
@Index('quiz_questions_quiz_position', ['quizId', 'position'], { unique: true })
export class QuizQuestion {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  quizId: string;

  /** Play order, from 0. */
  @Column({ type: 'int' })
  position: number;

  @Column({ type: 'varchar', length: 20 })
  kind: string;

  @Column({ type: 'varchar', length: 300 })
  prompt: string;

  /** Base points of a correct answer (0, 1000 or 2000); 0 for a poll or a slide. */
  @Column({ type: 'int', default: 1000 })
  points: number;

  /** Seconds players get; null: the quiz's default. Always null for a slide. */
  @Column({ type: 'int', nullable: true })
  timeLimitSec: number | null;

  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  config: Record<string, unknown>;
}
