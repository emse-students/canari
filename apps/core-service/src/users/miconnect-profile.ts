import { Logger } from '@nestjs/common';
import { NO_SCHOOL_MAIL, readSchoolMail, type StoredMailClass } from './mail-class';
import { schoolMailDigestOf } from './school-mail-digest';
import type { User } from './entities/user.entity';
import { hasCampus, hasCouple, hasFormation, type Grid } from './grid';

/** The posts a person may hold (D1: cumulative with a cursus). */
export const POSTS = ['EMSE', 'ME', 'ALUMNI'] as const;

/** A campus slug, as the grid holds it (`campuses`): data since WP-D1b, never a closed list in the code. */
export type Campus = string;
export type Post = (typeof POSTS)[number];

/**
 * One line of a person's schooling: a formation, the year they entered it and the campus it was
 * followed on. A person may hold several couples on different campuses (D6 amended, owner 2026-12-24),
 * so the campus belongs to the ENTRY; `users.campus` is the HOME campus. Always present on a stored
 * entry (migration core-053, and the parser fills it from the claim's `campus`); optional in the type
 * because an older profile may not carry it.
 */
export interface CursusEntry {
  formation: string;
  promo: number;
  campus?: string;
}

/** What Canari stores of the MiConnect profile - the four columns the OIDC callback replaces. */
export interface MiconnectProfile {
  miconnectUuid: string | null;
  campus: Campus | null;
  cursus: CursusEntry[];
  posts: Post[];
  /**
   * Whether the MiConnect account holds the Alumni link (claim `alumni_linked`, D44). `null` is
   * UNKNOWN - a provider that does not emit the claim yet - and never reads as "not linked": the
   * reminder banner shows only on an explicit `false`.
   */
  alumniLinked: boolean | null;
  /**
   * The class of the account's school address (claim `school_mail`, scope `school_mail`, owner
   * 2026-11-27): `student`, `staff`, or {@link NO_SCHOOL_MAIL} - the sign-in was granted the scope
   * and carried no school address, so the account can never have one (D10, 2026-12-05). The ADDRESS
   * is never part of the profile: it is not stored (charter principle 1).
   *
   * ABSENT (the key, not `null`) when the sign-in was NOT GRANTED the scope: an older client that
   * does not ask for it, or a provider without the mapping. Such a sign-in says nothing about the
   * class, so the stored one is left as it is - otherwise every sign-in from an old client would
   * clear it and the class would flip with the device the person last signed in from.
   */
  mailClass?: StoredMailClass;
  /**
   * The KEYED DIGEST of that school address (`school-mail-digest.ts`), or `null` - none. ABSENT for
   * the same ungranted sign-ins as {@link mailClass}, and also when this process has no
   * `SCHOOL_MAIL_DIGEST_KEY`: a sign-in that cannot compute it says nothing about it, so a key lost
   * for a while never clears the digests already written.
   */
  schoolMailDigest?: string | null;
}

/** The claims authentik emits on scope `profile` for Canari (WP1), all optional by contract. */
export interface MiconnectClaims {
  miconnect_uuid?: unknown;
  campus?: unknown;
  cursus?: unknown;
  posts?: unknown;
  alumni_linked?: unknown;
  /**
   * Whether THIS sign-in came through the Alumni SAML source (claim `signin_via_alumni`, scope
   * `profile`, Canari's providers only). Per sign-in, never stored: see {@link readSignInViaAlumni}.
   */
  signin_via_alumni?: unknown;
  /** Scope `school_mail`, Canari's providers only: a CAS account's school address. */
  school_mail?: unknown;
}

const logger = new Logger('MiconnectProfile');

/**
 * Reads the claim naming whether THIS sign-in came through the Alumni source (authentik stamps the
 * session at the source's own flow, `10-mappings.yaml` `miconnect-claim-signin-source`). `true` or
 * `false` is the answer; `null` is UNKNOWN - the claim is absent (a blueprint not applied yet) or
 * the mapping could not read the session (it sends `null`) - and is ACCUSED, never read as `false`:
 * the client then ends a passing session through the school CAS only, and the Alumni session stays.
 *
 * Not part of {@link MiconnectProfile}: it describes one sign-in, and nothing of it is stored.
 */
export function readSignInViaAlumni(claims: MiconnectClaims, who = 'an account'): boolean | null {
  const value = claims.signin_via_alumni;
  if (typeof value === 'boolean') {
    logger.debug(`[AUTH] ${who}: sign-in via the Alumni source = ${value}`);
    return value;
  }
  logger.warn(
    `[SIGNIN_SOURCE_UNKNOWN] ${who}: claim signin_via_alumni is ${value === undefined ? 'absent' : value === null ? 'null (the session could not be read)' : `not a boolean (${typeof value})`} - a passing leave ends on the school CAS only`
  );
  return null;
}

/**
 * Reads the profile claims into the stored shape. A claim that is absent or malformed yields the
 * EMPTY value, never the previous one: the caller replaces the columns wholesale, so a claim that
 * disappeared at the provider clears here too (WP3). A malformed ENTRY is dropped with a warning,
 * not guessed at - a value the provider should never send is the provider's defect to see. A
 * well-formed cursus entry whose FORMATION no space names is kept and said (see below).
 *
 * @param grid - The campus and formation grid the claims are checked against (WP-D1b).
 * @param who - A short label of the account for the warnings (never the full id).
 */
export function parseProfileClaims(
  claims: MiconnectClaims,
  grid: Grid,
  who = 'an account',
  schoolMailGranted = false
): MiconnectProfile {
  const campus = hasCampus(grid, claims.campus) ? claims.campus : null;
  if (claims.campus !== undefined && campus === null) {
    logger.warn(`profile claim: unknown campus ${JSON.stringify(claims.campus)} dropped`);
  }

  const cursus: CursusEntry[] = [];
  if (Array.isArray(claims.cursus)) {
    for (const entry of claims.cursus as unknown[]) {
      const e = entry as Partial<CursusEntry> | null;
      if (e && typeof e.formation === 'string' && e.formation && Number.isInteger(e.promo)) {
        // A FORMATION NO SPACE NAMES ('icm', a value the provider gained before Canari did) IS
        // KEPT, AND SAID (owner, 2026-11-14: "L'ignorer et alerter"). Kept, because the entry is
        // what tells a student from staff: dropping it would leave a campus and an empty cursus,
        // which is the definition of staff - and hand the person the staff public and the whole
        // campus agenda. Ignored, because it matches no space (`isReaderSpaceSql` is an exact
        // containment). Said, because until now such a person had no space and nothing told why.
        // THE ENTRY'S OWN CAMPUS (D6 amended): the claim's entry names it, else the account's campus
        // (an older MiConnect profile). Kept even when it is outside the grid: the account works,
        // opens no space for it, and the platform settings screen counts it ([OUTSIDE_GRID]).
        const entryCampus =
          typeof e.campus === 'string' && e.campus ? e.campus : (campus ?? undefined);
        if (!hasFormation(grid, e.formation)) {
          logger.warn(
            `[UNKNOWN_FORMATION] ${who}: cursus formation ${JSON.stringify(e.formation)} matches no space - kept, opens nothing`
          );
        } else if (!hasCouple(grid, e.formation, entryCampus)) {
          logger.warn(
            `[OUTSIDE_GRID] ${who}: cursus couple ${e.formation}:${entryCampus ?? 'no campus'} is not attached in the grid - kept, opens nothing`
          );
        }
        cursus.push(
          entryCampus === undefined
            ? { formation: e.formation, promo: e.promo as number }
            : { formation: e.formation, promo: e.promo as number, campus: entryCampus }
        );
      } else {
        logger.warn(`profile claim: malformed cursus entry ${JSON.stringify(entry)} dropped`);
      }
    }
  } else if (claims.cursus !== undefined) {
    logger.warn(`profile claim: cursus is not a list (${typeof claims.cursus}), cleared`);
  }

  const posts: Post[] = [];
  if (Array.isArray(claims.posts)) {
    for (const p of claims.posts as unknown[]) {
      const known = POSTS.find((k) => k === p);
      if (known) {
        if (!posts.includes(known)) posts.push(known);
      } else {
        logger.warn(`profile claim: unknown post ${JSON.stringify(p)} dropped`);
      }
    }
  } else if (claims.posts !== undefined) {
    logger.warn(`profile claim: posts is not a list (${typeof claims.posts}), cleared`);
  }

  const miconnectUuid =
    typeof claims.miconnect_uuid === 'string' && claims.miconnect_uuid
      ? claims.miconnect_uuid
      : null;
  const alumniLinked = typeof claims.alumni_linked === 'boolean' ? claims.alumni_linked : null;
  if (claims.alumni_linked !== undefined && alumniLinked === null) {
    logger.warn(
      `profile claim: alumni_linked is not a boolean (${typeof claims.alumni_linked}), read as unknown`
    );
  }
  const profile: MiconnectProfile = { miconnectUuid, campus, cursus, posts, alumniLinked };
  // Not granted: this sign-in says nothing about the class (see `MiconnectProfile.mailClass`).
  if (!schoolMailGranted) return profile;
  const schoolMail = readSchoolMail(claims.school_mail);
  if (claims.school_mail !== undefined && schoolMail === null) {
    // MiConnect sends the claim only for a listed domain, so this is a mapping and a contract that
    // disagree. The value is never logged: it is an address.
    logger.warn(
      `profile claim: school_mail is not an address on a listed domain (${typeof claims.school_mail}), read as not offered`
    );
  }
  const mailClass: StoredMailClass = schoolMail?.mailClass ?? NO_SCHOOL_MAIL;
  const withClass = { ...profile, mailClass };
  if (!schoolMail) return { ...withClass, schoolMailDigest: null };
  const schoolMailDigest = schoolMailDigestOf(schoolMail.address);
  return schoolMailDigest === null ? withClass : { ...withClass, schoolMailDigest };
}

/**
 * Whether two cursus lists say the same thing, field by field. NOT `JSON.stringify`: the column is
 * `jsonb`, which hands its keys back in its own order (shorter first), so a stored entry and the
 * same entry freshly parsed from the claims stringify differently and every sign-in read as a
 * profile change - a log line and an `UPDATE` that changed nothing.
 *
 * A stored entry with NO `campus` key is a LEGACY one (stored before core-053, read as the account's
 * campus: `legacy-compatibility.md`): it is compared by that effective campus (`storedCampus`), so
 * the missing key alone is never a change - only the first sign-in whose campus really differs is.
 */
export function sameCursus(
  a: CursusEntry[],
  b: CursusEntry[],
  storedCampus: string | null = null
): boolean {
  return (
    a.length === b.length &&
    a.every((e, i) => {
      // Neither side names a campus (a legacy row against a claim read before 053): nothing to compare.
      const bothLegacy = !('campus' in e) && !('campus' in b[i]);
      const effective = 'campus' in e ? (e.campus ?? null) : storedCampus;
      return (
        e.formation === b[i].formation &&
        e.promo === b[i].promo &&
        (bothLegacy || effective === (b[i].campus ?? null))
      );
    })
  );
}

/**
 * The `promo` / `formation` columns derived from a cursus (WP3): its FIRST entry, null for none.
 * ONE definition, shared by the sign-in upsert and the admin edit, until WP6 moves every consumer
 * onto `cursus` and the columns go.
 */
export function legacyColumns(cursus: CursusEntry[]): {
  promo: number | null;
  formation: string | null;
} {
  return { promo: cursus[0]?.promo ?? null, formation: cursus[0]?.formation ?? null };
}

/** One cursus as a price, a question or an audience reads it: promo and formation of ONE entry. */
export interface CursusView {
  promo: number | null;
  formation: string | null;
}

/**
 * The stable tag of the line saying a person's legacy `promo`/`formation` columns name a pair that
 * no cursus entry carries (the WP3 backfill not applied to them, no sign-in since). Its RATE is what
 * says when the columns can go (`legacy-compatibility.md`).
 */
export const PROFILE_CURSUS_BEHIND = '[PROFILE_CURSUS_BEHIND]';

/**
 * EVERY cursus a person is priced, shown questions and admitted through (D32), built in ONE place
 * for social-service (`internal/users/:id/public-profile`):
 *
 * - every WELL-FORMED entry of `users.cursus` (formation a non-empty string, promo an integer), in
 *   order. A `cursus` that is not a list counts as none (ERROR: the column is `jsonb NOT NULL` of a
 *   list, so this is a write that broke it); a malformed entry is dropped (WARN);
 * - PLUS the legacy pair (`users.promo`, `users.formation`) when either is set and that exact pair is
 *   not among the entries. D32 ONLY EVER ADDS: the legacy pair is exactly what every price read
 *   before it, so nobody is priced higher or closed out more than before - a person the WP3
 *   backfill has not reached keeps their price. Logged WARN under `PROFILE_CURSUS_BEHIND`. This
 *   shim goes with the columns (WP6; `legacy-compatibility.md`).
 *
 * Empty for a person with neither (staff, a post only): social-service reads that as one view with
 * nothing in it.
 */
export function cursusViewsOf(user: {
  id: string;
  cursus?: unknown;
  promo?: number | null;
  formation?: string | null;
}): CursusView[] {
  const views: CursusView[] = [];
  if (Array.isArray(user.cursus)) {
    for (const entry of user.cursus as unknown[]) {
      const e = entry as Partial<CursusEntry> | null;
      if (
        e &&
        typeof e === 'object' &&
        typeof e.formation === 'string' &&
        e.formation &&
        Number.isInteger(e.promo)
      ) {
        views.push({ promo: e.promo as number, formation: e.formation });
      } else {
        logger.warn(
          `cursus views: malformed cursus entry dropped user=${user.id.slice(0, 8)} ` +
            JSON.stringify(entry)
        );
      }
    }
  } else {
    logger.error(
      `cursus views: cursus is not a list (${user.cursus === null ? 'null' : typeof user.cursus}) ` +
        `user=${user.id.slice(0, 8)} - read as none`
    );
  }
  const promo = user.promo ?? null;
  const formation = user.formation ?? null;
  const legacyAmong = views.some((v) => v.promo === promo && v.formation === formation);
  if ((promo !== null || formation !== null) && !legacyAmong) {
    logger.warn(
      `${PROFILE_CURSUS_BEHIND} user=${user.id.slice(0, 8)} legacy promo=${promo ?? 'null'} ` +
        `formation=${formation ?? 'null'} is in no cursus entry (${views.length} entr` +
        `${views.length === 1 ? 'y' : 'ies'}) - added as a view`
    );
    views.push({ promo, formation });
  }
  return views;
}

/** The oldest and newest entry year an edit accepts - a typo guard, not a school rule. */
const PROMO_MIN = 1900;
const PROMO_MAX = 2100;
/** The longest first or last name an edit accepts; MiConnect's write flow allows two and a space. */
export const NAME_MAX = 100;

/** The most cursus entries an edit accepts, so the biggest valid edit fits MiConnect's write cap. */
export const CURSUS_MAX = 20;

/**
 * Whether `value` holds a control character, as MiConnect's write policy defines one (80-profile-editor.yaml,
 * `is_control`): C0, DEL, C1 and the two Unicode line separators. A name holding one is refused
 * HERE, as a field problem, rather than by MiConnect as a malformed write.
 */
export function hasControlCharacter(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

/**
 * The version-1 profile as authentik stores it in `attributes.profile` and as an edit records it
 * before and after: the five facts an admin may set, with the explicit names (D10).
 */
export interface ProfileSnapshot {
  version: 1;
  campus: Campus;
  cursus: CursusEntry[];
  posts: Post[];
  firstName: string;
  lastName: string;
}

/** One reason an edit was refused, naming the field so the form can show it where it belongs. */
export interface ProfileEditProblem {
  field: 'campus' | 'cursus' | 'posts' | 'firstName' | 'lastName' | 'profile';
  reason: string;
}

/**
 * Validates an admin's edit into the stored shape, or reports EVERY problem at once.
 *
 * It refuses rather than repairs: an unknown formation or post is a typo to show the admin, not a
 * value to drop (the sign-in parser drops, because the provider is the one at fault there). D11
 * is enforced here too - a profile needs a cursus or a post - because this write is the only one
 * authentik's enrolment flow does not guard.
 */
export function validateProfileEdit(
  input: unknown,
  grid: Grid
): { ok: true; profile: ProfileSnapshot } | { ok: false; problems: ProfileEditProblem[] } {
  const problems: ProfileEditProblem[] = [];
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, problems: [{ field: 'profile', reason: 'not an object' }] };
  }
  const body = input as Record<string, unknown>;

  const campus = hasCampus(grid, body.campus) ? body.campus : undefined;
  if (!campus) problems.push({ field: 'campus', reason: 'unknown campus' });

  const cursus: CursusEntry[] = [];
  if (!Array.isArray(body.cursus)) {
    problems.push({ field: 'cursus', reason: 'not a list' });
  } else if (body.cursus.length > CURSUS_MAX) {
    problems.push({ field: 'cursus', reason: `at most ${CURSUS_MAX} entries` });
  } else {
    for (const entry of body.cursus as unknown[]) {
      const e = entry as Partial<CursusEntry> | null;
      const formation = hasFormation(grid, e?.formation) ? e?.formation : undefined;
      const promo = e?.promo;
      // The entry's campus: its own (several couples, D6 amended), else the home campus of the edit.
      const entryCampus = typeof e?.campus === 'string' && e.campus ? e.campus : campus;
      if (formation && entryCampus && !hasCouple(grid, formation, entryCampus)) {
        // THE CHOICE IS IMPOSSIBLE (owner, 2026-12-24): a couple that is not attached is refused here
        // as MiConnect's enrolment refuses it, never stored and left to be counted outside the grid.
        problems.push({ field: 'cursus', reason: 'formation not attached to that campus' });
      } else if (
        !formation ||
        !Number.isInteger(promo) ||
        (promo as number) < PROMO_MIN ||
        (promo as number) > PROMO_MAX
      ) {
        problems.push({ field: 'cursus', reason: 'unknown formation or impossible entry year' });
      } else if (entryCampus) {
        cursus.push({ formation, promo: promo as number, campus: entryCampus });
      }
      // No campus at all: the campus problem above already says so, one problem per fault.
    }
  }

  const posts: Post[] = [];
  if (!Array.isArray(body.posts)) {
    problems.push({ field: 'posts', reason: 'not a list' });
  } else {
    for (const p of body.posts as unknown[]) {
      const known = POSTS.find((k) => k === p);
      if (!known) problems.push({ field: 'posts', reason: 'unknown post' });
      else if (!posts.includes(known)) posts.push(known);
    }
  }

  // Only when nothing above already explains the emptiness: a list of typos is not "none".
  if (!problems.length && !cursus.length && !posts.length) {
    problems.push({ field: 'profile', reason: 'a profile needs a cursus or a post' });
  }

  const names: Record<'firstName' | 'lastName', string> = { firstName: '', lastName: '' };
  for (const key of ['firstName', 'lastName'] as const) {
    const value = typeof body[key] === 'string' ? (body[key] as string).trim() : '';
    if (!value || value.length > NAME_MAX) {
      problems.push({ field: key, reason: `required, at most ${NAME_MAX} characters` });
    } else if (hasControlCharacter(value)) {
      problems.push({ field: key, reason: 'holds a control character or a line break' });
    }
    names[key] = value;
  }

  if (problems.length || !campus) return { ok: false, problems };
  return {
    ok: true,
    profile: { version: 1, campus, cursus, posts, ...names },
  };
}

/** The names a MiConnect read carries beside the profile (display name, then the explicit two). */
export interface MiconnectNames {
  displayName: string | null;
  firstName: string | null;
  lastName: string | null;
}

/** The columns of a user row the MiConnect profile writes. */
export type ProfileColumns = Pick<
  User,
  | 'displayName'
  | 'firstName'
  | 'lastName'
  | 'miconnectUuid'
  | 'campus'
  | 'cursus'
  | 'posts'
  | 'alumniLinked'
  | 'mailClass'
  | 'schoolMailDigest'
  | 'promo'
  | 'formation'
>;

/** What applying a MiConnect read to a stored row would do - see {@link profileChanges}. */
export interface ProfileChanges {
  /** The columns to write (empty: the row already says what MiConnect says). */
  columns: Partial<ProfileColumns>;
  /** The columns of {@link columns} whose VALUE differs from the stored one - what a sync counts. */
  changed: string[];
  /** The read takes the whole campus away from the row. */
  lostCampus: boolean;
  /** The read takes the whole cursus away from the row. */
  lostCursus: boolean;
}

function sameValue(key: string, a: unknown, b: unknown, storedCampus: string | null): boolean {
  if (key === 'cursus') {
    return sameCursus((a as CursusEntry[] | null) ?? [], (b as CursusEntry[]) ?? [], storedCampus);
  }
  if (key === 'posts') return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
  return (a ?? null) === (b ?? null);
}

/**
 * THE ONE DIFF OF A MICONNECT READ AGAINST A STORED ROW, shared by the sign-in upsert
 * (`UsersService.findOrCreateFromOidc`) and the sync (`miconnect-profile-sync.service.ts`),
 * so both produce the same row from the same claims (owner, 2026-12-08).
 *
 * The profile is REPLACED wholesale (a claim that vanished at the provider clears here), except what
 * a read does not carry: a missing name never blanks a stored one, and a profile without `mailClass`
 * or `schoolMailDigest` (an ungranted sign-in, a sync with no positive school address, a process
 * with no digest key) leaves both columns alone. `promo` / `formation` are the first cursus entry.
 *
 * `positiveOnly` (the sync): a value MiConnect does not hold never erases a stored one - the rule the
 * names already follow, extended to campus, cursus (with promo and formation) and posts. An account
 * whose MiConnect record carries no profile attributes (Alumni-only, legacy rows) keeps what Canari
 * has; only a POSITIVE value that differs is written, column by column. `lostCampus` / `lostCursus`
 * still say what a wholesale replace WOULD have taken away, so the caller can count and accuse it.
 */
export function profileChanges(
  row: Partial<ProfileColumns>,
  names: MiconnectNames,
  profile: MiconnectProfile,
  opts: { positiveOnly?: boolean } = {}
): ProfileChanges {
  const { promo, formation } = legacyColumns(profile.cursus);
  const columns: Partial<ProfileColumns> = {};
  if (opts.positiveOnly) {
    const wanted: Partial<ProfileColumns> = {};
    if (names.displayName) wanted.displayName = names.displayName;
    if (names.firstName) wanted.firstName = names.firstName;
    if (names.lastName) wanted.lastName = names.lastName;
    if (profile.miconnectUuid) wanted.miconnectUuid = profile.miconnectUuid;
    if (profile.campus) wanted.campus = profile.campus;
    if (profile.cursus.length > 0) {
      wanted.cursus = profile.cursus;
      wanted.promo = promo;
      wanted.formation = formation;
    }
    if (profile.posts.length > 0) wanted.posts = profile.posts;
    if (profile.alumniLinked !== null && profile.alumniLinked !== undefined) {
      wanted.alumniLinked = profile.alumniLinked;
    }
    if (profile.mailClass !== undefined) wanted.mailClass = profile.mailClass;
    if (profile.schoolMailDigest !== undefined) wanted.schoolMailDigest = profile.schoolMailDigest;
    for (const key of Object.keys(wanted) as (keyof ProfileColumns)[]) {
      if (!sameValue(key, row[key], wanted[key], row.campus ?? null)) {
        Object.assign(columns, { [key]: wanted[key] });
      }
    }
    return {
      columns,
      changed: Object.keys(columns),
      lostCampus: !!row.campus && !profile.campus,
      lostCursus: (row.cursus ?? []).length > 0 && profile.cursus.length === 0,
    };
  }
  if (names.displayName && row.displayName !== names.displayName) {
    columns.displayName = names.displayName;
  }
  // A claim the provider did not send may not ERASE what is stored (optional custom claims).
  if (names.firstName && row.firstName !== names.firstName) columns.firstName = names.firstName;
  if (names.lastName && row.lastName !== names.lastName) columns.lastName = names.lastName;
  const { mailClass, schoolMailDigest, ...claimed } = profile;
  const wanted: Partial<ProfileColumns> = { ...claimed, promo, formation };
  if (mailClass !== undefined) wanted.mailClass = mailClass;
  if (schoolMailDigest !== undefined) wanted.schoolMailDigest = schoolMailDigest;
  const profileDiffers = (Object.keys(wanted) as (keyof ProfileColumns)[]).some(
    (k) => !sameValue(k, row[k], wanted[k], row.campus ?? null)
  );
  let lostCampus = false;
  let lostCursus = false;
  if (profileDiffers) {
    lostCampus = !!row.campus && !profile.campus;
    lostCursus = (row.cursus ?? []).length > 0 && profile.cursus.length === 0;
    Object.assign(columns, wanted);
  }
  const changed = (Object.keys(columns) as (keyof ProfileColumns)[]).filter(
    (k) => !sameValue(k, row[k], columns[k], row.campus ?? null)
  );
  return { columns, changed: changed as string[], lostCampus, lostCursus };
}

/** The profile of an account MiConnect told us nothing about: every column empty. */
export const EMPTY_PROFILE: MiconnectProfile = {
  miconnectUuid: null,
  campus: null,
  cursus: [],
  posts: [],
  alumniLinked: null,
};
