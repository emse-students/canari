import { BadRequestException } from '@nestjs/common';

/**
 * THE PULL'S KEYSET CURSOR: the position of a row in `queued_message`'s order (`createdAt`, `id`),
 * carried as one OPAQUE token (`GET /mls/messages/:userId/:deviceId?cursor=`).
 *
 * WHY A TOKEN AND NOT A DATE. The column holds MICROSECONDS (`now()`), a JSON date holds
 * milliseconds, and a cursor that rounds its row's instant either lists that row again or skips its
 * neighbours. The token therefore carries the instant as the DATABASE spells it (`to_char`, six
 * fractional digits, never a JS `Date`) and the row's id, and the next page is exactly the rows
 * strictly after that pair: no row is listed twice, none is skipped, whatever shares an instant, and
 * a row acknowledged or deleted between two pages moves nothing (an OFFSET moves by one).
 *
 * The instant stays a zone-less `timestamp` string on purpose: it is compared back as a
 * `timestamp`, so no time zone, on the server or the client, can bend it.
 * docs/wiki/frontend/modules/chat-pull-keyset-cursor.md ("The message pull cursor is a keyset").
 */
export const PULL_CURSOR_PREFIX = 'k1.';

/**
 * The cursor of a FIRST page: "I speak the keyset form, from the beginning of the queue". A request
 * with no cursor at all is an installed app's, and gets the date form's rules (a page never ends
 * inside a tie group) - the server cannot tell the two apart by the absence of a token, so the
 * keyset form announces itself.
 */
export const PULL_CURSOR_START = 'start';

/** The SQL that spells `createdAt` at full resolution, the form {@link decodePullCursor} accepts. */
export const PULL_CURSOR_INSTANT_SQL = `to_char(q."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.US')`;

/** Response header carrying the token to resume after the last row of the page. */
export const PULL_CURSOR_HEADER = 'X-Pull-Cursor';
/** Response header, `1` when the server read to the end of the queue: the token's end marker. */
export const PULL_END_HEADER = 'X-Pull-End';

const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.\d{6}$/;

/**
 * Whether `instant` is a REAL timestamp, not only one of the right shape: month 13, hour 99 or
 * February 30 would pass the pattern and fail the database's `CAST` as a 500. A cursor the service
 * could not have minted is the client's error (400), decided here and never by the database.
 */
function isRealInstant(instant: string): boolean {
  const m = INSTANT.exec(instant);
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  if (year < 1970) return false;
  const d = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day &&
    d.getUTCHours() === hour &&
    d.getUTCMinutes() === minute &&
    d.getUTCSeconds() === second
  );
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A position in the pull order. */
export interface PullPosition {
  /** `createdAt` as `YYYY-MM-DDTHH:MI:SS.UUUUUU`, zone-less, as the database wrote it. */
  instant: string;
  /** The row's id. */
  id: string;
}

/** Packs a position into the opaque token. Throws on a value that could not be decoded back. */
export function encodePullCursor(position: PullPosition): string {
  if (!isRealInstant(position.instant) || !UUID.test(position.id)) {
    throw new Error(`unencodable pull position ${position.instant} ${position.id}`);
  }
  return (
    PULL_CURSOR_PREFIX + Buffer.from(`${position.instant}|${position.id}`).toString('base64url')
  );
}

/**
 * Reads a token back. A token this service did not mint is the CLIENT's error, typed at the throw
 * (400): a cursor that is guessed at, truncated or edited must never page from somewhere else.
 */
export function decodePullCursor(token: string): PullPosition {
  if (token.startsWith(PULL_CURSOR_PREFIX)) {
    const [instant, id, ...rest] = Buffer.from(token.slice(PULL_CURSOR_PREFIX.length), 'base64url')
      .toString('utf8')
      .split('|');
    if (rest.length === 0 && instant && id && isRealInstant(instant) && UUID.test(id)) {
      return { instant, id: id.toLowerCase() };
    }
  }
  throw new BadRequestException('malformed pull cursor');
}
