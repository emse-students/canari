import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleInit,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository, SelectQueryBuilder } from 'typeorm';
import { randomBytes } from 'node:crypto';
import axios from 'axios';
import { loadGrid, type Grid } from './grid';
import { User } from './entities/user.entity';
import { AdminFlagChange } from './entities/admin-flag-change.entity';
import {
  decodeJournalCursor,
  encodeJournalCursor,
  type AdminFlagJournalPage,
  type AdminFlagJournalRow,
} from './admin-flag-journal';
import { readSchoolMail } from './mail-class';
import { schoolMailDigestOf } from './school-mail-digest';
import {
  MAIL_SENDER_DAILY_CAP,
  MAIL_SENDER_DAILY_WARN,
  MailSenderVolume,
  MailSendersDailyCapException,
} from './mail-sender-volume';
import {
  BioErasure,
  type BioErasureActorRole,
  type BioErasurePlace,
} from './entities/bio-erasure.entity';
import { BioErasureAccountBeingErasedError } from './bio-erasure.errors';
import { erasureStateIn, lockSubject } from '../account-erasure/account-erasure.service';
import {
  CreateUserDto,
  UpdateUserDto,
  PublicUserDto,
  DirectoryQueryDto,
  DirectoryUserRow,
} from './dto/user.dto';
import { applyFuzzyNameSearch, NAME_SORT_GROUP, NAME_SORT_KEY } from './userSearch';
import {
  DEFAULT_PEOPLE_SOURCE,
  PEOPLE_NAME_KEY,
  PEOPLE_SOURCES,
  applyPeopleSearch,
  decodePeopleCursor,
  encodePeopleCursor,
  type AdminPeoplePage,
  type AdminPeopleSummary,
  type AdminPersonRow,
  type PeopleSource,
} from './admin-people';
import { readAccountTotals, type AccountTotals } from './admin-account-totals';
import {
  PEOPLE_NAMES_MAX,
  changedProfileFields,
  type ProfileChangePage,
  type ProfileChangeRow,
} from './profile-change-history';
import { AlumniMergeService } from './alumni-merge.service';
import { cursusEntryFilter } from './cursus-filter';
import { earliestCursus, type UserSearchRow } from './user-search-row';
import { UserBlocksService } from './user-blocks.service';
import { isMailClass, NO_SCHOOL_MAIL } from './mail-class';
import {
  EMPTY_PROFILE,
  legacyColumns,
  profileChanges,
  type MiconnectProfile,
  type ProfileSnapshot,
} from './miconnect-profile';
import { socialUrl } from '../internal/service-urls';
import { RefusalCode, refusalBody } from '../common/refusal-codes';
import {
  HELD_NOTEPAD_SQL,
  NotepadChangedException,
  NotepadMovedException,
  heldNotepad,
  notepadDigest,
} from './notepad';
import { assertMintableUserId } from './user-id';
import { UserIdTakenError, UserRowGoneError, updateUserColumns } from './user-write';
import {
  assertReviewCohortConfigured,
  isInReviewCohort,
  reviewCohort,
  sameSideOfReviewCohort,
  ReviewCohortBoundaryException,
} from '../review-cohort';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';

/** Service managing user persistence and OIDC upsert logic. */
@Injectable()
export class UsersService implements OnModuleInit {
  private readonly logger = new Logger(UsersService.name);

  /** Distinct school senders each account asked about today (`mailSendersOf`, a report only). */
  private readonly mailSenderVolume = new MailSenderVolume();

  /**
   * The ambiguous school-mail digests already said at warn by this process (`mailSendersOf`): the
   * same two rows would otherwise repeat the line at every inbox load of every reader.
   */
  private readonly ambiguousDigestsSaid = new Set<string>();

  /**
   * The accounts already said at warn for asking `mailSendersOf` with no mail class: a client that
   * should not have asked would otherwise repeat the line at every inbox page (review of #4289).
   */
  private readonly classlessMailSendersSaid = new Set<string>();

  private readonly internalSecret = process.env.INTERNAL_SECRET ?? '';

  /**
   * Told when an account is CREATED, to put an Alumni duplicate in the admins' queue the moment it
   * appears. A property dependency, so the specs that build this service by hand need no new
   * argument; `alumni-duplicate-queue.wiring.spec` holds that Nest refuses to boot without it.
   */
  @Inject(AlumniMergeService) private readonly alumniMerge?: AlumniMergeService;

  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly dataSource: DataSource,
    private readonly blocksService: UserBlocksService
  ) {}

  /** The campus and formation grid, as the sign-in parser and the profile edit check a profile against it. */
  readGrid(): Promise<Grid> {
    return loadGrid(this.dataSource);
  }

  /**
   * Enables the PostgreSQL extensions used by user search: `unaccent` (accent-insensitive
   * matching) and `pg_trgm` (trigram similarity, for typo-tolerant fuzzy matching and ranking).
   */
  async onModuleInit(): Promise<void> {
    // A bad SERVICE_ACCOUNT_USER_ID entry stops the boot HERE, before anything is served.
    this.logger.log(`[REVIEW_COHORT] ${assertReviewCohortConfigured()} review account(s)`);
    await this.dataSource.query('CREATE EXTENSION IF NOT EXISTS unaccent');
    await this.dataSource.query('CREATE EXTENSION IF NOT EXISTS pg_trgm');
    this.logger.log('unaccent + pg_trgm extensions ready');
  }

  /**
   * Creates a NEW user and returns it; an id that already has a row is refused with
   * {@link UserIdTakenError} (409) and the row is left as it is.
   *
   * An `INSERT ... ON CONFLICT DO NOTHING`, never a save: a save of an entity whose id exists
   * overwrites that row with the payload's columns.
   */
  async create(createUserDto: CreateUserDto): Promise<User> {
    // The administrator's mint point: the same rule as the sign-in callback (`user-id.ts`).
    assertMintableUserId(createUserDto.id, this.logger, 'admin-create');
    const result = await this.userRepository
      .createQueryBuilder()
      .insert()
      .into(User)
      .values(this.userRepository.create(createUserDto))
      .orIgnore()
      .returning(['id'])
      .execute();
    if ((result.raw as unknown[]).length !== 1) {
      this.logger.warn(
        `[users.create] refused: user=${createUserDto.id.slice(0, 8)} already exists`
      );
      throw new UserIdTakenError(createUserDto.id);
    }
    this.logger.log(`[users.create] user=${createUserDto.id.slice(0, 8)} created`);
    return this.findOne(createUserDto.id);
  }

  /** Finds a user by ID, throwing NotFoundException if not found. */
  async findOne(id: string): Promise<User> {
    const user = await this.userRepository.findOne({ where: { id } });
    if (!user) {
      throw new NotFoundException(`User #${id} not found`);
    }
    return user;
  }

  /**
   * The public profiles of `ids`, in ONE query, in no guaranteed order.
   *
   * AN ID THAT MATCHES NOTHING IS SIMPLY ABSENT FROM THE ANSWER, and that is the whole contract:
   * `findOne` throws 404 for one missing user, which is the right shape when the caller asked about
   * exactly one and can act on the refusal. A batch cannot borrow it - one deleted account would
   * refuse the nineteen live ones beside it - so the caller reads absence per id and classifies it
   * itself, exactly as it classifies a 404 today.
   *
   * The cap is the caller's problem to respect and this method's to state: the controller refuses a
   * longer list rather than letting an unbounded `IN (...)` reach Postgres.
   */
  async findManyPublic(ids: string[]): Promise<PublicUserDto[]> {
    if (ids.length === 0) return [];
    const users = await this.userRepository.find({ where: { id: In(ids) } });
    const merging = await this.mergingDuplicateIds(users.map((u) => u.id));
    this.logger.debug(
      `[users.batch] ${users.length} profile(s), ${merging.size} Alumni duplicate(s) waiting for their merge`
    );
    return users.map((user) => ({
      ...this.toPublicDto(user),
      ...(merging.has(user.id) ? { merging: true as const } : {}),
    }));
  }

  /**
   * Which of these accounts is the DUPLICATE of an open Alumni merge (the rule of
   * {@link applyMergingDuplicateVisibility}, read the other way round): a roster-fed picker cannot
   * hide it with a query, so the batch read names it.
   */
  async mergingDuplicateIds(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.userRepository
      .createQueryBuilder('user')
      .select(['user.id'])
      .where('user.id IN (:...ids)', { ids })
      .andWhere(
        `EXISTS (SELECT 1 FROM alumni_merges merging WHERE merging."duplicateUuid" = user.miconnectUuid AND merging."completedAt" IS NULL)`
      )
      .getMany();
    return new Set(rows.map((r) => r.id));
  }

  /**
   * Writes the provided fields to the user, then answers the row as it now stands.
   *
   * The fields go out as ONE column update of the row (`updateUserColumns`), never a save of a copy
   * read first: a user write updates the columns it names and never saves the row it read.
   */
  async update(id: string, updateUserDto: UpdateUserDto): Promise<User> {
    // The columns this route owns, named one by one: a field added to the DTO reaches the row only
    // once it is written here.
    if (updateUserDto.bio !== undefined) {
      await updateUserColumns(
        this.userRepository,
        id,
        { bio: updateUserDto.bio },
        'users.update',
        this.logger
      );
    } else {
      this.logger.debug(`[users.update] user=${id.slice(0, 8)} nothing to write`);
    }
    return this.findOne(id);
  }

  /**
   * Empties a person's bio (a moderator's erasure, owner 2026-11-15, decision 16) and RECORDS it: the
   * `bio_erasures` row - the erased text, the actor, their role, the reason - and `bio = NULL` are ONE
   * transaction, so there is never an erasure without its recoverable text nor a record of one that did
   * not happen. The row is read `FOR UPDATE`, so two erasures cannot both record the same text. The
   * column goes to NULL, never to a text, as one column-scoped update like every user write; a deleted
   * row is the typed `UserRowGoneError` (404). A bio already empty writes nothing and answers `false`.
   */
  async eraseBio(
    id: string,
    record: {
      actorId: string;
      actorRole: BioErasureActorRole;
      reason: string;
      place: BioErasurePlace;
      reasonShown: boolean;
    }
  ): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      // The SAME per-subject lock `requestErasure` takes, before anything is read: an erasure of the
      // account either committed before this (the row is gone: 404) or waits for it. Without it, one
      // could run between the read and the insert and leave the erased text of a deleted account here.
      await lockSubject(manager, id);
      if ((await erasureStateIn(manager, id)) !== 'none') {
        this.logger.log(`[users.eraseBio] user=${id} account being erased - nothing recorded`);
        throw new BioErasureAccountBeingErasedError();
      }
      const rows: { bio: string | null }[] = await manager.query(
        'SELECT bio FROM users WHERE id = $1 FOR UPDATE',
        [id]
      );
      if (rows.length === 0) throw new UserRowGoneError(id);
      const bio = rows[0].bio;
      if (bio === null || bio.trim() === '') {
        this.logger.debug(`[users.eraseBio] user=${id.slice(0, 8)} bio already empty`);
        return false;
      }
      await manager.save(
        BioErasure,
        manager.create(BioErasure, {
          targetUserId: id,
          actorUserId: record.actorId,
          actorRole: record.actorRole,
          erasedBio: bio,
          reason: record.reason,
          placeKind: record.place?.kind ?? null,
          placeName: record.place?.name ?? null,
          reasonShown: record.reasonShown,
        })
      );
      await updateUserColumns(
        manager.getRepository(User),
        id,
        { bio: null },
        'users.eraseBio',
        this.logger
      );
      return true;
    });
  }

  /**
   * Whether the caller still holds a notepad to move - the FACT the 1.8.2+ client asks first, so a
   * device of an account whose notepad moved (every brand-new one) is answered 200 `{ held: false }`
   * instead of the 410 `NOTEPAD_MOVED` of {@link getNotes}, which a browser files as a console error
   * on every new device. Reads nothing of the notepad itself.
   */
  async notepadHeld(id: string): Promise<{ held: boolean }> {
    const held = !!heldNotepad(await this.findOne(id));
    this.logger.debug(`[NOTES] held-check by ${id.slice(0, 8)} - held=${held}`);
    return { held };
  }

  /**
   * Returns the caller's personal notepad as stored: the ciphertext, plus the
   * legacy plaintext when the note predates encryption and has not been
   * re-saved yet. Only one of the two is ever meaningful.
   *
   * A caller holding NO notepad is answered 410 `NOTEPAD_MOVED` (`notepad.ts`): the notepad has moved
   * into "Mes notes", so an empty one is not an empty notepad to edit but a route that has retired.
   */
  async getNotes(id: string): Promise<{ ciphertext: string; legacyNotes: string }> {
    const user = await this.findOne(id);
    if (!heldNotepad(user)) {
      this.logger.debug(`[NOTES] read by ${id.slice(0, 8)} - none held, answered NOTEPAD_MOVED`);
      throw new NotepadMovedException();
    }
    return {
      ciphertext: user.notesCiphertext ?? '',
      legacyNotes: user.notesCiphertext ? '' : (user.notes ?? ''),
    };
  }

  /**
   * Persists the caller's notepad ciphertext, and drops the legacy plaintext:
   * once an encrypted copy exists, keeping the readable one would defeat the
   * whole change.
   *
   * ONLY OVER A NOTEPAD STILL HELD: an older build may keep editing one that has not moved yet, but
   * none is CREATED any more, and none is written back after its move - the condition is in the same
   * statement as the write, so a save racing the move either lands first (and the move, naming the
   * digest it read, is refused `NOTEPAD_CHANGED`) or finds nothing and is answered `NOTEPAD_MOVED`.
   */
  async setNotes(id: string, ciphertext: string): Promise<void> {
    const user = await this.findOne(id);
    const [rows] = (await this.userRepository.query(
      `UPDATE users SET "notesCiphertext" = $2, notes = NULL WHERE id = $1 AND ${HELD_NOTEPAD_SQL} IS NOT NULL RETURNING id`,
      [user.id, ciphertext]
    )) as [Array<{ id: string }>, number];
    if (rows.length === 0) {
      // Nothing written: the row went since its read (as `updateUserColumns` answers it), or it
      // holds no notepad - moved, or never written.
      if (!(await this.userRepository.findOne({ where: { id: user.id } }))) {
        this.logger.warn(`[NOTES] user row gone since its read user=${id.slice(0, 8)} - not saved`);
        throw new UserRowGoneError(id);
      }
      this.logger.log(
        `[NOTES] save by ${id.slice(0, 8)} refused - no notepad held (moved, or never written)`
      );
      throw new NotepadMovedException();
    }
  }

  /**
   * Deletes the caller's notepad once it has been posted into "Mes notes" - only when `digest` names
   * the notepad held NOW (`notepadDigest` of what `getNotes` served). The notepad, its legacy
   * plaintext and its key go in ONE conditional statement: a save that lands between the mover's
   * read and this call changes the held value, the condition fails, and nothing is deleted
   * (`NOTEPAD_CHANGED`). None held is `NOTEPAD_MOVED` - another device of the account moved it first,
   * which is the answer the mover wanted too.
   *
   * @returns once the notepad is gone; throws a typed refusal otherwise
   */
  async moveNotes(id: string, digest: string): Promise<void> {
    const user = await this.findOne(id);
    const held = heldNotepad(user);
    if (!held) {
      this.logger.log(`[NOTES] move by ${id.slice(0, 8)} - none held any more (moved already)`);
      throw new NotepadMovedException();
    }
    if (notepadDigest(held) !== digest) {
      this.logger.warn(
        `[NOTES] move by ${id.slice(0, 8)} REFUSED - the digest names another notepad than the one held (saved since its read); nothing deleted`
      );
      throw new NotepadChangedException();
    }
    const [rows] = (await this.userRepository.query(
      `UPDATE users SET notes = NULL, "notesCiphertext" = NULL, "notesKey" = NULL WHERE id = $1 AND ${HELD_NOTEPAD_SQL} = $2 RETURNING id`,
      [user.id, held]
    )) as [Array<{ id: string }>, number];
    if (rows.length === 0) {
      // Changed or moved between the read and the write: the re-read says which.
      const again = heldNotepad(await this.findOne(id));
      this.logger.warn(
        `[NOTES] move by ${id.slice(0, 8)} lost a race - ${again ? 'saved since' : 'moved since'}; nothing deleted by this call`
      );
      throw again ? new NotepadChangedException() : new NotepadMovedException();
    }
    this.logger.log(`[NOTES] notepad of ${id.slice(0, 8)} moved into "Mes notes" - deleted here`);
  }

  /**
   * Returns the caller's notepad key, generating it on first use. 32 random bytes
   * hex, mirroring an association's vault key. It is served only to its owner and
   * is kept server-side by design (a forgotten PIN never loses notes); it adds no
   * protection against whoever can read this service's database.
   *
   * TWO FIRST CALLS AGREE ON ONE KEY. The key is written by ONE conditional statement that keeps a
   * key already there (`COALESCE`) and answers the key the row holds once it ran; PostgreSQL makes
   * the second of two concurrent statements wait for the first and re-read the row, so both answer
   * the first one's key. A note encrypted under a key a later write replaced would be unreadable.
   */
  async getOrCreateNotesKey(id: string): Promise<string> {
    const user = await this.findOne(id);
    // No notepad held, no key served or minted: the notepad has moved (`notepad.ts`).
    if (!heldNotepad(user)) {
      this.logger.debug(
        `[NOTES] key asked by ${id.slice(0, 8)} - none held, answered NOTEPAD_MOVED`
      );
      throw new NotepadMovedException();
    }
    if (user.notesKey) return user.notesKey;

    const minted = randomBytes(32).toString('hex');
    // `UPDATE ... RETURNING` through TypeORM's postgres driver answers `[rows, affectedCount]`.
    const [rows] = (await this.userRepository.query(
      `UPDATE users SET "notesKey" = COALESCE("notesKey", $2) WHERE id = $1 RETURNING "notesKey"`,
      [id, minted]
    )) as [Array<{ notesKey: string }>, number];
    const stored = rows[0]?.notesKey;
    if (!stored) {
      this.logger.warn(
        `[NOTES] user row gone since its read user=${id.slice(0, 8)} - no key minted`
      );
      throw new UserRowGoneError(id);
    }
    if (stored === minted) {
      this.logger.log(`[NOTES] generated a notepad key for ${id.slice(0, 8)}`);
    } else {
      this.logger.log(
        `[NOTES] another call minted the notepad key of ${id.slice(0, 8)} first - answering that one`
      );
    }
    return stored;
  }

  /** Maps a User entity to a PublicUserDto, stripping internal fields. */
  toPublicDto(user: User): PublicUserDto {
    return {
      id: user.id,
      displayName: user.displayName,
      firstName: user.firstName,
      lastName: user.lastName,
      promo: user.promo,
      formation: user.formation,
      campus: user.campus ?? null,
      cursus: user.cursus ?? [],
      posts: user.posts ?? [],
      bio: user.bio,
      createdAt: user.createdAt,
    };
  }

  /**
   * Upsert a user from OIDC provider data (Authentik).
   *
   * EVERY CLAIM THE PROVIDER SENDS IS REFRESHED, AND `firstName`/`lastName` WERE NOT.
   * They were written once, at creation, and never again - so a member who corrected their name in
   * the school directory kept the old one here for ever, while `displayName` beside them tracked
   * the change on the next sign-in. That was invisible only because Authentik's `name` claim is
   * exactly `firstName lastName` for all 436 production accounts (measured 2026-09-22), which is
   * also why nothing could be inferred from the two agreeing. Now that the pair is what every
   * surface PREFERS (`libs/contracts/user-display-name.cases.json`), a column that never updates is
   * a name that never updates.
   *
   * AN EXISTING ACCOUNT IS UPDATED BY COLUMN, NEVER SAVED: the claims that changed go out as ONE
   * column update (`updateUserColumns`). A save of the row read here would write back every column
   * another writer changed since this read, and would insert the row again had it been deleted
   * meanwhile - and the only thing that deletes a user row is the account's erasure. So a row gone
   * since the read throws {@link UserRowGoneError}, which the callback answers with the erasure's
   * refusal; the insert below is reached only when the read found no row at all, and the callback's
   * `confirmAfterSignIn` covers an erasure that commits after it.
   */
  async findOrCreateFromOidc(
    id: string,
    displayName: string | null,
    firstName: string | null,
    lastName: string | null,
    profile: MiconnectProfile = EMPTY_PROFILE
  ): Promise<User> {
    // The MiConnect profile is REPLACED wholesale, unlike the names above: it is the one thing
    // authentik owns outright, so a claim that vanished there must clear here (WP3). `promo` and
    // `formation` are the first cursus entry until every consumer reads `cursus` (WP6).
    const { promo, formation } = legacyColumns(profile.cursus);
    const user = await this.userRepository.findOne({ where: { id } });
    if (
      user &&
      profile.mailClass === NO_SCHOOL_MAIL &&
      user.mailClass &&
      isMailClass(user.mailClass)
    ) {
      // A KNOWN CLASS IS NEVER TAKEN AWAY BY ONE SIGN-IN WITHOUT THE CLAIM (mail-client D10). `none`
      // means "can NEVER have a school address", and the CAS creating the account is permanent: a
      // claim that vanishes for a student (an edited e-mail in MiConnect, a mapping that throws) is
      // the mapping's fault, never a fact - so the class stays, and the line accuses.
      this.logger.warn(
        `[MAIL_CLASS_KEPT] ${id.slice(0, 8)} signed in granted school_mail with no school address while its class is ${user.mailClass}: the class is kept, never downgraded to ${NO_SCHOOL_MAIL}`
      );
      // The digest of the same address is kept with it: the claim vanished, the address did not.
      const { mailClass: _vanished, schoolMailDigest: _vanishedDigest, ...withoutClass } = profile;
      profile = withoutClass;
    }
    if (user) {
      // ONE diff with the nightly sync (`profileChanges`): a sign-in and the sync write the same row.
      const diff = profileChanges(user, { displayName, firstName, lastName }, profile);
      const changes: QueryDeepPartialEntity<User> = diff.columns as QueryDeepPartialEntity<User>;
      if (diff.changed.some((k) => k !== 'displayName' && k !== 'firstName' && k !== 'lastName')) {
        this.logger.debug(`OIDC profile changed for ${id.slice(0, 8)}: campus=${profile.campus}`);
        // Every audience decision reads these two columns: a sign-in that takes away the campus,
        // or the whole cursus, takes away every space - and an emptied cursus with a campus kept
        // makes the person STAFF. It is the provider's answer and it is applied (WP3), but it
        // accuses: a mapping that stopped emitting looks exactly the same.
        if (diff.lostCampus || diff.lostCursus) {
          this.logger.warn(
            `[OIDC_PROFILE_SHRANK] ${id.slice(0, 8)} lost ${[diff.lostCampus && 'its campus', diff.lostCursus && 'its whole cursus'].filter(Boolean).join(' and ')} at sign-in: the profile it signed in with opens no space`
          );
        }
      }
      if (Object.keys(changes).length > 0) {
        // The mail class alone joins the returned row only once it is WRITTEN: the callback hands
        // the school address out only for a class that is stored, and the relay admits on the
        // column (docs/wiki/mail-client-transport.md#eligibility). Every other claim joins it
        // whatever the write did, as before the mail class existed: the sign-in answer reads them.
        const { mailClass: classChange, ...otherChanges } = changes;
        try {
          await updateUserColumns(this.userRepository, id, changes, 'oidc.upsert', this.logger);
          if (classChange !== undefined) Object.assign(user, { mailClass: classChange });
        } catch (err) {
          // The row is gone since the read: the caller refuses the sign-in, nothing is re-created.
          if (err instanceof UserRowGoneError) throw err;
          // Any other database refusal costs the refresh of the claims, never the sign-in.
          this.logger.warn(`OIDC upsert of ${id.slice(0, 8)} not saved: ${String(err)}`);
        }
        Object.assign(user, otherChanges);
      }
      return user;
    }
    const newUser = this.userRepository.create({
      id,
      displayName: displayName || null,
      firstName: firstName || null,
      lastName: lastName || null,
      ...profile,
      promo,
      formation,
    });
    const created = await this.userRepository.save(newUser);
    // An account an Alumni sign-in created may be a duplicate that waits for an admin (the page
    // reading is the witness when this fails); never awaited, never throws.
    if (created.miconnectUuid) void this.alumniMerge?.flagNewAccount(created.miconnectUuid);
    return created;
  }

  /**
   * Sets or clears the admin flag on a user: ONE `UPDATE` of that column and the journal row that
   * says who did it, in ONE transaction - so a row of the journal exists exactly when the flag
   * changed, and a row that is gone answers 404 and journals nothing.
   *
   * No other write can carry a stale copy of the column back (a column `UPDATE`, never a `save`).
   * The journal is owner decision 3 of 2026-12-06 (docs/wiki/decisions/owner-decisions-of-2026-12-06-admin-people.md);
   * `actorId` is the admin the route authenticated.
   */
  async setAdmin(targetId: string, admin: boolean, actorId: string): Promise<void> {
    this.logger.log(
      `[ADMIN] user=${targetId.slice(0, 8)} admin=${admin} by=${actorId.slice(0, 8)}`
    );
    await this.dataSource.transaction(async (manager) => {
      if (admin) {
        // A SUSPENDED ACCOUNT IS NOT MADE AN ADMINISTRATOR (a suspension is refused for an admin, so the
        // two states never meet): read under the row lock a suspension also takes. A missing row falls
        // through to the update below, which answers its own 404.
        const rows: { suspendedAt: Date | null }[] = await manager.query(
          'SELECT "suspendedAt" FROM users WHERE id = $1 FOR UPDATE',
          [targetId]
        );
        if (rows[0]?.suspendedAt) {
          this.logger.warn(
            `[ADMIN] refused: user=${targetId.slice(0, 8)} is suspended - the grant waits for the lift`
          );
          throw new ForbiddenException(
            refusalBody(
              RefusalCode.ADMIN_OF_SUSPENDED,
              'A suspended account is not made an administrator: lift the suspension first.'
            )
          );
        }
      }
      await updateUserColumns(
        manager.getRepository(User),
        targetId,
        { admin },
        'admin.set',
        this.logger
      );
      await manager.insert(AdminFlagChange, {
        actorId,
        targetId,
        action: admin ? 'granted' : 'removed',
      });
    });
  }

  /**
   * One page of the journal of platform-admin grants and removals, newest first, ordered and paged
   * on `(at, id)` like the catalogue (`/admin/spaces`): a page costs the same at any depth and a row
   * written meanwhile never shifts the next one. `limit` defaults to 50, at most 200; `cursor` is the
   * previous page's `next`. The time is read as text at microsecond precision, because a JavaScript
   * date keeps milliseconds and a cursor rounded that way would skip or repeat rows.
   */
  async listAdminFlagChanges(
    opts: { limit?: number; cursor?: string } = {}
  ): Promise<AdminFlagJournalPage> {
    const take = Math.min(Math.max(Math.trunc(opts.limit ?? 50) || 50, 1), 200);
    const after = opts.cursor ? decodeJournalCursor(opts.cursor) : null;
    this.logger.debug(`[ADMIN] flag journal read take=${take} paged=${after !== null}`);
    const params: unknown[] = [take + 1];
    let where = '';
    if (after) {
      params.push(after.at, after.id);
      where = 'WHERE ("at", id) < ($2::timestamptz, $3::uuid)';
    }
    const found: AdminFlagJournalRow[] = await this.dataSource.query(
      `SELECT id, "actorId", "targetId", "action",
              to_char("at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "at"
         FROM admin_flag_changes ${where}
        ORDER BY "at" DESC, id DESC
        LIMIT $1`,
      params
    );
    const rows = found.slice(0, take);
    const last = rows[rows.length - 1];
    return {
      rows,
      next: found.length > take && last ? encodeJournalCursor({ at: last.at, id: last.id }) : null,
    };
  }

  /**
   * Refuses (403 `REVIEW_COHORT_BOUNDARY`) a profile the requester may not open across the review
   * cohort's boundary (`review-cohort.ts`): a review account opens only the cohort's, and anybody
   * but a global admin never opens a review account's. Asked BEFORE the row is read, so the answer
   * does not depend on whether the target exists.
   */
  async assertMayOpenProfile(requesterId: string, targetId: string): Promise<void> {
    if (sameSideOfReviewCohort(requesterId, targetId)) return;
    if (!isInReviewCohort(requesterId) && (await this.isUserAdmin(requesterId))) return;
    this.logger.log(
      `[REVIEW_COHORT] profile refused: requester=${requesterId.slice(0, 8)} target=${targetId.slice(0, 8)}`
    );
    throw new ReviewCohortBoundaryException();
  }

  /**
   * WHICH OF THESE MAIL SENDERS ARE CANARI MEMBERS, for the Mail tab's faces
   * (docs/wiki/mail-client.md#d13---a-senders-canari-face-lead-2026-11-30): `{ address -> user id }`
   * for each address that names exactly one member, and nothing for the others.
   *
   * - ONLY A CALLER WITH A MAIL CLASS ASKS: the school mailbox's own users, who already hold the
   *   school directory (address and name of every school member). Anyone else is refused 403.
   * - ONLY SCHOOL ADDRESSES ARE LOOKED AT (`readSchoolMail`, the same rule as the claim): any other
   *   is answered as "no member", unread, uncounted beyond the log line.
   * - MATCHED BY THE KEYED DIGEST (`school-mail-digest.ts`), never by an address: none is stored,
   *   and none is logged.
   * - THE PICKERS' VISIBILITY: an Alumni duplicate waiting for its merge is hidden as in the search
   *   and the directory (`applyMergingDuplicateVisibility`), so its target - the same person - is
   *   the one match; a digest two VISIBLE rows still hold matches NOBODY (migration 040 is not
   *   unique, by decision), said at warn once per digest per process.
   * - A BLOCK EITHER WAY, OR THE REVIEW COHORT'S BOUNDARY, ANSWERS "NO MEMBER": the same answer as a
   *   stranger, so no single reply tells a blocked person they were blocked. (A reader who compares
   *   replies over time - a face there yesterday, gone today - can still infer a change; the block
   *   itself is equally visible in a chat.)
   * - AN ACCOUNT PAST {@link MAIL_SENDER_DAILY_WARN} DISTINCT SENDERS IN A DAY IS SAID at warn, once,
   *   and a request that would take it past {@link MAIL_SENDER_DAILY_CAP} is REFUSED (429
   *   `MAIL_SENDERS_DAILY_CAP`, `mail-sender-volume.ts`): the throttle bounds the pace, the cap the walk.
   * - NO KEY ON THIS ESTATE ANSWERS `null`, "CANNOT TELL", never "no member".
   *
   * What this tells the caller that they did not know: that a school member they can already see in
   * the school directory has a Canari account - which the Canari directory, open to every member
   * (register C1), already says by name. What it tells the SERVER is said in D13: which school
   * addresses wrote to the mailbox on the caller's screen, at the moment of the request.
   */
  async mailSendersOf(
    requesterId: string,
    addresses: string[]
  ): Promise<Record<string, string> | null> {
    const caller = await this.userRepository.findOne({
      where: { id: requesterId },
      select: { id: true, mailClass: true },
    });
    if (!caller?.mailClass || !isMailClass(caller.mailClass)) {
      // The Mail tab is shown only to an account with a class, so a request without one - NULL, or
      // the stored "no school address" fact - is a client that should not have asked (or a class
      // cleared since the tab opened).
      if (!this.classlessMailSendersSaid.has(requesterId)) {
        this.classlessMailSendersSaid.add(requesterId);
        this.logger.warn(
          `[MAIL_SENDER] ${requesterId.slice(0, 8)} asked with no mail class - refused; said once per account per process`
        );
      }
      throw new ForbiddenException('only a school mailbox user may ask who a sender is');
    }
    const addressOf = new Map<string, string>();
    for (const raw of addresses) {
      const school = readSchoolMail(raw);
      if (!school) continue;
      const digest = schoolMailDigestOf(school.address);
      // No key on this estate: said once by the digest. Nothing can match, and that is "cannot
      // tell", not "no member".
      if (digest === null) return null;
      addressOf.set(digest, school.address);
    }
    if (addressOf.size === 0) {
      this.logger.debug(
        `[MAIL_SENDER] ${requesterId.slice(0, 8)}: 0 of ${addresses.length} sender(s) are school addresses`
      );
      return {};
    }
    const volume = this.mailSenderVolume.record(requesterId, addressOf.keys());
    if (volume.refused) {
      this.logger.warn(
        `[MAIL_SENDER] ${requesterId.slice(0, 8)} refused: ${addressOf.size} sender(s) would take it past ${MAIL_SENDER_DAILY_CAP} distinct school senders today`
      );
      throw new MailSendersDailyCapException();
    }
    if (volume.warnAt !== null) {
      this.logger.warn(
        `[MAIL_SENDER] ${requesterId.slice(0, 8)} asked about ${volume.warnAt} distinct school senders today (more than ${MAIL_SENDER_DAILY_WARN}) - a directory walk, or a mailbox far larger than any reader's; said once a day`
      );
    }
    const qb = this.userRepository
      .createQueryBuilder('user')
      .select(['user.id', 'user.schoolMailDigest'])
      .where('user.schoolMailDigest IN (:...digests)', { digests: [...addressOf.keys()] });
    this.applyMergingDuplicateVisibility(qb);
    const rows = await qb.getMany();
    const holders = new Map<string, string[]>();
    for (const row of rows) {
      if (!row.schoolMailDigest) continue;
      holders.set(row.schoolMailDigest, [...(holders.get(row.schoolMailDigest) ?? []), row.id]);
    }
    for (const [digest, ids] of holders) {
      if (ids.length < 2 || this.ambiguousDigestsSaid.has(digest)) continue;
      this.ambiguousDigestsSaid.add(digest);
      this.logger.warn(
        `[MAIL_SENDER] one school address digest is held by ${ids.length} accounts (${ids.map((id) => id.slice(0, 8)).join(', ')}) - matched to nobody; said once per process`
      );
    }
    const hidden = new Set(await this.blocksService.invisibleUserIdsFor(requesterId));
    const candidates = [...holders.entries()].filter(
      ([, ids]) => ids.length === 1 && !hidden.has(ids[0])
    );
    const open = new Set(
      await this.profilesOpenTo(
        requesterId,
        candidates.map(([, ids]) => ids[0])
      )
    );
    // A Map, then `Object.fromEntries`: the keys are addresses a client sent, and an own data
    // property is defined for each - never an assignment that could reach `__proto__`.
    const senders = new Map<string, string>();
    for (const [digest, [id]] of candidates) {
      const address = addressOf.get(digest);
      if (address !== undefined && open.has(id)) senders.set(address, id);
    }
    this.logger.debug(
      `[MAIL_SENDER] ${requesterId.slice(0, 8)}: ${addressOf.size} school sender(s) asked, ${senders.size} matched`
    );
    return Object.fromEntries(senders);
  }

  /**
   * The ids among `ids` whose profile `requesterId` may read across the review cohort's boundary -
   * the batch form of {@link assertMayOpenProfile}. An id left out is answered like an unknown one.
   */
  async profilesOpenTo(requesterId: string, ids: string[]): Promise<string[]> {
    if (ids.every((id) => sameSideOfReviewCohort(requesterId, id))) return ids;
    if (!isInReviewCohort(requesterId) && (await this.isUserAdmin(requesterId))) return ids;
    const open = ids.filter((id) => sameSideOfReviewCohort(requesterId, id));
    this.logger.debug(
      `[REVIEW_COHORT] batch for ${requesterId.slice(0, 8)}: ${ids.length - open.length} id(s) across the boundary left out`
    );
    return open;
  }

  /**
   * One keyset page of the admin people list (`/admin/people`, S5): ordered by name then id and
   * paged on that pair, so a page costs the same at any depth and an account created meanwhile never
   * shifts the next one (the index `IDX_users_name_key_id`, migration 046, serves the order).
   *
   * - `source` picks where the rows come from ({@link PEOPLE_SOURCES}); the cursor carries it.
   * - `q` narrows to accounts whose folded name contains every term, or whose id starts with it.
   * - `adminsOnly` keeps the platform administrators.
   * - `limit` defaults to 50, at most 200; `cursor` is the previous page's `next`.
   */
  async listPeople(
    opts: {
      source?: PeopleSource;
      q?: string;
      adminsOnly?: boolean;
      limit?: number;
      cursor?: string;
    } = {}
  ): Promise<AdminPeoplePage> {
    const source = opts.source ?? DEFAULT_PEOPLE_SOURCE;
    const take = Math.min(Math.max(Math.trunc(opts.limit ?? 50) || 50, 1), 200);
    const after = opts.cursor ? decodePeopleCursor(opts.cursor, source) : null;
    const qb = this.userRepository
      .createQueryBuilder('user')
      .select('user.id', 'id')
      .addSelect('user.displayName', 'displayName')
      .addSelect('user.admin', 'admin');
    PEOPLE_SOURCES[source](qb);
    const terms = applyPeopleSearch(qb, opts.q ?? '');
    if (opts.adminsOnly) qb.andWhere('user.admin = true');
    if (after) {
      const anchor = await this.userRepository
        .createQueryBuilder('user')
        .select(PEOPLE_NAME_KEY, 'name')
        .where('user.id = :id', { id: after.id })
        .getRawOne<{ name: string }>();
      if (!anchor) {
        this.logger.warn(`[ADMIN] people cursor refused: its row ${after.id.slice(0, 8)} is gone`);
        throw new BadRequestException('This people cursor points at an account that is gone.');
      }
      qb.andWhere(`(${PEOPLE_NAME_KEY}, user.id) > (:afterName, :afterId)`, {
        afterName: anchor.name,
        afterId: after.id,
      });
    }
    this.logger.debug(
      `[ADMIN] people read source=${source} terms=${terms} adminsOnly=${opts.adminsOnly === true} take=${take} paged=${after !== null}`
    );
    const found = await qb
      .orderBy(PEOPLE_NAME_KEY, 'ASC')
      .addOrderBy('user.id', 'ASC')
      .limit(take + 1)
      .getRawMany<AdminPersonRow>();
    const rows = found.slice(0, take);
    const last = rows[rows.length - 1];
    return {
      rows,
      next: found.length > take && last ? encodePeopleCursor({ source, id: last.id }) : null,
    };
  }

  /**
   * The account totals of the admin observatory: every account, and the accounts created per month.
   * Aggregates only - see {@link readAccountTotals}.
   */
  async accountTotals(): Promise<AccountTotals> {
    this.logger.debug('[ADMIN] account totals read');
    return readAccountTotals((sql, params) => this.userRepository.query(sql, params));
  }

  /** The counts above the people list: every account, and the platform administrators among them. */
  async peopleSummary(): Promise<AdminPeopleSummary> {
    const row = await this.userRepository
      .createQueryBuilder('user')
      .select('COUNT(*)', 'total')
      .addSelect('COUNT(*) FILTER (WHERE user.admin = true)', 'admins')
      .getRawOne<{ total: string; admins: string }>();
    return { total: Number(row?.total ?? 0), admins: Number(row?.admins ?? 0) };
  }

  /**
   * The names of at most {@link PEOPLE_NAMES_MAX} accounts, for the journals that name an actor or a
   * target by id. An id with no row (an erased account) is simply absent from the answer.
   */
  async personNames(ids: string[]): Promise<{ id: string; displayName: string | null }[]> {
    const unique = [...new Set(ids)].slice(0, PEOPLE_NAMES_MAX);
    this.logger.debug(`[ADMIN] names read asked=${ids.length} used=${unique.length}`);
    if (unique.length === 0) return [];
    return this.userRepository
      .createQueryBuilder('user')
      .select('user.id', 'id')
      .addSelect('user.displayName', 'displayName')
      .where('user.id IN (:...unique)', { unique })
      .getRawMany<{ id: string; displayName: string | null }>();
  }

  /**
   * One page of a person's profile edit history (`profile_changes`, owner decision 4, 2026-12-06),
   * newest first on `(at, id)` like the flag journal. Each row names WHAT changed (the fields), never
   * the values: the page shows the history, the profile itself shows the content. Global admin only.
   */
  async listProfileChanges(
    userId: string,
    opts: { limit?: number; cursor?: string } = {}
  ): Promise<ProfileChangePage> {
    const take = Math.min(Math.max(Math.trunc(opts.limit ?? 50) || 50, 1), 200);
    const after = opts.cursor ? decodeJournalCursor(opts.cursor) : null;
    this.logger.debug(
      `[ADMIN] profile changes read user=${userId.slice(0, 8)} take=${take} paged=${after !== null}`
    );
    const params: unknown[] = [userId, take + 1];
    let where = '';
    if (after) {
      params.push(after.at, after.id);
      where = 'AND ("at", id) < ($3::timestamptz, $4::uuid)';
    }
    const found: (Omit<ProfileChangeRow, 'fields'> & {
      before: ProfileSnapshot | null;
      after: ProfileSnapshot;
    })[] = await this.dataSource.query(
      `SELECT id, "actorId", "requestId", "before", "after",
              to_char("at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "at"
         FROM profile_changes
        WHERE "userId" = $1 ${where}
        ORDER BY "at" DESC, id DESC
        LIMIT $2`,
      params
    );
    const rows = found.slice(0, take).map(({ before, after: written, ...row }) => ({
      ...row,
      fields: changedProfileFields(before, written),
    }));
    const last = rows[rows.length - 1];
    return {
      rows,
      next: found.length > take && last ? encodeJournalCursor({ at: last.at, id: last.id }) : null,
    };
  }

  /**
   * Whether the given user has global admin privileges, read from the row NOW (one column). The
   * sign-in reads it this way after opening its session, so the token it mints never carries a flag
   * read before a concurrent change.
   */
  async isUserAdmin(userId: string): Promise<boolean> {
    if (!userId) return false;
    const row = await this.userRepository
      .createQueryBuilder('user')
      .select('user.admin', 'admin')
      .where('user.id = :id', { id: userId })
      .getRawOne<{ admin: boolean }>();
    return row?.admin === true;
  }

  /**
   * Restricts a user query builder (alias `user`) to the review cohort's rule (`review-cohort.ts`):
   * - a review account finds the cohort and nobody else - no member, no admin, so no real name;
   * - anybody else but a global admin never finds a review account;
   * - a global admin finds everybody, so the team can reach the review accounts.
   * No-op when no cohort is configured.
   */
  private async applyReviewCohortVisibility(
    qb: SelectQueryBuilder<User>,
    requesterId?: string
  ): Promise<void> {
    const cohort = reviewCohort();
    if (cohort.length === 0) return;
    if (requesterId && cohort.includes(requesterId)) {
      this.logger.debug(`[REVIEW_COHORT] ${requesterId.slice(0, 8)} finds the cohort only`);
      qb.andWhere('user.id IN (:...reviewCohort)', { reviewCohort: [...cohort] });
      return;
    }
    if (!(await this.isUserAdmin(requesterId ?? ''))) {
      qb.andWhere('user.id NOT IN (:...reviewCohort)', { reviewCohort: [...cohort] });
    }
  }

  /**
   * Hides the people this caller may not be shown from a TARGET PICKER: those they blocked, and
   * those who blocked them.
   *
   * Applied by `search` (the New chat modal, the salon invitation field, the mention autocomplete)
   * AND, since 2026-11-13, by the directory: it was open to staff only, and opening it to every
   * signed-in member would let someone find, by name, a person who blocked them.
   *
   * The exclusion is SYMMETRIC. Hiding only the blocked party would let them keep finding the
   * blocker, and hiding only the blocker would let the blocker re-open a conversation they closed.
   */
  private async applyBlockVisibility(
    qb: SelectQueryBuilder<User>,
    requesterId: string | undefined,
    caller: 'search' | 'directory'
  ): Promise<void> {
    if (!requesterId) return;
    const hidden = await this.blocksService.invisibleUserIdsFor(requesterId);
    if (hidden.length === 0) return;
    this.logger.debug(`[${caller}] hiding ${hidden.length} blocked account(s) from ${requesterId}`);
    qb.andWhere('user.id NOT IN (:...blockedIds)', { blockedIds: hidden });
  }

  /**
   * Hides from every person picker the Canari account of an Alumni duplicate waiting for its merge
   * (D56, profiles-and-access.md): from the moment the merge is REQUESTED until it is closed - by
   * MiConnect's merge or by a cancel, which brings the account back - the duplicate is the same
   * person as its target, and listing both showed two identical rows. Only the DUPLICATE side is
   * hidden, never the target. `GET /users/batch` is not a picker and still resolves the id.
   */
  private applyMergingDuplicateVisibility(qb: SelectQueryBuilder<User>): void {
    qb.andWhere(
      `NOT EXISTS (SELECT 1 FROM alumni_merges merging WHERE merging."duplicateUuid" = user.miconnectUuid AND merging."completedAt" IS NULL)`
    );
  }

  /**
   * Search users by displayName - case-insensitive, accent-insensitive, word-order-insensitive,
   * and typo-tolerant (trigram fuzzy matching). Results are ordered by closeness to the query.
   * Returns up to 10 results. The caller (requesterId) is included in results - callers that
   * must not target themselves (e.g. starting a DM) enforce that as a separate business rule.
   * Each row carries its EARLIEST cursus entry's promo and formation, what the pickers show to
   * tell two people of the same name apart (D56, `distinguishHomonyms` on the client).
   */
  async search(query: string, requesterId?: string): Promise<UserSearchRow[]> {
    // `query` is typed `string`, but Express query parsing can yield an array or
    // object at runtime (e.g. `?q=a&q=b` -> string[], `?q[x]=1` -> object). Re-check
    // the runtime type before any string operation to prevent parameter-tampering
    // type confusion (CWE-843) from flowing into the fuzzy SQL matcher.
    if (typeof query !== 'string') return [];
    if (!query || query.length < 1) return [];
    if (query.length > 200)
      throw new BadRequestException(
        refusalBody(RefusalCode.USER_SEARCH_TOO_LONG, 'Search query too long (max 200 chars)', {
          max: 200,
        })
      );

    const qb = this.userRepository
      .createQueryBuilder('user')
      .select(['user.id', 'user.displayName', 'user.promo', 'user.formation', 'user.cursus']);

    // Accent-insensitive, word-order-insensitive, typo-tolerant name matching + relevance ordering.
    const applied = applyFuzzyNameSearch(qb, query);
    if (!applied) return [];

    await this.applyReviewCohortVisibility(qb, requesterId);
    await this.applyBlockVisibility(qb, requesterId, 'search');
    this.applyMergingDuplicateVisibility(qb);

    const rows = await qb.take(10).getMany();
    return rows.map((u) => ({
      id: u.id,
      displayName: u.displayName ?? null,
      ...earliestCursus(u),
    }));
  }

  /**
   * Paginated directory search with optional promo, formation and association filters.
   * Requires at least one filter or a name query of ≥ 2 characters. Includes the caller
   * (requesterId) in results, minus accounts blocked in either direction.
   */
  async directory(
    query: DirectoryQueryDto,
    requesterId?: string
  ): Promise<{ users: DirectoryUserRow[]; total: number }> {
    const limit = Math.min(query.limit ?? 20, 50);
    const offset = query.offset ?? 0;
    const q = query.q?.trim() ?? '';
    const formation = query.formation?.trim() ?? '';

    const hasFilter =
      q.length >= 2 ||
      query.promo != null ||
      formation.length > 0 ||
      !!query.campus ||
      !!query.post ||
      !!query.associationId;
    if (!hasFilter) {
      throw new BadRequestException(
        refusalBody(
          RefusalCode.USER_SEARCH_FILTER_REQUIRED,
          'Provide at least one filter (name >= 2 chars, promo, cursus, campus, post, or association)'
        )
      );
    }

    let memberUserIds: string[] | null = null;
    if (query.associationId) {
      memberUserIds = await this.fetchAssociationMemberUserIds(query.associationId);
      if (memberUserIds.length === 0) {
        return { users: [], total: 0 };
      }
    }

    const qb = this.userRepository
      .createQueryBuilder('user')
      .select([
        'user.id',
        'user.displayName',
        'user.promo',
        'user.formation',
        'user.campus',
        'user.cursus',
        'user.posts',
        'user.bio',
      ]);

    // Accent-insensitive, word-order-insensitive, typo-tolerant name matching + relevance ordering.
    // Only when a name query is present; otherwise the directory keeps its alphabetical order below.
    const hasNameQuery = q.length >= 2;
    if (hasNameQuery) {
      applyFuzzyNameSearch(qb, q);
    }

    // Promo and formation are read from EVERY cursus entry OR the legacy columns (D32, the union a
    // price reads), and from the SAME place when both are asked: "ICM 2024" finds an ICM 2024
    // student, never someone in ICM since 2021 and in another cursus since 2024.
    const cursusFilter = cursusEntryFilter(query.promo, formation);
    if (cursusFilter) qb.andWhere(cursusFilter.sql, cursusFilter.params);

    if (query.campus) {
      qb.andWhere('user.campus = :campus', { campus: query.campus });
    }

    if (query.post) {
      qb.andWhere(':post = ANY(user.posts)', { post: query.post });
    }

    if (memberUserIds) {
      qb.andWhere('user.id IN (:...memberUserIds)', { memberUserIds });
    }

    await this.applyReviewCohortVisibility(qb, requesterId);
    await this.applyBlockVisibility(qb, requesterId, 'directory');
    this.applyMergingDuplicateVisibility(qb);

    // With a name query, applyFuzzyNameSearch already ordered by relevance; otherwise sort by name.
    // `sort=name` replaces that relevance order by the accent- and case-insensitive name, the order
    // the directory's letter sections read (orderBy resets whatever the fuzzy search ordered by).
    if (query.sort === 'name') {
      this.logger.debug(`[directory] A-Z order requested (name query: ${hasNameQuery})`);
      qb.addSelect(NAME_SORT_GROUP, 'name_group')
        .addSelect(`${NAME_SORT_KEY} COLLATE "C"`, 'name_sort')
        .orderBy('name_group', 'ASC')
        .addOrderBy('name_sort', 'ASC', 'NULLS LAST');
    } else if (!hasNameQuery) {
      qb.orderBy('user.displayName', 'ASC', 'NULLS LAST');
    }
    // The id is the tie-break of BOTH orderings: with two people of the same name an offset page
    // would otherwise be free to repeat one and skip the other between two requests.
    qb.addOrderBy('user.id', 'ASC');

    const total = await qb.getCount();
    const rows = await qb.skip(offset).take(limit).getMany();

    return {
      users: rows.map((u) => ({
        id: u.id,
        displayName: u.displayName ?? null,
        promo: u.promo ?? null,
        formation: u.formation ?? null,
        campus: u.campus ?? null,
        cursus: u.cursus ?? [],
        posts: u.posts ?? [],
        bio: u.bio ?? null,
      })),
      total,
    };
  }

  /**
   * Asks social-service to grant any cotisation a legacy estate recorded for this user, now that
   * they have signed in and their identity is known.
   *
   * Called on EVERY sign-in rather than on account creation. The claim terminates on durable state
   * in social-service (the staging row is stamped once claimed), so a second call grants nothing;
   * keyed on account creation instead, it would strand every user who signed in before their
   * association's list was loaded and would make one failed grant permanent.
   *
   * Never throws. A cotisation that cannot be granted must not cost somebody their sign-in, and the
   * next sign-in retries it - which is why the failure is logged loudly rather than handled.
   */
  async claimLegacyCotisations(user: User): Promise<void> {
    try {
      await axios.post(
        socialUrl('internal/legacy-cotisations/claim'),
        {
          userId: user.id,
          firstName: user.firstName ?? null,
          lastName: user.lastName ?? null,
          promo: user.promo ?? null,
        },
        { headers: { 'X-Internal-Secret': this.internalSecret }, timeout: 5_000 }
      );
    } catch (err) {
      this.logger.error(
        `[legacy] cotisation claim failed for ${user.id.slice(0, 8)}: ${String(err)} - ` +
          `retried on next sign-in`
      );
    }
  }

  /** Fetches member user IDs from social-service for association-scoped directory search. */
  private async fetchAssociationMemberUserIds(associationId: string): Promise<string[]> {
    try {
      const resp = await axios.get<{ userIds: string[] }>(
        socialUrl(`internal/associations/${encodeURIComponent(associationId)}/member-user-ids`),
        {
          headers: { 'X-Internal-Secret': this.internalSecret },
          timeout: 10_000,
        }
      );
      return resp.data?.userIds ?? [];
    } catch (err) {
      this.logger.warn(
        `[directory] failed to fetch association members asso=${associationId}: ${String(err)}`
      );
      return [];
    }
  }
}
