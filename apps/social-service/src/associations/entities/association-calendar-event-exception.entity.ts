import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, Index } from 'typeorm';

/**
 * WHAT AN ASSOCIATION CHANGED IN ONE SERIES (migration 249, docs/wiki/frontend/modules/calendar-recurrence.md).
 *
 * Keyed by the session's ORIGINAL instant, the `t<ms>` identity of the personal layer, so moving a
 * session never changes the key a member's note or hide hangs on. `one` touches that session only;
 * `following` is a patch applied to it and every later session (the later row of the same series wins,
 * field by field). The event deletion removes the rows (foreign key, migration 249); there is no
 * user id here, nothing to erase with an account.
 */
@Entity('association_calendar_event_exceptions')
@Index('association_calendar_event_exceptions_unique', ['eventId', 'originalStart', 'scope'], {
  unique: true,
})
export class AssociationCalendarEventException {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'event_id' })
  eventId: string;

  @Column({ type: 'timestamptz', name: 'original_start' })
  originalStart: Date;

  /** `one` or `following`. */
  @Column({ type: 'varchar', length: 16 })
  scope: 'one' | 'following';

  @Column({ type: 'boolean', default: false })
  cancelled: boolean;

  @Column({ type: 'varchar', length: 200, nullable: true })
  title: string | null;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  /** Wall-clock minutes the session moves by; null = not moved. */
  @Column({ type: 'integer', name: 'shift_minutes', nullable: true })
  shiftMinutes: number | null;

  /** Wall-clock minutes the session lasts; null = as the series. */
  @Column({ type: 'integer', name: 'duration_minutes', nullable: true })
  durationMinutes: number | null;

  /**
   * The BDE's word on the move (shift/duration) of this row; null when the row moves nothing. A
   * moved session of a validated series is `pending` until a validator answers (owner, 2026-12-24).
   */
  @Column({ type: 'varchar', length: 16, name: 'move_status', nullable: true })
  moveStatus: 'pending' | 'validated' | 'rejected' | null;

  @Column({ type: 'text', name: 'move_rejection_reason', nullable: true })
  moveRejectionReason: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
