import { Check, Column, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** What a sealed state record is the state OF. Each kind has its own sealed text (`state1:<kind>:<id>`). */
export type SealedStateKind = 'community' | 'salon' | 'roles';

/**
 * `current` is what readers are served; `pending` is a write whose seed is not confirmed distributed;
 * `erased` is the TOMBSTONE of an erased minter's record: only its counter (the record's floor) is
 * kept, never served.
 */
export type SealedStateStatus = 'current' | 'pending' | 'erased';

/**
 * One sealed community state record (migration 220; sealed-names, slice E1): the name, slug or role
 * labels of a community, or a salon's name, sealed by a member's device as a Graine v2 one-message
 * session. The server holds ciphertext and the columns it needs to serve and order it - never the
 * seed, never the plaintext.
 *
 * Every column a decision is taken on is CLEAR (`kind`, ids, `counter`, `sessionId`,
 * `minterUserId`, `basedOnPlainRev`, `originHint`, `status`). There is no endorsement column: the
 * minter's endorsement travels with the seed frame, and a row alone could not verify it.
 *
 * AT MOST ONE `current` AND ONE `pending` ROW PER RECORD, by two PARTIAL unique indexes that include
 * `status`: a `channelId` NULL (community, roles) defeats a plain unique index, so the key is split
 * by nullness. Deleted with its community or salon; NOT with its author's account (the record
 * outlives its author, and a present permission holder re-seals it, E1b).
 */
@Entity('sealed_state_records')
@Index('UQ_sealed_state_record_community', ['workspaceId', 'kind', 'status'], {
  unique: true,
  where: '"channelId" IS NULL',
})
@Index('UQ_sealed_state_record_salon', ['channelId', 'status'], {
  unique: true,
  where: `"kind" = 'salon'`,
})
@Index('IDX_sealed_state_record_session', ['sessionId'])
@Index('IDX_sealed_state_record_workspace', ['workspaceId'])
@Check('CK_sealed_state_kind', `"kind" IN ('community', 'salon', 'roles')`)
@Check('CK_sealed_state_status', `"status" IN ('current', 'pending', 'erased')`)
@Check('CK_sealed_state_origin', `"originHint" IN ('authored', 'mirrored')`)
@Check('CK_sealed_state_counter', `"counter" BETWEEN 1 AND 4294967295`)
@Check('CK_sealed_state_rev', `"basedOnPlainRev" >= 0`)
@Check('CK_sealed_state_scope', `("kind" = 'salon') = ("channelId" IS NOT NULL)`)
export class SealedStateRecord {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 16 })
  kind: SealedStateKind;

  @Column({ type: 'uuid' })
  workspaceId: string;

  /** The salon, for `kind = 'salon'`; NULL for the community's and the roles' records. */
  @Column({ type: 'uuid', nullable: true })
  channelId: string | null;

  /** The record's version and the index of its one message: bigint, 1 to 2^32 - 1. Read as a string by the driver. */
  @Column({ type: 'bigint' })
  counter: string;

  /** The fresh Graine session the record is sealed in; what a reader asks the key group for. */
  @Column({ type: 'varchar', length: 64 })
  sessionId: string;

  /** The writer, as the server saw the caller. A reader checks it against the session's ENDORSED minter. */
  @Column({ type: 'varchar', length: 255 })
  minterUserId: string;

  /** The plaintext revision of its kind this record mirrors (clear, so it is comparable without opening). */
  @Column({ type: 'bigint', default: 0 })
  basedOnPlainRev: string;

  /** `authored` or `mirrored`, as the writer says; the sealed body repeats it, and a reader trusts the body. */
  @Column({ type: 'varchar', length: 16 })
  originHint: 'authored' | 'mirrored';

  @Column({ type: 'bytea' })
  nonce: Buffer;

  @Column({ type: 'bytea' })
  ciphertext: Buffer;

  /** The session key's Ed25519 signature over the header, nonce and ciphertext. */
  @Column({ type: 'bytea' })
  signature: Buffer;

  @Column({ type: 'varchar', length: 16, default: 'current' })
  status: SealedStateStatus;

  /**
   * When the minter's account was erased (migration 241), stamped by `account-erasure.ts`; NULL while
   * the minter exists. A sweep deletes the row 30 days later unless a present holder re-sealed the
   * record (the new row has no stamp). `minterUserId` itself stays: the sealed header binds it.
   */
  @Column({ type: 'timestamp', nullable: true, default: null })
  minterErasedAt: Date | null;

  @UpdateDateColumn()
  updatedAt: Date;
}
