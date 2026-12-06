import { Entity, Column, PrimaryColumn, Index } from 'typeorm';

/**
 * One changed field of the platform settings: who moved it, which field, from what to what, and
 * when. Written in the SAME transaction as the `platform_config` UPDATE it describes, one row per
 * field whose value really changed, so a row exists exactly when a setting moved. It replaces the
 * WARN log line as the way to date and attribute a change: logs are lost at a deploy, this is not.
 *
 * No foreign key, like `admin_flag_changes`: `actorId` is an OIDC subject, and an account erasure
 * blanks it to `[deleted]` in code (`CORE_ERASURE_STATEMENTS`). Values are text, `null` kept as
 * `null`. See migration `045_platform_config_changes.sql`.
 */
@Entity('platform_config_changes')
// Paged newest first on `(at, id)`; the migration builds it `DESC`, see `AdminFlagChange`.
@Index('IDX_platform_config_changes_at', ['at', 'id'])
export class PlatformConfigChange {
  /**
   * Defaulted by the database (`gen_random_uuid()`, built into PostgreSQL 13+), never by a
   * `PrimaryGeneratedColumn('uuid')`: that makes `synchronize` emit `uuid_generate_v4()` and ask for
   * the `uuid-ossp` extension, which neither the migrations nor a CI schema install.
   */
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  /** The global admin who made the change. */
  @Column({ type: 'varchar', length: 255 })
  actorId!: string;

  /** The `platform_config` column that moved, by its property name (`pushMode`). */
  @Column({ type: 'varchar', length: 64 })
  field!: string;

  @Column({ type: 'text', nullable: true })
  oldValue!: string | null;

  @Column({ type: 'text', nullable: true })
  newValue!: string | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  at!: Date;
}
