import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ChannelMember } from './channel-member.entity';

/** `current` is what readers are served; `pending` is a write whose seed is not confirmed distributed. */
export type SealedNicknameStatus = 'current' | 'pending';

/**
 * One sealed community nickname record (migration 266; sealed-names, nicknames N2): a member's
 * nickname sealed by a device as a Graine one-message session, text `state1:nickname:<workspace>:<member>`.
 * The server holds ciphertext and the CLEAR columns a decision is taken on - never the seed, never the
 * text. One record per member row, in its own table (see the migration for why); deleted with the
 * member row (`ON DELETE CASCADE`). At most one `current` and one `pending` row per member.
 */
@Entity('sealed_nickname_records')
@Index('UQ_sealed_nickname_member_status', ['memberId', 'status'], { unique: true })
@Index('IDX_sealed_nickname_workspace', ['workspaceId'])
@Index('IDX_sealed_nickname_session', ['sessionId'])
@Check('CK_sealed_nickname_status', `"status" IN ('current', 'pending')`)
@Check('CK_sealed_nickname_counter', `"counter" BETWEEN 1 AND 4294967295`)
@Check('CK_sealed_nickname_rev', `"basedOnPlainRev" >= 0`)
export class SealedNicknameRecord {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  workspaceId: string;

  /** The membership row the record is about (`channel_members.id`, the id a nickname report names). */
  @Column({ type: 'uuid' })
  memberId: string;

  @ManyToOne(() => ChannelMember, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'memberId', foreignKeyConstraintName: 'FK_sealed_nickname_member' })
  member?: ChannelMember;

  /** The record's version and the index of its one message (bigint, read as a string by the driver). */
  @Column({ type: 'bigint' })
  counter: string;

  @Column({ type: 'varchar', length: 64 })
  sessionId: string;

  /** The writer, as the server saw the caller; replaced by the erasure marker when that account is erased. */
  @Column({ type: 'varchar', length: 255 })
  minterUserId: string;

  /** The clear nickname revision (`channel_members."nicknameRev"`) the record mirrors. */
  @Column({ type: 'bigint', default: 0 })
  basedOnPlainRev: string;

  /** CLEAR: the record resets the nickname. The sealed body must agree, or every reader refuses it. */
  @Column({ type: 'boolean' })
  isReset: boolean;

  @Column({ type: 'bytea' })
  nonce: Buffer;

  @Column({ type: 'bytea' })
  ciphertext: Buffer;

  @Column({ type: 'bytea' })
  signature: Buffer;

  @Column({ type: 'varchar', length: 16, default: 'current' })
  status: SealedNicknameStatus;

  @UpdateDateColumn()
  updatedAt: Date;
}
