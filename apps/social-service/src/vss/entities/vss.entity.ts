import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
} from 'typeorm';

/*
 * The tables of migrations 222, 233, 234 and 237, which say what each is for and why a dossier carries no time finer
 * than a week. The service reads and writes them in SQL; these classes hold the schema.
 */

/** One reporting scheme. */
@Entity('vss_dispositifs')
export class VssDispositifRow {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'vss_dispositifs_pkey' })
  id: string;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  @Column({ type: 'varchar', length: 255 })
  rootUserId: string;

  @Column({ type: 'varchar', length: 255 })
  createdBy: string;

  @Column({ type: 'boolean' })
  demonstration: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

/** An entry of the referent chain. */
@Entity('vss_chain_entries')
export class VssChainEntryRow {
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: 'vss_chain_entries_pkey' })
  dispositifId: string;

  @ManyToOne(() => VssDispositifRow, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'dispositifId',
    foreignKeyConstraintName: 'vss_chain_entries_dispositifId_fkey',
  })
  dispositif?: VssDispositifRow;

  @PrimaryColumn({ type: 'int', primaryKeyConstraintName: 'vss_chain_entries_pkey' })
  seq: number;

  @Column({ type: 'bytea' })
  entry: Buffer;
}

/** A text the chain signs by its hash. */
@Entity('vss_documents')
export class VssDocumentRow {
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: 'vss_documents_pkey' })
  dispositifId: string;

  @ManyToOne(() => VssDispositifRow, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'dispositifId', foreignKeyConstraintName: 'vss_documents_dispositifId_fkey' })
  dispositif?: VssDispositifRow;

  @PrimaryColumn({ type: 'bytea', primaryKeyConstraintName: 'vss_documents_pkey' })
  hash: Buffer;

  @Column({ type: 'text' })
  content: string;
}

/** A report. */
@Entity('vss_dossiers')
export class VssDossierRow {
  @PrimaryColumn({ type: 'bytea', primaryKeyConstraintName: 'vss_dossiers_pkey' })
  id: Buffer;

  @Column({ type: 'uuid' })
  dispositifId: string;

  @ManyToOne(() => VssDispositifRow, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'dispositifId', foreignKeyConstraintName: 'vss_dossiers_dispositifId_fkey' })
  dispositif?: VssDispositifRow;

  @Index('vss_dossiers_locator', { unique: true })
  @Column({ type: 'bytea' })
  locator: Buffer;

  @Column({ type: 'bytea' })
  tokenHash: Buffer;

  @Column({ type: 'date' })
  week: string;

  /** received | taken | closed | withdrawn, from the log (migration 237). */
  @Column({ type: 'varchar', length: 12, default: 'received' })
  state: string;

  @Column({ type: 'date', nullable: true })
  closedWeek: string | null;

  @Column({ type: 'int', nullable: true })
  retentionYears: number | null;

  @Column({ type: 'date', nullable: true })
  destroyWeek: string | null;

  @Column({ type: 'date', nullable: true })
  eraseDueWeek: string | null;

  /** The retention of the form the dossier was FILED under, kept at deposit (migration 237). */
  @Column({ type: 'int', default: 5 })
  filedRetentionYears: number;

  /** The erase delay of the form the dossier was FILED under, kept at deposit (migration 237). */
  @Column({ type: 'int', default: 14 })
  filedEraseDelayDays: number;

  /** Kept by durable state after a restore, until the depositor writes again (migration 237). */
  @Column({ type: 'boolean', default: false })
  held: boolean;

  /** Whether the one reminder of a dossier left received was sent. */
  @Column({ type: 'boolean', default: false })
  reminded: boolean;
}

/** That a dossier was destroyed: an opaque id and a week, no content (migration 237). */
@Entity('vss_dossier_tombstones')
export class VssDossierTombstoneRow {
  @PrimaryColumn({ type: 'bytea', primaryKeyConstraintName: 'vss_dossier_tombstones_pkey' })
  dossierId: Buffer;

  @Column({ type: 'uuid' })
  dispositifId: string;

  @ManyToOne(() => VssDispositifRow, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'dispositifId',
    foreignKeyConstraintName: 'vss_dossier_tombstones_dispositifId_fkey',
  })
  dispositif?: VssDispositifRow;

  @Column({ type: 'date' })
  week: string;
}

/** A referent device that has not yet confirmed a tombstone (migration 237). */
@Entity('vss_dossier_tombstone_devices')
export class VssDossierTombstoneDeviceRow {
  @PrimaryColumn({ type: 'bytea', primaryKeyConstraintName: 'vss_dossier_tombstone_devices_pkey' })
  dossierId: Buffer;

  @ManyToOne(() => VssDossierTombstoneRow, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'dossierId',
    foreignKeyConstraintName: 'vss_dossier_tombstone_devices_dossierId_fkey',
  })
  tombstone?: VssDossierTombstoneRow;

  @Index('vss_dossier_tombstone_devices_device')
  @PrimaryColumn({ type: 'bytea', primaryKeyConstraintName: 'vss_dossier_tombstone_devices_pkey' })
  device: Buffer;

  /** From the sequence vss_forget_generation (bigint, read back as a string): binds a confirmation to a notice. */
  @Column({ type: 'bigint' })
  generation: string;
}

/** A device told to forget a dossier it was removed from (migration 237); no foreign key to the dossier. */
@Entity('vss_dossier_revocations')
export class VssDossierRevocationRow {
  @PrimaryColumn({ type: 'bytea', primaryKeyConstraintName: 'vss_dossier_revocations_pkey' })
  dossierId: Buffer;

  @Column({ type: 'uuid' })
  dispositifId: string;

  @ManyToOne(() => VssDispositifRow, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'dispositifId',
    foreignKeyConstraintName: 'vss_dossier_revocations_dispositifId_fkey',
  })
  dispositif?: VssDispositifRow;

  @Index('vss_dossier_revocations_device')
  @PrimaryColumn({ type: 'bytea', primaryKeyConstraintName: 'vss_dossier_revocations_pkey' })
  device: Buffer;

  /** From the sequence vss_forget_generation (bigint, read back as a string): binds a confirmation to a notice. */
  @Column({ type: 'bigint' })
  generation: string;
}

/** An entry of a dossier's log. */
@Entity('vss_dossier_entries')
export class VssDossierEntryRow {
  @PrimaryColumn({ type: 'bytea', primaryKeyConstraintName: 'vss_dossier_entries_pkey' })
  dossierId: Buffer;

  @ManyToOne(() => VssDossierRow, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'dossierId', foreignKeyConstraintName: 'vss_dossier_entries_dossierId_fkey' })
  dossier?: VssDossierRow;

  @PrimaryColumn({ type: 'int', primaryKeyConstraintName: 'vss_dossier_entries_pkey' })
  seq: number;

  @Column({ type: 'bytea' })
  entry: Buffer;

  @Column({ type: 'date' })
  week: string;
}

/** An entry of a dossier's notes, the referents' second log (migration 234): no time at all. */
@Entity('vss_dossier_notes')
export class VssDossierNoteRow {
  @PrimaryColumn({ type: 'bytea', primaryKeyConstraintName: 'vss_dossier_notes_pkey' })
  dossierId: Buffer;

  @ManyToOne(() => VssDossierRow, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'dossierId', foreignKeyConstraintName: 'vss_dossier_notes_dossierId_fkey' })
  dossier?: VssDossierRow;

  @PrimaryColumn({ type: 'int', primaryKeyConstraintName: 'vss_dossier_notes_pkey' })
  seq: number;

  @Column({ type: 'bytea' })
  entry: Buffer;
}

/** A referent device that holds a dossier's current key. */
@Entity('vss_dossier_readers')
export class VssDossierReaderRow {
  @PrimaryColumn({ type: 'bytea', primaryKeyConstraintName: 'vss_dossier_readers_pkey' })
  dossierId: Buffer;

  @ManyToOne(() => VssDossierRow, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'dossierId', foreignKeyConstraintName: 'vss_dossier_readers_dossierId_fkey' })
  dossier?: VssDossierRow;

  @Index('vss_dossier_readers_device')
  @PrimaryColumn({ type: 'bytea', primaryKeyConstraintName: 'vss_dossier_readers_pkey' })
  device: Buffer;
}

/** One encrypted chunk of a file attached to a report (`vss-blobs.ts`, migration 233). */
@Entity('vss_dossier_blobs')
export class VssDossierBlobRow {
  @PrimaryColumn({ type: 'bytea', primaryKeyConstraintName: 'vss_dossier_blobs_pkey' })
  dossierId: Buffer;

  @ManyToOne(() => VssDossierRow, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'dossierId', foreignKeyConstraintName: 'vss_dossier_blobs_dossierId_fkey' })
  dossier?: VssDossierRow;

  @PrimaryColumn({ type: 'bytea', primaryKeyConstraintName: 'vss_dossier_blobs_pkey' })
  blobId: Buffer;

  @PrimaryColumn({ type: 'int', primaryKeyConstraintName: 'vss_dossier_blobs_pkey' })
  index: number;

  @Column({ type: 'int' })
  count: number;

  @Column({ type: 'bytea' })
  data: Buffer;

  @Column({ type: 'date' })
  week: string;
}
