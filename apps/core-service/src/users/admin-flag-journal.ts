import { BadRequestException, Logger } from '@nestjs/common';
import type { AdminFlagAction } from './entities/admin-flag-change.entity';

const logger = new Logger('AdminFlagJournal');

/** One journal row as the route serves it: ids only, the time at microsecond precision. */
export interface AdminFlagJournalRow {
  id: string;
  actorId: string;
  targetId: string;
  action: AdminFlagAction;
  at: string;
}

/** One page, newest first, and the cursor of the next one (`null` on the last). */
export interface AdminFlagJournalPage {
  rows: AdminFlagJournalRow[];
  next: string | null;
}

/** The position of a page's last row: the pair the journal is ordered and paged on. */
export interface AdminFlagJournalPosition {
  at: string;
  id: string;
}

const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The opaque `next` cursor of a page. */
export function encodeJournalCursor(position: AdminFlagJournalPosition): string {
  return Buffer.from(JSON.stringify(position), 'utf8').toString('base64url');
}

/**
 * Reads a cursor back. Anything this server did not write - truncated, edited, another shape - is a
 * 400, never a query: the two parts reach SQL as bound parameters, but a shape check keeps a forged
 * cursor from becoming a 500.
 */
export function decodeJournalCursor(cursor: unknown): AdminFlagJournalPosition {
  if (typeof cursor !== 'string') {
    logger.warn(
      `cursor refused: not a string (${Array.isArray(cursor) ? 'array' : typeof cursor})`
    );
    throw new BadRequestException('This journal cursor is not one this server wrote.');
  }
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof value === 'object' && value !== null) {
      const { at, id } = value as Record<string, unknown>;
      if (typeof at === 'string' && AT.test(at) && typeof id === 'string' && UUID.test(id)) {
        return { at, id };
      }
    }
  } catch {
    // Falls through to the refusal below: a cursor that does not parse is not ours.
  }
  logger.warn(`cursor refused: not one this server wrote (${cursor.length} chars)`);
  throw new BadRequestException('This journal cursor is not one this server wrote.');
}
