import { createHash, randomBytes } from 'node:crypto';

/**
 * THE LIMITS OF A GUEST'S FILE ON A PUBLIC FORM, AND THE CLAIM THAT OWNS IT (owner, 2026-12-17,
 * docs/wiki/decisions/2026-12-17/a-guests-file-on-a-public-form-the-abuse-design.md).
 *
 * A guest has no account, so nothing about WHO bounds an upload: every bound is a count over
 * `form_files` rows under one advisory lock (`FormFilesService.uploadGuest`), never a clock or a
 * counter in memory. The numbers are constants in THIS file and `guest-file-limits.spec.ts` pins each
 * one, so changing a limit is a visible diff - the discipline of `GUEST_PENDING_CEILING`.
 */

/** One guest file: 5 MB (the member path keeps 8 MiB). Binary megabytes, as every cap here. */
export const GUEST_FILE_MAX_BYTES = 5 * 1024 * 1024;

/** The unsent files one address may hold on one form (the paid-answer ceiling's number, PP5). */
export const GUEST_FILE_PER_ADDRESS = 3;

/**
 * The guest files one address may have STORED on one form, sent or not, until each is purged: the
 * bound on an upload-submit-upload loop, which the unsent limit alone releases at every submit. NOT
 * the owner's number (2026-12-17 decided the five others): a reviewer's, the owner may change it.
 * A room of guests behind one address shares it, so it sits well above what one person sends.
 */
export const GUEST_FILE_PER_ADDRESS_STORED = 30;

/** The guest files one form may STORE (sent or not, not yet purged), and their size: 200 files and 400 MB. */
export const GUEST_FILE_PER_FORM = 200;
export const GUEST_FILE_FORM_BYTES = 400 * 1024 * 1024;

/** The guest files the whole platform may STORE (sent or not, not yet purged): 2 GB. The one that can take a disk down. */
export const GUEST_FILE_GLOBAL_BYTES = 2 * 1024 * 1024 * 1024;

/** The `code` of each refusal; the page words them (`answerBounds.ts`). */
export const GUEST_FILE_LIMIT = 'GUEST_FILE_LIMIT';
export const GUEST_FILE_FORM_QUOTA = 'GUEST_FILE_FORM_QUOTA';
export const GUEST_FILE_GLOBAL_QUOTA = 'GUEST_FILE_GLOBAL_QUOTA';

/** The claim secret's size: 128 random bits, hex-encoded in the one reply that shows it. */
const CLAIM_BYTES = 16;

/** A claim as the page sends it back: exactly 32 lower-case hex characters. */
export const GUEST_FILE_CLAIM_RE = /^[0-9a-f]{32}$/;

/** A fresh claim and the hash that is stored; the claim itself is never stored or logged. */
export function newFileClaim(): { claim: string; claimHash: string } {
  const claim = randomBytes(CLAIM_BYTES).toString('hex');
  return { claim, claimHash: hashFileClaim(claim) };
}

/** What `form_files."claimHash"` holds for a claim: its SHA-256, hex. */
export function hashFileClaim(claim: string): string {
  return createHash('sha256').update(claim, 'utf8').digest('hex');
}

/**
 * The media service's owner id of a guest's file: a guest has no account id, and the media service
 * deletes a `form-file` object only on the owner it was stored under, so the purge names this one.
 * It is derived from the form, which the row always has: nothing is stored for it.
 */
export function guestFileOwnerId(formId: string): string {
  return `guest-form:${formId}`;
}

/**
 * The same owner in SQL: a member's uploader, or the synthetic owner of a guest's file. `prefix` is
 * the table alias with its dot (`ff.`) where the query joins.
 */
export function formFileOwnerSql(prefix = ''): string {
  return `COALESCE(${prefix}"uploaderId", 'guest-form:' || ${prefix}"formId")`;
}
