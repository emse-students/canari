import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { POSTS, type Campus, type CursusEntry, type Post } from '../miconnect-profile';

/** Strips control/format chars and applies NFKC normalization to prevent homoglyph attacks. */
const NormalizeText = () =>
  Transform(({ value }: { value: unknown }): unknown =>
    typeof value === 'string'
      ? value
          .normalize('NFKC')
          .replace(/[\p{Cc}\p{Cf}]/gu, '')
          .trim()
      : value
  );

/**
 * Like {@link NormalizeText} but preserves newlines and tabs, for multi-line fields (e.g. bio).
 * A newline (U+000A) is a control char (`\p{Cc}`), so the plain NormalizeText strips it - which
 * silently deleted every line break on save. Here we keep `\n` and `\t` while still removing the
 * dangerous control/format chars (zero-width, bidi overrides, other C0/C1); a stray `\r` is dropped,
 * turning CRLF into LF.
 */
const NormalizeMultilineText = () =>
  Transform(({ value }: { value: unknown }): unknown =>
    typeof value === 'string'
      ? value
          .normalize('NFKC')
          .replace(/[\p{Cc}\p{Cf}]/gu, (ch) => (ch === '\n' || ch === '\t' ? ch : ''))
          .trim()
      : value
  );

/** Payload for provisioning a new user record after OIDC sign-in. */
export class CreateUserDto {
  /** OIDC subject - used as the primary key. */
  @IsString()
  @IsNotEmpty()
  id!: string;

  /** Human-readable display name. */
  @NormalizeText()
  @IsString()
  @IsOptional()
  displayName?: string;

  /** EMSE graduation year (≥ 1816). */
  @IsInt()
  @Min(1816)
  @IsOptional()
  promo?: number;

  /** Given name. */
  @NormalizeText()
  @IsString()
  @IsOptional()
  firstName?: string;

  /** Family name. */
  @NormalizeText()
  @IsString()
  @IsOptional()
  lastName?: string;

  /** EMSE formation / track. */
  @NormalizeText()
  @IsString()
  @IsOptional()
  formation?: string;
}

/**
 * Payload for updating mutable user profile fields.
 *
 * **`promo` and `formation` must never appear here.** They are written only by
 * `findOrCreateFromOidc`, from Authentik, at every sign-in - which is the reason a form's price grid
 * is allowed to rest on them (see the forms wiki page). Accepting either field from the user would
 * turn that grid into a self-service discount: the payer would move themselves into a cheaper cell.
 */
export class UpdateUserDto {
  /** Short user biography (max 500 chars). Multi-line: line breaks are preserved. */
  @NormalizeMultilineText()
  @IsString()
  @MaxLength(500)
  @IsOptional()
  bio?: string;
}

/**
 * Payload of `PATCH /users/:id/admin`. A real boolean, or a 400: a string `'false'` would be truthy
 * to every check made on it.
 */
export class SetAdminDto {
  @IsBoolean()
  admin!: boolean;
}

/** Payload for updating the caller's private personal notepad. */
export class UpdateNotesDto {
  /**
   * AES-256-GCM ciphertext (base64) of the personal notepad. The server stores
   * it opaquely and never decrypts it. The bound is generous because base64 plus
   * the GCM envelope inflates the 50000-character plaintext limit by about a third.
   */
  @IsString()
  @MaxLength(100000)
  @IsOptional()
  ciphertext?: string;
}

/**
 * Payload of `POST /users/me/notes/moved`: the SHA-256 (64 hex characters) of the notepad the caller
 * read and posted into "Mes notes" - only that notepad is deleted (`UsersService.moveNotes`).
 */
export class MoveNotesDto {
  @IsString()
  @Matches(/^[0-9a-f]{64}$/)
  digest!: string;
}

/** Public-facing projection of a user - omits sensitive or internal fields. */
export class PublicUserDto {
  /** OIDC subject / primary key. */
  id?: string;
  /** Human-readable display name. */
  displayName?: string | null;
  /** Given name. */
  firstName?: string | null;
  /** Family name. */
  lastName?: string | null;
  /** EMSE graduation year. */
  promo?: number | null;
  /** EMSE formation / track. */
  formation?: string | null;
  /** MiConnect campus. */
  campus?: Campus | null;
  /** MiConnect cursus: every formation the person follows or followed, with its entry year. */
  cursus?: CursusEntry[];
  /** MiConnect posts (EMSE, ME, ALUMNI). */
  posts?: Post[];
  /** Short biography. */
  bio?: string | null;
  /** Account creation timestamp. */
  createdAt?: Date;
  /** Whether the user has global admin privileges (only included in admin-facing responses). */
  admin?: boolean;
  /**
   * Whether the account holds its Alumni link (D44); `null` unknown. Served on the reader's OWN
   * profile only (`GET /users/me`).
   */
  alumniLinked?: boolean | null;
  /**
   * `true` when the account is the DUPLICATE of an open Alumni merge (D56), served by the batch read
   * only so a roster-fed picker can leave it out as the search does; absent otherwise. EXPOSING IT IS
   * DELIBERATE: the search already hides that account, so the flag only makes explicit what absence
   * reveals; its only consumer is the mention list (`rosterIdentity.ts`).
   */
  merging?: true;
}

/**
 * Query params of the admin-flag journal. Every field is checked as the type it is used as: a
 * repeated parameter (`?cursor=a&cursor=b`) reaches Express as an ARRAY, and an unchecked one would
 * be parsed as a string (CodeQL js/type-confusion-through-parameter-tampering). It is a 400 here.
 */
export class AdminFlagJournalQueryDto {
  /** The previous page's `next`, opaque; its content is verified by `decodeJournalCursor`. */
  @IsString()
  @IsOptional()
  @MaxLength(300)
  cursor?: string;

  /** Rows per page: 1 to 200, 50 by default. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  @IsOptional()
  limit?: number;
}

/** Query params for the public user directory search. */
export class DirectoryQueryDto {
  /** Name search (same semantics as `/users/search`). */
  @IsString()
  @IsOptional()
  @MaxLength(200)
  q?: string;

  /** Filter by EMSE promotion year. */
  @Type(() => Number)
  @IsInt()
  @Min(1816)
  @IsOptional()
  promo?: number;

  /** Filter by formation / cursus (substring, case-insensitive). */
  @IsString()
  @IsOptional()
  @MaxLength(120)
  formation?: string;

  /** Filter by MiConnect campus. */
  @IsString()
  @MaxLength(32)
  @IsOptional()
  campus?: Campus;

  /** Filter by MiConnect post. */
  @IsIn(POSTS)
  @IsOptional()
  post?: Post;

  /** Limit results to members of this association (social-service lookup). */
  @IsUUID()
  @IsOptional()
  associationId?: string;

  /**
   * `name` asks for an A-Z order even with a name query (default: closest match first). The
   * directory page groups its pages by initial letter and needs every page in the same order.
   */
  @IsIn(['name'])
  @IsOptional()
  sort?: 'name';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  @IsOptional()
  limit?: number;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @IsOptional()
  offset?: number;
}

/** Row returned by the user directory search. */
export interface DirectoryUserRow {
  id: string;
  displayName: string | null;
  promo: number | null;
  formation: string | null;
  campus: Campus | null;
  cursus: CursusEntry[];
  posts: Post[];
  bio: string | null;
}

/** DTO for blocking a person. */
export class BlockUserDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  userId!: string;
}

/**
 * Query params of the admin people list (`GET /users/admin/people`). Every field is checked as the
 * type it is used as (a repeated parameter reaches Express as an array: CodeQL
 * js/type-confusion-through-parameter-tampering), so a malformed one is a 400, never a query.
 */
export class AdminPeopleQueryDto {
  /** Where the rows come from (`PEOPLE_SOURCES`); today only `members`. */
  @IsIn(['members'])
  @IsOptional()
  source?: 'members';

  /** Search terms: each a substring of the name or a prefix of the id. */
  @IsString()
  @IsOptional()
  @MaxLength(200)
  q?: string;

  /** Keep the platform administrators only (`admins=true`). */
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  @IsOptional()
  admins?: boolean;

  /** The previous page's `next`, opaque; verified by `decodePeopleCursor`. */
  @IsString()
  @IsOptional()
  @MaxLength(700)
  cursor?: string;

  /** Rows per page: 1 to 200, 50 by default. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  @IsOptional()
  limit?: number;
}

/** Body of `POST /users/admin/people/names`: the ids a journal needs a name for. */
export class AdminPeopleNamesDto {
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(255, { each: true })
  ids!: string[];
}
