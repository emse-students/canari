import { BadRequestException, Logger, PayloadTooLargeException } from '@nestjs/common';

const logger = new Logger('GalleryNoticeBody');

/**
 * THE CONTRACT, AS A NUMBER: MiGallery sends AT MOST 200 recipients per request and splits a bigger
 * batch into several requests, each with its own key (MiGallery PR #548).
 */
export const GALLERY_NOTICE_CONTRACT_RECIPIENTS = 200;

/**
 * THE CEILING THIS ROUTE ACCEPTS, a margin over the contract: 300 recipients of three fields plus the
 * envelope is 903 JSON leaves, under the 1000 the shared host's WAF refuses before any service sees
 * the request (request-body-leaves.spec.ts). A larger body answers 413 - which MiGallery reads as
 * "drop for good" - and would be refused by the WAF at 334 anyway.
 */
export const GALLERY_NOTICE_MAX_RECIPIENTS = 300;

/** The only kind of notice there is. */
export const GALLERY_NOTICE_KIND = 'gallery_new_photos';

/** The `source` of a receipt written for this caller. */
export const GALLERY_NOTICE_SOURCE = 'migallery';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_SUB_LENGTH = 255;
/** Counts are stored nowhere per person; the ceiling only keeps them plain 32-bit integers. */
const MAX_COUNT = 2_147_483_647;

/** One person MiGallery has new photos of. Counts only: never a photo, album or face id. */
export interface GalleryNoticeRecipient {
  sub: string;
  newPhotos: number;
  toConfirm: number;
}

/** A body that passed {@link parseGalleryNoticeBody}. */
export interface GalleryNoticeBatch {
  /** Lower-cased uuid, the receipt's key. */
  idempotencyKey: string;
  recipients: GalleryNoticeRecipient[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((k) => own.includes(k));
};

function refuse(reason: string): never {
  // The reason names a FIELD and a rule, never a value: a sub is a person, and this line is kept.
  logger.warn(`[GALLERY_NOTICE] invalid body: ${reason} (answered 400)`);
  throw new BadRequestException(reason);
}

/**
 * Validates the body of `POST /api/external/gallery/notices`, strictly: MiGallery drops a batch that
 * answers any 4xx other than 401/403/404/405/408/409/429, so an ambiguous body is refused, never guessed at.
 *
 * Refused with 400: not an object, any field beyond `idempotencyKey`, `kind`, `recipients` (also in a
 * recipient: `sub`, `newPhotos`, `toConfirm` only), a key that is not a uuid v4, a `kind` other than
 * `gallery_new_photos`, no recipient, an empty or over-long `sub`, a DUPLICATE `sub` (two entries for
 * one person would be two notices), `newPhotos` not an integer >= 1, `toConfirm` not an integer >= 0.
 * Refused with 413: more than {@link GALLERY_NOTICE_MAX_RECIPIENTS} recipients.
 * NOT refused: an unsorted list. "Sorted by sub" is MiGallery's own determinism, and the collation it
 * sorts with is not part of the contract; dropping a batch for good over an order this side does not
 * need would lose notices for nothing.
 *
 * @throws BadRequestException or PayloadTooLargeException
 */
export function parseGalleryNoticeBody(body: unknown): GalleryNoticeBatch {
  if (!isRecord(body)) return refuse('the body must be a JSON object');
  if (!hasExactKeys(body, ['idempotencyKey', 'kind', 'recipients'])) {
    return refuse('the body holds exactly idempotencyKey, kind and recipients');
  }
  const { idempotencyKey, kind, recipients } = body;
  if (typeof idempotencyKey !== 'string' || !UUID_V4.test(idempotencyKey)) {
    return refuse('idempotencyKey must be a uuid v4');
  }
  if (kind !== GALLERY_NOTICE_KIND) return refuse(`kind must be ${GALLERY_NOTICE_KIND}`);
  if (!Array.isArray(recipients)) return refuse('recipients must be an array');
  if (recipients.length > GALLERY_NOTICE_MAX_RECIPIENTS) {
    logger.warn(
      `[GALLERY_NOTICE] body too large: ${recipients.length} recipients, ceiling ${GALLERY_NOTICE_MAX_RECIPIENTS} (answered 413)`
    );
    throw new PayloadTooLargeException(
      `at most ${GALLERY_NOTICE_CONTRACT_RECIPIENTS} recipients per request`
    );
  }
  if (recipients.length === 0) return refuse('recipients must not be empty');

  const seen = new Set<string>();
  const parsed: GalleryNoticeRecipient[] = [];
  for (const item of recipients) {
    if (!isRecord(item) || !hasExactKeys(item, ['sub', 'newPhotos', 'toConfirm'])) {
      return refuse('a recipient holds exactly sub, newPhotos and toConfirm');
    }
    const { sub, newPhotos, toConfirm } = item;
    if (typeof sub !== 'string' || sub.length === 0 || sub.length > MAX_SUB_LENGTH) {
      return refuse(`sub must be a string of 1 to ${MAX_SUB_LENGTH} characters`);
    }
    if (typeof newPhotos !== 'number' || !Number.isInteger(newPhotos) || newPhotos < 1) {
      return refuse('newPhotos must be an integer >= 1');
    }
    if (typeof toConfirm !== 'number' || !Number.isInteger(toConfirm) || toConfirm < 0) {
      return refuse('toConfirm must be an integer >= 0');
    }
    if (newPhotos > MAX_COUNT || toConfirm > MAX_COUNT) return refuse('a count is out of range');
    if (seen.has(sub)) return refuse('a sub appears twice');
    seen.add(sub);
    parsed.push({ sub, newPhotos, toConfirm });
  }
  return { idempotencyKey: idempotencyKey.toLowerCase(), recipients: parsed };
}
