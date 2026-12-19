import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * One ICS link a user pasted (migration 232). `sealedUrl` is the encrypted link
 * (`common/secret-box.ts`): the plaintext is never stored, logged or answered after the write.
 */
@Entity('timetable_links')
@Index('IDX_timetable_links_user', ['userId', 'position'])
export class TimetableLink {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 255 })
  userId: string;

  @Column({ type: 'varchar', length: 60 })
  name: string;

  /** `#rrggbb`. */
  @Column({ type: 'varchar', length: 9 })
  color: string;

  @Column({ type: 'text' })
  sealedUrl: string;

  /** The "Mes liens" toggle: a hidden link is still read, the client does not draw it. */
  @Column({ type: 'boolean', default: false })
  hidden: boolean;

  @Column({ type: 'integer', default: 0 })
  position: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
