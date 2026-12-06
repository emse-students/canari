import { Check, Column, Entity, PrimaryColumn } from 'typeorm';

/** What a member chose: a MiGallery photo cut to a square, or no photo at all. */
export type AvatarChoiceMode = 'photo' | 'none';

/**
 * A member's own choice of their Canari profile photo (owner, 2026-12-06; migration
 * `043_avatar_choices.sql`, docs/wiki/services/core-service.md "The avatar choice").
 *
 * A REFERENCE, NEVER A COPY: the photo stays in MiGallery (already moderated) and the square is
 * three integers, so nothing a member uploads reaches Canari. No row means the member chose nothing
 * and MiGallery's automatic pick stays. No foreign key: `users.id` is the OIDC subject, and the row
 * goes with the account (`CORE_ERASURE_STATEMENTS`).
 */
@Entity('avatar_choices')
@Check('CHK_avatar_choices_mode', `"mode" IN ('photo', 'none')`)
export class AvatarChoice {
  @PrimaryColumn({ type: 'varchar', length: 255 })
  userId!: string;

  @Column({ type: 'varchar', length: 8 })
  mode!: AvatarChoiceMode;

  /** The MiGallery asset of a `photo` choice; null for `none`. */
  @Column({ type: 'varchar', length: 64, nullable: true })
  assetId!: string | null;

  /** Left edge of the square, per-mille of the preview's width. */
  @Column({ type: 'smallint', nullable: true })
  cropX!: number | null;

  /** Top edge of the square, per-mille of the preview's height. */
  @Column({ type: 'smallint', nullable: true })
  cropY!: number | null;

  /** Side of the square, per-mille of the preview's SHORTER side. */
  @Column({ type: 'smallint', nullable: true })
  cropSize!: number | null;

  /** When MiGallery first said the chosen photo is gone; the initials are drawn since. */
  @Column({ type: 'timestamptz', nullable: true })
  lapsedAt!: Date | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;
}
