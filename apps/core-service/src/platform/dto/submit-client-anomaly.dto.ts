import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** The anomalies a client may report. One value today; an allowlist so a body cannot invent one. */
export const CLIENT_ANOMALY_KINDS = ['wipe-case-collision'] as const;

/**
 * The build labels a client may name (libs/contracts/client-platforms.json, asserted equal by both
 * specs): a closed set, so a body cannot put free text into the log line.
 */
export const CLIENT_PLATFORMS = ['android-app', 'ios-app', 'desktop-app', 'web'] as const;

/** Why the wipe that met the collision was owed. */
export const WIPE_COLLISION_REASONS = ['deleted', 'revoked'] as const;

/**
 * Body for `POST /api/users/me/client-anomaly`: a `wipe-case-collision` report (docs/wiki/frontend/modules/auth.md,
 * "A case-colliding wipe is reported once"). Every field is a typed fact (a count, a boolean, a word
 * of a closed set): NO account id, no free text - what it says is how the colliding ids relate, which
 * is what tells the causes apart.
 */
export class SubmitClientAnomalyDto {
  @IsIn(CLIENT_ANOMALY_KINDS)
  kind!: (typeof CLIENT_ANOMALY_KINDS)[number];

  /** An app version: no whitespace or control character can reach the log line. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @Matches(/^[0-9A-Za-z.+-]+$/)
  version!: string;

  @IsIn(CLIENT_PLATFORMS)
  platform!: (typeof CLIENT_PLATFORMS)[number];

  @IsIn(WIPE_COLLISION_REASONS)
  reason!: (typeof WIPE_COLLISION_REASONS)[number];

  /** How many other stored ids fold to the same lower-case form. */
  @IsInt()
  @Min(1)
  @Max(100)
  twins!: number;

  /** How many of those ids are ALSO owed a wipe (two deleted accounts) rather than live data. */
  @IsInt()
  @Min(0)
  @Max(100)
  twinsAlsoOwed!: number;

  /** Whether the refused id is already all lower case (then the twins are the mixed-case ones). */
  @IsBoolean()
  ownIdLowerCase!: boolean;

  /** Whether the app runs natively (the database FILE is shared) or on the web (only keys are). */
  @IsBoolean()
  native!: boolean;
}
