import { Check, Column, Entity, PrimaryColumn } from 'typeorm';
import type { CanaquizCharacter } from '../canaquiz-character';

/**
 * A member's CanaQuiz character (owner, 2026-12-10; migration `048_canaquiz_characters.sql`,
 * docs/wiki/frontend/modules/canaquiz.md "Characters"): seven catalogue indices, a cosmetic choice
 * bound to the ACCOUNT so it is the same on every device and survives a reinstall. No row means the
 * member never chose one. No foreign key: `users.id` is the OIDC subject, and the row goes with the
 * account (`CORE_ERASURE_STATEMENTS`).
 */
@Entity('canaquiz_characters')
@Check('CHK_canaquiz_characters_spec_object', `jsonb_typeof("spec") = 'object'`)
export class CanaquizCharacterRow {
  @PrimaryColumn({
    type: 'varchar',
    length: 255,
    primaryKeyConstraintName: 'canaquiz_characters_pkey',
  })
  userId!: string;

  @Column({ type: 'jsonb' })
  spec!: CanaquizCharacter;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;
}
