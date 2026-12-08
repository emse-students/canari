import { BadRequestException, Logger } from '@nestjs/common';
import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { NAME_NORM_EXPR, splitSearchTerms } from './userSearch';

const logger = new Logger('AdminPeople');

/**
 * WHERE THE PEOPLE LIST DRAWS ITS ROWS FROM. One key, one place that knows how to narrow the user
 * table to it. Today there is a single source, every account; the MiConnect console
 * (`docs/wiki/miconnect-console.md`) adds "people who never signed in" as one more key HERE, with
 * its own narrowing, and the route, the cursor and the paging do not change. The key travels in the
 * cursor, so a page of one source can never continue as a page of another.
 */
export const PEOPLE_SOURCES = {
  /** Every account Canari holds a row for. */
  members: <T extends ObjectLiteral>(_qb: SelectQueryBuilder<T>): void => {},
} as const;

/** The keys {@link PEOPLE_SOURCES} accepts. */
export type PeopleSource = keyof typeof PEOPLE_SOURCES;

/** The source used when a request names none. */
export const DEFAULT_PEOPLE_SOURCE: PeopleSource = 'members';

/** True when `value` names a source of the people list. */
export function isPeopleSource(value: unknown): value is PeopleSource {
  return typeof value === 'string' && Object.hasOwn(PEOPLE_SOURCES, value);
}

/** The ordering key of a row: the name, an unnamed account sorting first as the empty string. */
export const PEOPLE_NAME_KEY = `COALESCE(user.displayName, '')`;

/** One row as the route serves it. */
export interface AdminPersonRow {
  id: string;
  displayName: string | null;
  admin: boolean;
}

/** One page, ordered by name then id, and the cursor of the next one (`null` on the last). */
export interface AdminPeoplePage {
  rows: AdminPersonRow[];
  next: string | null;
}

/** The counts above the list, over every account (not the filtered page). */
export interface AdminPeopleSummary {
  total: number;
  admins: number;
}

/**
 * The position of a page's last row, and the source it was read from. It carries the ACCOUNT ID
 * ONLY: the sort key (the display name, unbounded in the column) is re-read from that row by the
 * server, so no stored name, however long or accented, can make a cursor too big to be accepted.
 */
export interface AdminPeoplePosition {
  source: PeopleSource;
  id: string;
}

/** The opaque `next` cursor of a page. */
export function encodePeopleCursor(position: AdminPeoplePosition): string {
  return Buffer.from(JSON.stringify(position), 'utf8').toString('base64url');
}

/**
 * Reads a cursor back for a request on `source`. Anything this server did not write, or one written
 * for another source, is a 400 - never a query: the two parts reach SQL as bound parameters, but a
 * shape check keeps a forged cursor from becoming a 500.
 */
export function decodePeopleCursor(cursor: unknown, source: PeopleSource): AdminPeoplePosition {
  const refuse = (why: string): never => {
    logger.warn(`cursor refused: ${why}`);
    throw new BadRequestException('This people cursor is not one this server wrote.');
  };
  if (typeof cursor !== 'string') return refuse(Array.isArray(cursor) ? 'array' : typeof cursor);
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    return refuse(`does not parse (${cursor.length} chars)`);
  }
  if (typeof value !== 'object' || value === null) return refuse('not an object');
  const { source: s, id } = value as Record<string, unknown>;
  if (!isPeopleSource(s)) return refuse('unknown source');
  if (s !== source) return refuse(`written for source ${String(s)}, read for ${String(source)}`);
  if (typeof id !== 'string' || id.length === 0 || id.length > 255) return refuse('bad id');
  return { source: s, id };
}

/** Escapes the three characters a LIKE pattern treats as its own (default escape: backslash). */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** At most this many whitespace terms are used; more are ignored, said once in the log. */
export const PEOPLE_MAX_TERMS = 8;

/**
 * Narrows a user query (alias `user`) to a search: every term must be a substring of the
 * accent- and case-folded name OR a prefix of the account id. Terms are ANDed, so word order never
 * matters. No fuzzy matching: the page is ordered by name for keyset paging, and a ranking by
 * closeness cannot be a keyset. Returns how many terms were applied.
 */
export function applyPeopleSearch<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  rawQuery: string
): number {
  const all = splitSearchTerms(rawQuery);
  const terms = all.slice(0, PEOPLE_MAX_TERMS);
  if (all.length > terms.length) {
    logger.debug(`search: ${all.length} terms, only the first ${PEOPLE_MAX_TERMS} used`);
  }
  terms.forEach((term, i) => {
    qb.andWhere(
      `(${NAME_NORM_EXPR} LIKE unaccent(LOWER(:nameLike${i})) OR user.id LIKE :idLike${i})`,
      { [`nameLike${i}`]: `%${escapeLike(term)}%`, [`idLike${i}`]: `${escapeLike(term)}%` }
    );
  });
  return terms.length;
}
