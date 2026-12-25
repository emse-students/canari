import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { User } from './entities/user.entity';
import { ProfileChange } from './entities/profile-change.entity';
import { ProfileCorrectionRequest } from './entities/profile-correction-request.entity';
import { ProfileCorrectionNotPendingError } from './profile-correction.errors';
import { MiconnectEditorClient } from './miconnect-editor.client';
import { ReaderFeedPagesClient } from './reader-feed-pages.client';
import { loadGrid } from './grid';
import { legacyColumns, validateProfileEdit, type ProfileSnapshot } from './miconnect-profile';
import { ProfileEditInvalidError, ProfileEditNotLinkedError } from './profile-edit.errors';
import { UserRowGoneError, updateUserColumns } from './user-write';

/** What an applied edit reports back. `changeId` is null when nothing differed and nothing was traced. */
export interface ProfileEditResult {
  user: User;
  changed: boolean;
  changeId: string | null;
}

/**
 * An admin edits a person's MiConnect profile from Canari (D9, D10).
 *
 * THE ORDER IS THE DESIGN: authentik first, because it is the source of truth and every other
 * application reads it at the next sign-in (D14); then Canari's own row, because Canari never
 * re-reads authentik for an active session (a session is 30 days idle, so "the next sign-in" would be
 * never); then the audit row, in the SAME transaction as that row, so a trace exists exactly when
 * both sources were written. A failure at authentik stops everything with nothing changed; a failure
 * after it is logged loud, because the sources now disagree until the person's next sign-in
 * re-reads the profile into Canari's columns.
 */
@Injectable()
export class ProfileEditService {
  private readonly logger = new Logger(ProfileEditService.name);

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly dataSource: DataSource,
    private readonly editor: MiconnectEditorClient,
    private readonly feedPages: ReaderFeedPagesClient
  ) {}

  /**
   * Applies `input` as `targetId`'s whole profile, on behalf of `actorId`.
   *
   * Throws a typed error from `profile-edit.errors.ts` for every refusal; the estate and token are
   * checked BEFORE the database is touched, so the dev refusal costs nothing and reveals nothing.
   *
   * With `requestId`, the edit answers that correction request (WP4b): the audit row names it, and
   * the request is marked applied in the SAME transaction, so a request is answered exactly when
   * both sources hold the edit. The caller has CLAIMED the request (`applying`) before this runs, so
   * two admins cannot both write authentik; the guarded update here confirms the claim still holds.
   */
  async applyEdit(
    targetId: string,
    actorId: string,
    input: unknown,
    opts: { requestId?: string } = {}
  ): Promise<ProfileEditResult> {
    this.logger.log(`[PROFILE_EDIT] actor=${actorId.slice(0, 8)} target=${targetId.slice(0, 8)}`);
    // The estate first: on dev nothing else is worth reading, and nothing about the request leaks.
    this.editor.assertAvailable();
    const checked = validateProfileEdit(input, await loadGrid(this.dataSource));
    if (!checked.ok) {
      this.logger.warn(
        `[PROFILE_EDIT] refused: invalid (${checked.problems.map((p) => p.field).join(',')})`
      );
      throw new ProfileEditInvalidError(checked.problems);
    }

    const user = await this.users.findOne({ where: { id: targetId } });
    if (!user) {
      this.logger.warn(`[PROFILE_EDIT] refused: ${targetId.slice(0, 8)} is not a Canari user`);
      throw new NotFoundException(`User #${targetId} not found`);
    }
    if (!user.miconnectUuid) {
      this.logger.warn(`[PROFILE_EDIT] refused: ${targetId.slice(0, 8)} has no miconnect uuid yet`);
      throw new ProfileEditNotLinkedError();
    }

    const record = await this.editor.findUserByUuid(user.miconnectUuid);
    const existing = record.attributes.profile;
    const before = existing && typeof existing === 'object' ? (existing as ProfileSnapshot) : null;
    // Unknown keys of a future profile version survive the edit; the five this form owns win.
    const after: ProfileSnapshot = { ...before, ...checked.profile };

    const unchanged = before !== null && canonical(before) === canonical(after);
    if (!unchanged) {
      // The profile key alone: MiConnect merges it into the stored attributes, every other key kept.
      await this.editor.writeUser(user.miconnectUuid, {
        name: `${after.firstName} ${after.lastName}`,
        attributes: { profile: after },
      });
      this.logger.log(`[PROFILE_EDIT] authentik written for ${targetId.slice(0, 8)}`);
    } else {
      this.logger.log(
        `[PROFILE_EDIT] ${targetId.slice(0, 8)}: authentik already holds this profile`
      );
    }

    // What the person READS is decided by the campus and the cursus of THE ROW (the spaces of
    // `reader-spaces.ts`): read before the write, compared after it.
    const spacesBefore = canonical({ campus: user.campus, cursus: user.cursus });
    let result: ProfileEditResult;
    try {
      result = await this.dataSource.transaction(async (manager) => {
        const columns = {
          campus: after.campus,
          cursus: after.cursus,
          posts: after.posts,
          firstName: after.firstName,
          lastName: after.lastName,
          displayName: `${after.firstName} ${after.lastName}`,
          ...legacyColumns(after.cursus),
        };
        // The profile columns of the row, never a save of the copy read above: that copy predates
        // the authentik round-trip, and a save would write back every other column changed since
        // and re-insert a row deleted since. A row gone answers 404 and rolls the audit back.
        await updateUserColumns(
          manager.getRepository(User),
          targetId,
          columns,
          'profile.edit',
          this.logger
        );
        Object.assign(user, columns);
        let changeId: string | null = null;
        if (!unchanged) {
          const change = await manager.save(
            ProfileChange,
            manager.create(ProfileChange, {
              userId: targetId,
              actorId,
              before,
              after,
              requestId: opts.requestId ?? null,
            })
          );
          changeId = change.id;
        }
        if (opts.requestId) {
          const answered = await manager.update(
            ProfileCorrectionRequest,
            { id: opts.requestId, status: 'applying' },
            { status: 'applied', resolvedAt: new Date(), resolvedBy: actorId }
          );
          if (answered.affected !== 1) throw new ProfileCorrectionNotPendingError();
        }
        return { user, changed: !unchanged, changeId };
      });
    } catch (err) {
      if (err instanceof UserRowGoneError) {
        // Only an account erasure deletes a user row, so there is no Canari row left to disagree
        // with: authentik keeps the edit, which belongs to the person's MiConnect account.
        this.logger.error(
          `[PROFILE_EDIT] authentik was written for ${targetId.slice(0, 8)} but the Canari account ` +
            `was deleted meanwhile - no row and no audit written`
        );
        throw err;
      }
      this.logger.error(
        `[PROFILE_EDIT] authentik was written for ${targetId.slice(0, 8)} but Canari's row and the ` +
          `audit were NOT (${String(err)}) - the sources disagree until the person's next sign-in`
      );
      throw err;
    }
    // Their feed was cached under the profile they had: dropped when the spaces they read moved.
    if (canonical({ campus: after.campus, cursus: after.cursus }) !== spacesBefore) {
      await this.feedPages.dropFor(targetId, 'a profile correction');
    }
    return result;
  }
}

/**
 * A value serialized with every object's keys in a stable order, so two equal profiles compare
 * equal. Needed because authentik stores `attributes` as jsonb, which hands keys back in ITS order
 * (shortest first), not the order they were written in.
 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
