import { createHmac } from 'node:crypto';
import { Logger } from '@nestjs/common';

/**
 * WHICH CANARI MEMBER SENT THIS SCHOOL MAIL - WITHOUT CANARI KEEPING ANYONE'S ADDRESS
 * (docs/wiki/mail-client.md#d13---a-senders-canari-face-lead-2026-11-30).
 *
 * The Mail tab draws a sender's Canari profile photo when the sender is a member. The only VERIFIED
 * address a member has is the school address MiConnect hands Canari at sign-in (claim `school_mail`,
 * CAS-created accounts only, `mail-class.ts`), and Canari stores no address (charter principle 1,
 * owner 2026-11-27). So the server keeps a KEYED DIGEST of it instead: HMAC-SHA-256 under
 * `SCHOOL_MAIL_DIGEST_KEY` of the normalised address, in `users."schoolMailDigest"`, written by the
 * same sign-ins that write the class. A sender address is matched by digesting it the same way.
 *
 * WHAT THE KEY BUYS, SAID PLAINLY: a copy of the database alone cannot be tested against a list of
 * school addresses (every school member holds the directory, so an unkeyed hash would be an address
 * for each of them). Whoever holds the database AND the key can test a guessed address: the digest is
 * pseudonymous personal data, declared as such in the register (C1).
 */

/** The environment variable that holds the key. */
export const SCHOOL_MAIL_DIGEST_KEY_ENV = 'SCHOOL_MAIL_DIGEST_KEY';

/** A shorter key is treated as none (`render-env.sh` refuses to write one). */
export const SCHOOL_MAIL_DIGEST_KEY_MIN_LENGTH = 32;

/** Separates this MAC from any other the same key could ever be used for. */
const MAC_DOMAIN = 'canari-school-mail-v1';

const logger = new Logger('SchoolMailDigest');

/** Set the first time this process needs the key and has none, so it is said once. */
let unconfiguredSaid = false;

/**
 * The key of this process, or null when it is unset or shorter than
 * {@link SCHOOL_MAIL_DIGEST_KEY_MIN_LENGTH}. Read per call, like `AVATAR_TOKEN_SECRET`, so a test
 * sets it.
 */
export function schoolMailDigestKey(): string | null {
  const raw = process.env[SCHOOL_MAIL_DIGEST_KEY_ENV]?.trim() ?? '';
  return raw.length >= SCHOOL_MAIL_DIGEST_KEY_MIN_LENGTH ? raw : null;
}

/**
 * The digest of a school address ALREADY NORMALISED by `readSchoolMail` (lowercase, trimmed), as 64
 * hex characters - or null when this process has no key, said ONCE at warn: the estate then matches
 * no sender and writes no digest, and the deploy's own warning names the missing secret
 * (`env-manifest.tsv`).
 */
export function schoolMailDigestOf(normalisedAddress: string): string | null {
  const key = schoolMailDigestKey();
  if (!key) {
    if (!unconfiguredSaid) {
      unconfiguredSaid = true;
      logger.warn(
        `[MAIL_SENDER] ${SCHOOL_MAIL_DIGEST_KEY_ENV} is unset or shorter than ${SCHOOL_MAIL_DIGEST_KEY_MIN_LENGTH} characters - no school address is digested, so no mail sender is shown with a Canari face`
      );
    }
    return null;
  }
  return createHmac('sha256', key).update(`${MAC_DOMAIN}|${normalisedAddress}`).digest('hex');
}
