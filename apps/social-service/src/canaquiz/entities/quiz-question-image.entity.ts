import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * An image a CanaQuiz question shows (migration 265): a public asset at the media service, cited from
 * `quiz_questions.config.imageUrl`. The row is the allowlist of its release - see
 * `canaquiz-images.service.ts`.
 */
@Entity('quiz_question_images')
export class QuizQuestionImage {
  /** The media service's object id. */
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'quiz_question_images_pkey' })
  mediaId: string;

  /** The quiz whose questions may cite it; null until the create page's first save binds it. */
  @Column({ type: 'uuid', nullable: true })
  @Index('quiz_question_images_quiz_idx')
  quizId: string | null;

  /** The author who uploaded it, and so the owner of the public asset at the media service. */
  @Column({ type: 'varchar', length: 255 })
  @Index('quiz_question_images_uploader_idx')
  uploaderId: string;

  @CreateDateColumn({ type: 'timestamptz' })
  @Index('quiz_question_images_created_idx')
  createdAt: Date;
}
