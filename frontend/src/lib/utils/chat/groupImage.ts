/**
 * A group conversation's PICTURE as its members stated it over MLS, dated by the server's acceptance
 * of the statement - the group name's rule (`groupName.ts`) applied to the picture, so the picture
 * leaves the server the way the name did (docs/wiki/protocols/sealed-group-pictures.md).
 *
 * WHAT TRAVELS. A picture used to be a public media object any visitor could fetch by id. It is now
 * an ENCRYPTED attachment the sender's device made (client-generated AES-256-GCM key, the same path
 * as a conversation photo); the `groupImageChanged` frame carries the object's id and the key
 * (`image`), both inside the MLS content the server cannot read. A frame with an id and no `image`
 * is the PUBLIC picture an older client set - still read, so a mixed group converges.
 *
 * WHY A DATE, AND WHICH. Frames reach a device by routes that cannot be ordered against each other
 * (live, replay page, join push), so the last one read must not be the winner. `imageAt` is the
 * server's acceptance time of the frame, BOUNDED by the frame's signed `sentAt` (a hostile server
 * stamping a frame in 2100 would otherwise pin its picture for good). A picture has no ranks and no
 * answers: the later server time wins, and a tie goes to the larger id, so two devices holding the
 * same pair reach the same answer in any order.
 *
 * Removal is a statement too (`mediaId: null`): ordered like any other, so a replayed old picture
 * never walks a removal back.
 */

import type { Conversation } from '$lib/types';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { BUNDLE_SERVER_TIME_SKEW_MS } from './messageTime';

/** What a device needs to open an encrypted group picture, beside the id (a `MediaRef` without its type). */
export interface GroupImageRef {
  /** Hex AES-256-GCM key, 32 bytes. */
  key: string;
  /** Hex IV, 12 bytes. */
  iv: string;
  mimeType: string;
  /** Plaintext size in bytes. */
  size: number;
  width?: number;
  height?: number;
}

/** A picture and the server time that dates it. `mediaId` null is a removal; no `ref` is a public picture. */
export interface DatedGroupImage {
  mediaId: string | null;
  ref?: GroupImageRef;
  at: number;
}

/** Why a picture statement is not believed. Dev-facing words only (`GROUP_IMAGE_REFUSAL_TEXT`). */
export type GroupImageRefusal =
  | 'not-an-id'
  | 'bad-ref'
  | 'no-server-time'
  | 'no-signed-time'
  | 'server-time-out-of-bound'
  | 'after-the-push'
  | 'not-a-statement';

export const GROUP_IMAGE_REFUSAL_TEXT: Record<GroupImageRefusal, string> = {
  'not-an-id': 'the picture id is not a media id',
  'bad-ref': 'the picture key material is malformed',
  'no-server-time': 'no server time dates the statement',
  'no-signed-time': 'the frame carries no signed time to bound the server time by',
  'server-time-out-of-bound': "the server time is too far from the frame's signed time",
  'after-the-push': 'the restated date is later than the push that carries it',
  'not-a-statement': 'the payload is not a picture statement',
};

export type GroupImageRead = { kept: DatedGroupImage } | { refused: GroupImageRefusal };

/** Why a dated picture was not written onto a row. Neither is a failure. */
export type GroupImageSkip = 'not-a-group' | 'not-newer' | 'not-the-servers';

export const GROUP_IMAGE_SKIP_TEXT: Record<GroupImageSkip, string> = {
  'not-a-group': 'a direct chat or a channel carries no group picture',
  'not-newer': 'the row already holds a later picture statement',
  'not-the-servers':
    'the row holds a dated picture and the restatement is not the statement the server holds (a relay can word anything below the push time)',
};

/** A media id as the server stores one (`setGroupImage` accepts the same shape). */
const MEDIA_ID = /^[A-Za-z0-9_-]{1,128}$/;
const KEY_HEX = /^[0-9a-f]{64}$/i;
const IV_HEX = /^[0-9a-f]{24}$/i;
/** The largest picture a statement may claim (the cropper exports a small square). */
const MAX_PICTURE_BYTES = 20 * 1024 * 1024;

function positiveNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

/** Reads the `image` object of a frame: all of it valid, or nothing. */
export function readGroupImageRef(raw: unknown): GroupImageRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.key !== 'string' || !KEY_HEX.test(r.key)) return null;
  if (typeof r.iv !== 'string' || !IV_HEX.test(r.iv)) return null;
  if (typeof r.mimeType !== 'string' || !/^image\/[a-z0-9.+-]{1,40}$/i.test(r.mimeType))
    return null;
  if (!positiveNumber(r.size) || r.size > MAX_PICTURE_BYTES) return null;
  const dim = (v: unknown) => (positiveNumber(v) && v <= 16384 ? Math.round(v) : undefined);
  const width = dim(r.width);
  const height = dim(r.height);
  return {
    key: r.key.toLowerCase(),
    iv: r.iv.toLowerCase(),
    mimeType: r.mimeType.toLowerCase(),
    size: Math.round(r.size),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}

/**
 * Reads the payload of a `groupImageChanged` frame and dates it: the server's acceptance time,
 * bounded by the frame's own signed `sentAt` (the rename's bound, `readRenameFrame`). Refused, by
 * cause: an id that is not a media id, key material that is malformed (never read as a public id:
 * a sealed id served as a public one draws nothing), or a time that cannot be believed.
 */
export function readGroupImageFrame(
  data: unknown,
  serverAt: number | undefined,
  signedSentAt: number | undefined
): GroupImageRead {
  if (!data || typeof data !== 'object') return { refused: 'not-a-statement' };
  const d = data as Record<string, unknown>;
  const id = typeof d.imageMediaId === 'string' && d.imageMediaId !== '' ? d.imageMediaId : null;
  if (id !== null && !MEDIA_ID.test(id)) return { refused: 'not-an-id' };
  if (!positiveNumber(serverAt)) return { refused: 'no-server-time' };
  if (!positiveNumber(signedSentAt)) return { refused: 'no-signed-time' };
  if (Math.abs(serverAt - signedSentAt) > BUNDLE_SERVER_TIME_SKEW_MS) {
    return { refused: 'server-time-out-of-bound' };
  }
  if (id === null) return { kept: { mediaId: null, at: serverAt } };
  if (d.image === undefined) return { kept: { mediaId: id, at: serverAt } };
  const ref = readGroupImageRef(d.image);
  return ref ? { kept: { mediaId: id, ref, at: serverAt } } : { refused: 'bad-ref' };
}

/** The part of a conversation row a picture statement is compared with. */
type HeldGroupImage = Pick<Conversation, 'imageMediaId' | 'imageAt'>;

/**
 * Does `next` supersede the picture `held` carries? An undated picture (the server's list, or a
 * creation) loses to any dated statement; otherwise the later server time wins and a tie goes to the
 * larger id (a removal is the smallest), so the answer does not depend on the order frames were read.
 */
export function groupImageSupersedes(next: DatedGroupImage, held: HeldGroupImage): boolean {
  if (held.imageAt === undefined) return true;
  if (next.at !== held.imageAt) return next.at > held.imageAt;
  return (next.mediaId ?? '') > (held.imageMediaId ?? '');
}

/**
 * The row `convo` becomes once `next` is applied, or the reason it is left alone. The id, the key
 * material and the date are written by ONE row so they can never disagree; a statement without a
 * `ref` (public, or a removal) REMOVES the held key material.
 */
export function withDatedGroupImage(
  convo: Conversation,
  next: DatedGroupImage
): { row: Conversation } | { skipped: GroupImageSkip } {
  if ((convo.conversationType ?? 'group') !== 'group') return { skipped: 'not-a-group' };
  if (!groupImageSupersedes(next, convo)) return { skipped: 'not-newer' };
  const { imageRef: _held, ...rest } = convo;
  return {
    row: {
      ...rest,
      imageMediaId: next.mediaId,
      imageAt: next.at,
      ...(next.ref ? { imageRef: next.ref } : {}),
    },
  };
}

/**
 * The picture statement the SERVER's row holds for a group: its id (sealed or public) and its date.
 * It names no key, so it proves nothing about WHAT a picture shows - only WHICH statement is the
 * group's current one, the same fact every member can read.
 */
export type ServerPictureStatement = { mediaId: string | null; at: number };

/**
 * The picture a JOIN PUSH or a REGISTER ANSWER restates, checked against the SERVER's own statement
 * (`server`, read from the member-only list) WHENEVER one is dated, whatever the row holds:
 *
 * - THE SERVER HOLDS A DATED STATEMENT: the restatement is taken only when it IS that statement (same
 *   date AND same id) and is newer than the row's. Any member can answer a register with their own
 *   upload dated just below the push time; the plain order would take it over a dated row, and over
 *   an UNDATED one too (a newcomer's row, or one the list sync stripped) - planting a forged date
 *   that then blocks the honest restatements. The server's row is written only next to a frame its
 *   author really sent (`dm_sent_frame_receipt`), so equality with it is what a relay cannot forge.
 * - THE SERVER HOLDS NONE: nothing to check against. An UNDATED row takes the restatement by the
 *   ordinary order (a picture whose statement the server never dated); a DATED row keeps itself.
 *
 * A device that missed the latest frame (offline past the queue's retention, then re-admitted) still
 * converges, which an undated-only rule did not.
 */
export function withRestatedGroupImage(
  convo: Conversation,
  next: DatedGroupImage,
  server: ServerPictureStatement | null
): { row: Conversation } | { skipped: GroupImageSkip } {
  if (groupImageSupersedes(next, convo)) {
    if (server) {
      if (server.at !== next.at || server.mediaId !== next.mediaId) {
        return { skipped: 'not-the-servers' };
      }
    } else if (convo.imageAt !== undefined) {
      return { skipped: 'not-the-servers' };
    }
  }
  return withDatedGroupImage(convo, next);
}

/** Whether a restatement over `convo` would be taken by the order, so the server must be asked. */
export function restatementNeedsServerWord(convo: Conversation, next: DatedGroupImage): boolean {
  return (convo.conversationType ?? 'group') === 'group' && groupImageSupersedes(next, convo);
}

/**
 * The statement the server's row holds for `groupId`, read from the member-only group list (one
 * call, made only when a restatement would be taken by the order). `null` when the row holds no dated
 * statement (an older server's list carries no date either): the device then keeps its row.
 * `'failed'` when the list could not be read, does not name the group, OR names it as a seat still
 * awaiting admission (the expected case, logged at warn), so the caller can leave the
 * register owed and ask again instead of ending it.
 */
export async function serverPictureStatementOf(
  mlsService: Pick<IMlsService, 'getUserGroups'>,
  userId: string,
  groupId: string
): Promise<ServerPictureStatement | null | 'failed'> {
  try {
    const rows = await mlsService.getUserGroups(userId);
    const row = rows.find((g) => g.groupId === groupId);
    if (row?.awaitingAdmission === true) {
      // EXPECTED, not a fault: the list names the group but the person's seat still waits for a
      // member's Add, so no statement of it is ours to check yet. Nothing is taken; the register
      // stays owed and the next pass, after the admission, reads it.
      console.warn(
        `[GROUP_IMAGE] the seat in ${groupId.slice(0, 8)}… awaits admission, the restatement is not taken and the register stays owed`
      );
      return 'failed';
    }
    if (!row) {
      // An ACTIVE seat's own list that does not name the group is a list we cannot check against (a
      // stale read, a seat moving): the restatement is NOT taken and the register stays owed.
      console.error(
        `[GROUP_IMAGE] the member list does not name ${groupId.slice(0, 8)}…, the restatement is not taken and the register stays owed`
      );
      return 'failed';
    }
    if (typeof row.imageAt !== 'number') {
      console.debug(
        `[GROUP_IMAGE] the server holds no dated picture statement for ${groupId.slice(0, 8)}…`
      );
      return null;
    }
    return { mediaId: row.imageStatementId ?? null, at: row.imageAt };
  } catch (e) {
    console.error(
      `[GROUP_IMAGE] the server's picture statement of ${groupId.slice(0, 8)}… could not be read, the restatement is not taken and the register stays owed: ${String(e).slice(0, 120)}`
    );
    return 'failed';
  }
}

/** Applies one received frame: read, date and write, in one call (the live and the replay path). */
export function applyGroupImageFrame(
  convo: Conversation,
  data: unknown,
  serverAt: number | undefined,
  signedSentAt: number | undefined
): { row: Conversation } | { refused: GroupImageRefusal } | { skipped: GroupImageSkip } {
  const read = readGroupImageFrame(data, serverAt, signedSentAt);
  if ('refused' in read) return read;
  return withDatedGroupImage(convo, read.kept);
}

/**
 * What a join push restates about the picture: the dated statement this device holds, or nothing
 * when no frame ever dated it (the newcomer reads the server's list for a public one). A removal
 * is restated too, so a newcomer does not take a stale public picture over it.
 */
export function restatedGroupImage(
  row: Pick<Conversation, 'imageMediaId' | 'imageAt' | 'imageRef' | 'conversationType'>
): { mediaId: string | null; at: number; image?: GroupImageRef } | undefined {
  if ((row.conversationType ?? 'group') !== 'group') return undefined;
  if (row.imageAt === undefined) return undefined;
  return {
    mediaId: row.imageMediaId ?? null,
    at: row.imageAt,
    ...(row.imageRef ? { image: row.imageRef } : {}),
  };
}

/**
 * Takes the `groupImage` a join push restates, BOUNDED by the push's own server time (the name's
 * rule, `boundedRestatedGroupName`): a date later than the server's acceptance of the bundle that
 * carries it was not given by the server, and with no server time on the delivery there is nothing
 * to bound it by.
 */
export function boundedRestatedGroupImage(
  raw: unknown,
  bundleServerAt: number | undefined
): GroupImageRead {
  if (!raw || typeof raw !== 'object') return { refused: 'not-a-statement' };
  const r = raw as { mediaId?: unknown; at?: unknown; image?: unknown };
  if (!positiveNumber(r.at)) return { refused: 'no-server-time' };
  if (!positiveNumber(bundleServerAt)) return { refused: 'no-server-time' };
  if (r.at > bundleServerAt) return { refused: 'after-the-push' };
  const id = typeof r.mediaId === 'string' && r.mediaId !== '' ? r.mediaId : null;
  if (id !== null && !MEDIA_ID.test(id)) return { refused: 'not-an-id' };
  if (id === null) return { kept: { mediaId: null, at: r.at } };
  if (r.image === undefined) return { kept: { mediaId: id, at: r.at } };
  const ref = readGroupImageRef(r.image);
  return ref ? { kept: { mediaId: id, ref, at: r.at } } : { refused: 'bad-ref' };
}

/** The `groupImageChanged` payload of a sealed picture, or of a removal (`null`). */
export function groupImageFramePayload(
  picture: { mediaId: string; ref: GroupImageRef } | null
): Record<string, unknown> {
  if (!picture) return { imageMediaId: null };
  return { imageMediaId: picture.mediaId, image: picture.ref };
}

/**
 * Reads a stored key-material value: JSON text (SQLite) or an object (IndexedDB), validated on the
 * way out like every other persisted field - an unusable value reads as nothing.
 */
export function parseImageRef(raw: unknown): GroupImageRef | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return readGroupImageRef(value) ?? undefined;
  } catch (e) {
    console.warn(`[GROUP_IMAGE] a stored picture key was unreadable and is ignored: ${String(e)}`);
    return undefined;
  }
}

/**
 * The picture fields a store row restores beside `imageMediaId`: the date when it is a positive
 * number, and the key material only when the row names a picture (an orphaned key opens nothing).
 */
export function groupImageFields(
  mediaId: unknown,
  ref: GroupImageRef | undefined,
  at: unknown
): Pick<Conversation, 'imageAt' | 'imageRef'> {
  const hasPicture = typeof mediaId === 'string' && mediaId !== '';
  return {
    ...(positiveNumber(at) ? { imageAt: at } : {}),
    ...(hasPicture && ref ? { imageRef: ref } : {}),
  };
}
