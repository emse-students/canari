import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * One user's switch for the personal timetable section (migration 232). Absent row = off. Kept on
 * the account so the section, like its links, follows the person across devices.
 */
@Entity('timetable_settings')
export class TimetableSettings {
  /** The account id (an OIDC subject digest, never a uuid). */
  @PrimaryColumn({ type: 'varchar', length: 255 })
  userId: string;

  @Column({ type: 'boolean', default: false })
  enabled: boolean;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
