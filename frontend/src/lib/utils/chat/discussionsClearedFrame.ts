import type { Conversation } from '$lib/types';
import {
  countingReadPoint,
  countUnreadForUser,
  parseLocalReadSeed,
} from '$lib/utils/chat/readState';
import { Log } from '$lib/utils/Log';

/**
 * The `discussions_cleared` system event: "Tout marquer comme lu" on the Discussions list, told to the
 * account's OTHER devices (owner, 2026-12-13: a SELF-ADDRESSED MLS frame, no server marker).
 *
 * It rides the account's own "Mes notes" group, which only this account's devices belong to, so the
 * only reader is the member. It names conversations by group id and the instant each was cleared up
 * to (`upTo`, the sender's count-only `localReadSeed`, server clock). A receiver raises its own seed -
 * nothing else: no read mark moves and no receipt ("Vu") is sent, so what a peer sees of a read is
 * untouched (charter principle 1, read-receipt-privacy).
 */
export const DISCUSSIONS_CLEARED_EVENT = 'discussions_cleared';

/** One cleared conversation: its group id and the seed this device raised it to. */
export interface ClearedMark {
  c: string;
  upTo: number;
}

/**
 * The frame's data for the rows that just changed. A row without a usable seed is left out: it
 * carries nothing to apply. Pure.
 */
export function clearedMarksOf(
  rows: ReadonlyArray<Pick<Conversation, 'id' | 'localReadSeed'>>
): ClearedMark[] {
  const marks: ClearedMark[] = [];
  for (const row of rows) {
    const upTo = parseLocalReadSeed(row.localReadSeed);
    if (!row.id || upTo === null || upTo <= 0) continue;
    marks.push({ c: row.id, upTo });
  }
  return marks;
}

/**
 * Reads a received frame's data. Anything not shaped `{ marks: [{ c: string, upTo: number }] }` is
 * dropped entry by entry and counted, never guessed at: the caller logs `dropped`.
 */
export function parseClearedMarks(data: unknown): { marks: ClearedMark[]; dropped: number } {
  const raw = (data as { marks?: unknown } | null)?.marks;
  if (!Array.isArray(raw)) return { marks: [], dropped: 1 };
  const marks: ClearedMark[] = [];
  let dropped = 0;
  for (const entry of raw) {
    const c = (entry as { c?: unknown } | null)?.c;
    const upTo = parseLocalReadSeed((entry as { upTo?: unknown } | null)?.upTo);
    if (typeof c === 'string' && c !== '' && upTo !== null && upTo > 0) marks.push({ c, upTo });
    else dropped += 1;
  }
  return { marks, dropped };
}

/**
 * `convo` with its count-only seed raised to `upTo`, bounded by `serverAt` (the frame's own server
 * time: a seed past it would hide messages that do not exist yet, so a bad frame can never cover
 * more than the server had seen). The count only ever falls.
 *
 * @returns `convo` itself when the seed does not move (a stale or repeated frame changes nothing).
 */
export function withSeedRaisedTo(
  convo: Conversation,
  userId: string,
  upTo: number,
  serverAt: number
): Conversation {
  const bounded = Math.min(upTo, serverAt);
  const held = parseLocalReadSeed(convo.localReadSeed) ?? 0;
  if (!(bounded > held)) {
    Log.d('READ', `discussions_cleared: ${convo.id.slice(0, 8)} already covered to ${held}`);
    return convo;
  }
  const next = { ...convo, localReadSeed: bounded };
  const point = countingReadPoint(next, userId.toLowerCase());
  const recount = countUnreadForUser(convo.messages, point.stamped, point.server);
  return { ...next, unreadCount: Math.min(convo.unreadCount ?? 0, recount) };
}
