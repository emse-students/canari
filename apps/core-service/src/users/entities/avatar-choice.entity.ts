import { Check, Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * A member who chose to show NO profile photo (owner, 2026-12-06; migration
 * `044_avatar_choices.sql`, docs/wiki/services/core-service-avatars.md "The avatar choice").
 *
 * A row means "none": initials, and the gallery is never asked. No row means the member chose
 * nothing here, and MiGallery's own choice or automatic pick is served as before. Choosing a photo
 * happens at MiGallery, so Canari stores no photo id, no crop and no image. No foreign key:
 * `users.id` is the OIDC subject, and the row goes with the account (`CORE_ERASURE_STATEMENTS`).
 */
@Entity('avatar_choices')
@Check('CHK_avatar_choices_mode', `"mode" IN ('none')`)
export class AvatarChoice {
  @PrimaryColumn({ type: 'varchar', length: 255 })
  userId!: string;

  @Column({ type: 'varchar', length: 8 })
  mode!: 'none';

  @Column({ type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;
}
