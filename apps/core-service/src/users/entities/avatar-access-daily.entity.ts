import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * How many avatar requests of one UTC day were asked in one way (migration 052). Counts only: no
 * user id, no target. `via` and `origin` are `'-'` unless the request was unsigned, so the key
 * columns are never NULL and an upsert can address a row.
 */
@Entity('avatar_access_daily')
export class AvatarAccessDaily {
  /** The UTC day of the request, `YYYY-MM-DD`. */
  @PrimaryColumn({ type: 'date' })
  day!: string;

  /** `internal | signed | unsigned | refused` (the `access=` word of the `[AVATAR]` line). */
  @PrimaryColumn({ type: 'varchar', length: 16 })
  access!: string;

  /** `nginx | direct` for an unsigned request, else `-`. */
  @PrimaryColumn({ type: 'varchar', length: 16, default: '-' })
  via!: string;

  /** `native | web | none` for an unsigned request, else `-`. */
  @PrimaryColumn({ type: 'varchar', length: 16, default: '-' })
  origin!: string;

  /** Requests counted; bigint, so the driver hands it back as a string. */
  @Column({ type: 'bigint', default: 0 })
  count!: string;
}
