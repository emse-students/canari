import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Association } from './association.entity';

/** The kinds a student may ask for: never an institution (the School's, a platform admin's alone). */
export const REQUESTABLE_KINDS = ['association', 'list'] as const;
export type RequestableKind = (typeof REQUESTABLE_KINDS)[number];

/** `pending` until the BDE (or a platform admin) decides, or the requester withdraws it. */
export type AssociationRequestStatus = 'pending' | 'accepted' | 'refused' | 'withdrawn';

/**
 * Most PENDING requests one account may hold at once (owner, 2026-12-24). The limit is read from the
 * table, never from a clock: a requester who files a fourth waits for a decision or withdraws one,
 * so a flood is bounded by what the BDE has not yet read, whatever the time.
 */
export const ASSOCIATION_REQUEST_PENDING_LIMIT = 3;

/**
 * One student's request to create an association or a list that depends on a BDE (migration 246).
 * The BDE's `MANAGE_ASSO` holders and the platform admins decide; an accepted request creates the
 * entity through `AssociationsService.create` and names it in `createdAssociationId`.
 */
@Entity('association_creation_requests')
@Check('association_creation_requests_type_check', `"type" IN ('association', 'list')`)
@Check(
  'association_creation_requests_status_check',
  `"status" IN ('pending', 'accepted', 'refused', 'withdrawn')`
)
export class AssociationCreationRequest {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'association_creation_requests_pkey',
  })
  id: string;

  @Column({ type: 'varchar', length: 255 })
  requesterId: string;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  @Column({ type: 'varchar', length: 2000, nullable: true })
  description: string | null;

  @Column({ type: 'varchar', length: 16 })
  type: RequestableKind;

  @Column({ type: 'text', nullable: true })
  logoUrl: string | null;

  /** The BDE the entity will depend on: its parent once created. */
  @Column({ type: 'uuid' })
  bdeId: string;

  @ManyToOne(() => Association, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'bdeId',
    foreignKeyConstraintName: 'association_creation_requests_bdeId_fkey',
  })
  bde?: Association;

  @Column({ type: 'varchar', length: 16, default: 'pending' })
  status: AssociationRequestStatus;

  @Column({ type: 'varchar', length: 255, nullable: true })
  decidedBy: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  decidedAt: Date | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  refusalReason: string | null;

  @Column({ type: 'uuid', nullable: true })
  createdAssociationId: string | null;

  @ManyToOne(() => Association, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'createdAssociationId',
    foreignKeyConstraintName: 'association_creation_requests_createdAssociationId_fkey',
  })
  createdAssociation?: Association;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
