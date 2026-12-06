import { Entity, Column, PrimaryGeneratedColumn, Index } from 'typeorm';

/** What happened to the flag: a platform admin was made, or stopped being one. */
export type AdminFlagAction = 'granted' | 'removed';

/**
 * One grant or removal of the platform-admin flag: who did it, to whom, and when (owner decision
 * 3, 2026-12-06; docs/wiki/decisions/owner-decisions-of-2026-12-06-admin-people.md).
 *
 * Written in the SAME transaction as the `users` column it describes, so a row here exists exactly
 * when the flag changed. No foreign key, like `profile_changes`: the ids are OIDC subjects, and an
 * account erasure deletes the rows about the erased person and blanks the erased admin's id on
 * the rest (`CORE_ERASURE_STATEMENTS`). See migration `043_admin_flag_changes.sql`.
 */
@Entity('admin_flag_changes')
// Paged newest first on `(at, id)`. The migration builds it `DESC` and a decorator cannot say so:
// production and dev never run `synchronize` (off unless TYPEORM_SYNCHRONIZE=1, set only by the
// local stack and the CI boot probe), so the migration's index is the one that exists there; the
// ascending one `synchronize` builds elsewhere serves the same ordering backwards.
@Index('IDX_admin_flag_changes_at', ['at', 'id'])
export class AdminFlagChange {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** The global admin who made the change. */
  @Column({ type: 'varchar', length: 255 })
  actorId!: string;

  /** The person whose flag changed. */
  @Column({ type: 'varchar', length: 255 })
  @Index('IDX_admin_flag_changes_target')
  targetId!: string;

  @Column({ type: 'varchar', length: 16 })
  action!: AdminFlagAction;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  at!: Date;
}
