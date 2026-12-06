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
export class AdminFlagChange {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** The global admin who made the change. */
  @Column({ type: 'varchar', length: 255 })
  actorId!: string;

  /** The person whose flag changed. */
  @Column({ type: 'varchar', length: 255 })
  @Index()
  targetId!: string;

  @Column({ type: 'varchar', length: 16 })
  action!: AdminFlagAction;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  at!: Date;
}
