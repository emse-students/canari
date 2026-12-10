import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * One in-app log a member sent to the team on purpose (docs/wiki/app-log-submission.md): the redacted
 * text the Settings > About export produces, who sent it, from which build, and when it arrived.
 *
 * Readable by platform admins only and deleted 30 days after `receivedAt`
 * (`AppLogRetentionService`). No foreign key: an account erasure deletes the rows in code
 * (`CORE_ERASURE_STATEMENTS`). See migration `047_app_log_submissions.sql`.
 */
@Entity('app_log_submissions')
@Index('IDX_app_log_submissions_user_received', ['userId', 'receivedAt'])
@Index('IDX_app_log_submissions_received', ['receivedAt'])
export class AppLogSubmission {
  /** Defaulted by the database, never `PrimaryGeneratedColumn` (see `PlatformConfigChange`). */
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'user_id', type: 'varchar', length: 255 })
  userId!: string;

  @Column({ name: 'app_version', type: 'varchar', length: 64 })
  appVersion!: string;

  @Column({ type: 'varchar', length: 32 })
  platform!: string;

  @Column({ name: 'size_bytes', type: 'int' })
  sizeBytes!: number;

  @Column({ type: 'text' })
  body!: string;

  @Column({ name: 'received_at', type: 'timestamptz', default: () => 'now()' })
  receivedAt!: Date;
}
