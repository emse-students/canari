/**
 * The durable local note of which state session each sealed record is CURRENTLY read from.
 *
 * The retention sweep deletes a seed older than 365 days that no message names, and a state session
 * never has a message: so the sweep must keep the session a record is read from, and ONLY that one.
 * "Every `state1:` session" would let any member plant seeds kept for ever, so the exemption is
 * keyed on this note, written when this device OPENS a record (E2), one entry per record (a newer
 * counter replaces the older, whose session is then an ordinary expiring seed). A seed not yet
 * opened has no note and falls under the ordinary rule and the server's live list.
 *
 * Kept in the account's local storage, the shape of `historyAnswered.ts`, because the sweep reads
 * it without the device key: the session rows hold nothing clear but their ids and dates.
 */

import { ACCOUNT_KEY } from '../accountLocalKeys';
import { forgetWorkspaceRecord } from './workspaceRecords';
import { isStateChannelId } from './stateScope';

/** What a device opened for one record. */
export interface StateSeedNote {
  counter: number;
  sessionId: string;
}

type Records = Record<string, Record<string, StateSeedNote>>;

function isNote(value: unknown): value is StateSeedNote {
  if (!value || typeof value !== 'object') return false;
  const n = value as Partial<StateSeedNote>;
  return (
    typeof n.counter === 'number' &&
    Number.isSafeInteger(n.counter) &&
    typeof n.sessionId === 'string'
  );
}

function readAll(userId: string): Records {
  let raw: string | null;
  try {
    raw = localStorage.getItem(ACCOUNT_KEY.stateSeedNotes(userId));
  } catch (error) {
    console.warn(`[STATE] the state seed notes could not be read: ${String(error)}`);
    return {};
  }
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.warn(`[STATE] the state seed notes are not JSON, read as none: ${String(error)}`);
    return {};
  }
  if (!parsed || typeof parsed !== 'object') return {};
  const out: Records = {};
  for (const [workspaceId, byRecord] of Object.entries(parsed as Record<string, unknown>)) {
    if (!byRecord || typeof byRecord !== 'object') continue;
    const kept: Record<string, StateSeedNote> = {};
    for (const [stateChannelId, note] of Object.entries(byRecord as Record<string, unknown>)) {
      if (isStateChannelId(stateChannelId) && isNote(note)) kept[stateChannelId] = note;
    }
    if (Object.keys(kept).length > 0) out[workspaceId] = kept;
  }
  return out;
}

function writeAll(userId: string, records: Records): void {
  try {
    if (Object.keys(records).length === 0)
      localStorage.removeItem(ACCOUNT_KEY.stateSeedNotes(userId));
    else localStorage.setItem(ACCOUNT_KEY.stateSeedNotes(userId), JSON.stringify(records));
  } catch (error) {
    // Lost, and said: the cost is a state seed falling under the ordinary 365-day rule.
    console.warn(`[STATE] the state seed notes could not be written: ${String(error)}`);
  }
}

/**
 * Notes that this device opened record `stateChannelId` at `counter` from `sessionId`. A counter
 * not above the noted one changes nothing (a device never goes backwards).
 *
 * @returns the session id this note REPLACED (now an ordinary seed), or null.
 */
export function noteOpenedStateSession(
  userId: string,
  workspaceId: string,
  stateChannelId: string,
  note: StateSeedNote
): string | null {
  if (!isStateChannelId(stateChannelId)) {
    console.warn(
      `[STATE] not noting a session for a text that is not a state record: ${stateChannelId.slice(0, 24)}`
    );
    return null;
  }
  const records = readAll(userId);
  const held = records[workspaceId]?.[stateChannelId];
  if (held && held.counter >= note.counter) {
    console.debug(
      `[STATE] note for ${stateChannelId.slice(0, 20)} stays at counter ${held.counter}`
    );
    return null;
  }
  (records[workspaceId] ??= {})[stateChannelId] = note;
  writeAll(userId, records);
  return held?.sessionId ?? null;
}

/** The session ids this device keeps for ever: one per record it has opened. */
export function notedStateSessionIds(userId: string): Set<string> {
  const ids = new Set<string>();
  for (const byRecord of Object.values(readAll(userId))) {
    for (const note of Object.values(byRecord)) ids.add(note.sessionId);
  }
  return ids;
}

/** Forgets every note of `workspaceId` (the community left this device). */
export function forgetStateSeedNotes(userId: string, workspaceId: string): void {
  forgetWorkspaceRecord(userId, workspaceId, readAll, writeAll);
}

/** The note of a record (counter and session), or null: what a reader compares a served row with. */
export function notedStateNote(
  userId: string,
  workspaceId: string,
  stateChannelId: string
): StateSeedNote | null {
  return readAll(userId)[workspaceId]?.[stateChannelId] ?? null;
}

/**
 * The counter this device last opened (or wrote and confirmed) for a record, or 0: the device's own
 * memory the writer takes `max(server counter, this) + 1` from, so a restored server database never
 * deadlocks a device that remembers a higher number.
 */
export function notedStateCounter(
  userId: string,
  workspaceId: string,
  stateChannelId: string
): number {
  return readAll(userId)[workspaceId]?.[stateChannelId]?.counter ?? 0;
}
