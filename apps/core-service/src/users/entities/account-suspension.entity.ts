import { Entity, Column, PrimaryColumn, Index, Check } from 'typeorm';

/** What happened to the account: a platform admin suspended it, or lifted the suspension. */
export type AccountSuspensionAction = 'suspended' | 'lifted';

/**
 * One suspension or lift of an account: who did it, to whom, why (a suspension's reason is the text
 * the person is shown), and when. Written in the SAME transaction as the `users."suspendedAt"` it
 * describes, so a row exists exactly when the column changed (owner decision of 2026-11-19; design
 * docs/wiki/decisions/2026-12-17/account-suspension-design.md; migration `051_account_suspension.sql`).
 *
 * No foreign key, like `admin_flag_changes`: the ids are OIDC subjects, and an account erasure deletes
 * the rows about the erased person and blanks the erased admin's id on the rest
 * (`CORE_ERASURE_STATEMENTS`).
 */
@Entity('account_suspensions')
// The same CHECK as migration 051, so a schema built from the entities equals the migrated one.
@Check('CHK_account_suspensions_action', `"action" IN ('suspended', 'lifted')`)
// Paged newest first on `(at, id)`, read by a backward scan (migration 051 builds it the same way).
@Index('IDX_account_suspensions_at', ['at', 'id'])
export class AccountSuspension {
  /**
   * Defaulted by the database (`gen_random_uuid()`), never `PrimaryGeneratedColumn('uuid')`, which
   * makes `synchronize` emit `uuid_generate_v4()` (see `PlatformConfigChange`).
   */
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  /** The global admin who acted. */
  @Column({ type: 'varchar', length: 255 })
  actorId!: string;

  /** The person whose account changed. */
  @Column({ type: 'varchar', length: 255 })
  @Index('IDX_account_suspensions_target')
  targetId!: string;

  @Column({ type: 'varchar', length: 16 })
  action!: AccountSuspensionAction;

  /** The reason the person is shown; null on a lift. */
  @Column({ type: 'text', nullable: true })
  reason!: string | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  at!: Date;
}
