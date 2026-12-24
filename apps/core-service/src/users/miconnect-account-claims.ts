import { readSchoolMail } from './mail-class';
import type { Grid } from './grid';
import {
  parseProfileClaims,
  type MiconnectClaims,
  type MiconnectNames,
  type MiconnectProfile,
} from './miconnect-profile';
import type { MiconnectAccount } from './miconnect-account.client';

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

/**
 * Rebuilds, from a raw MiConnect account, the claims authentik would have sent at a sign-in
 * (`infrastructure/authentik/blueprints/10-mappings.yaml`): the same inputs - `attributes.profile`,
 * the Alumni connection, the CAS rule of `miconnect-claim-school-mail` - so that the profile read
 * from them by `parseProfileClaims` is the sign-in's, from ONE implementation.
 *
 * `school_mail` follows the mapping: sent only when the account holds the CAS link and was created
 * from it (the link's identifier is the username). A campus that MiConnect holds as null is sent as
 * ABSENT (the parser reads both as no campus; absent does not warn on every pass).
 *
 * @returns the claims, the names, and whether the school mail is POSITIVELY stated. Only then is the
 * class (and its digest) read: an account with no positive address says nothing about its class, so
 * the sync never writes `none` and never clears a digest (a departed member's photo stays on mail
 * they sent; MiConnect has no left-the-school signal).
 */
export function claimsOfAccount(account: MiconnectAccount): {
  claims: MiconnectClaims;
  names: MiconnectNames;
  schoolMailGranted: boolean;
} {
  const profile = (account.attributes.profile ?? {}) as Record<string, unknown>;
  const claims: MiconnectClaims = {
    miconnect_uuid: account.uuid,
    campus: profile.campus ?? undefined,
    cursus: profile.cursus ?? [],
    posts: profile.posts ?? [],
    alumni_linked: account.alumniLinked,
  };
  const address = (account.email ?? '').trim().toLowerCase();
  if (account.casIdentifier !== null && account.casIdentifier === account.username && address) {
    claims.school_mail = address;
  }
  return {
    claims,
    names: {
      displayName: str(account.name),
      firstName: str(profile.firstName),
      lastName: str(profile.lastName),
    },
    schoolMailGranted: readSchoolMail(claims.school_mail) !== null,
  };
}

/** The sync's profile of an account: the claims, parsed by the sign-in's own parser. */
export function profileOfAccount(
  account: MiconnectAccount,
  who: string,
  grid: Grid
): { profile: MiconnectProfile; names: MiconnectNames } {
  const { claims, names, schoolMailGranted } = claimsOfAccount(account);
  return { profile: parseProfileClaims(claims, grid, who, schoolMailGranted), names };
}
