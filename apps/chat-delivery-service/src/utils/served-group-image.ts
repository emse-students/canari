import { Logger } from '@nestjs/common';

const logger = new Logger('ServedGroupImage');

/**
 * The picture id a group row is SERVED with, to anyone who is not a member holding the key: the
 * public image an older client set, never the id of an encrypted one (owner, 2026-12-30: group
 * pictures are encrypted like conversation attachments).
 *
 * WHY NULL AND NOT THE ID. A sealed id is an object only the members' devices can open; served as a
 * plain `imageMediaId` it would send an older client to the public route, where it answers nothing.
 * The members learn the sealed picture, its id and its key from the MLS frame (a join push for a
 * newcomer), so the server's list is not a route to it. The invite card stays generic for the same
 * reason: whoever holds the link is not a member yet.
 */
export function servedGroupImageMediaId(g: {
  imageMediaId?: string | null;
  imageSealed?: boolean;
}): string | null {
  if (g.imageSealed === true) {
    logger.debug('[GROUP_PICTURE] a sealed picture is not served by id');
    return null;
  }
  return g.imageMediaId ?? null;
}

/**
 * The date (ms, a number) of the picture statement a row names, or null when it was never dated
 * (a picture set before the column existed). The column is a bigint the driver reads as a string.
 * A device compares it to the date of the picture it holds, so a list that names an older public
 * picture never replaces a newer one a group frame gave it.
 */
export function servedGroupImageAt(g: { imageAt?: string | number | null }): number | null {
  if (g.imageAt === null || g.imageAt === undefined) return null;
  const at = Number(g.imageAt);
  if (!Number.isSafeInteger(at) || at <= 0) {
    logger.warn(
      `[GROUP_PICTURE] a picture date that is not a time is not served: ${String(g.imageAt)}`
    );
    return null;
  }
  return at;
}
