/**
 * THE LEDGER OF THE HOME CARD'S FETCHED SALON LINES (owner, 2026-12-13): a salon row with no provable
 * preview gets one by fetching the salon's TAIL - its newest visible message and every silent row
 * after it - and decrypting it on the device (`salonTailPreview.ts`).
 *
 * WHAT MAKES A FETCHED LINE PROVEN, with no clock:
 *  - it was fetched while the live stream was up, and the stream did not drop before the answer landed;
 *  - nothing of that salon moved live between the request leaving and the answer landing (a delete,
 *    an edit, a new message: each bumps the salon's revision, and a landing whose ticket is older is
 *    refused);
 *  - from then on the line stands only until the same events: a live delete or edit of that row, a
 *    new live message of the salon, or the stream dropping (every line is withdrawn: a delete or edit
 *    made during the gap reaches the device by no path).
 * It lives in memory only and is withdrawn by the very hooks that withdraw the unread-counts proof
 * (`withdrawSalonLastMessageProof`, `withdrawAllSalonLastMessageProofs`).
 *
 * NO STORM: a salon is asked at most once per STAMP (its revision and the stream's cycle), so a failed
 * or empty answer is not asked again until something that could change the answer happened, and a
 * line that stands is never asked again.
 */
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { Log } from '$lib/utils/Log';

/** One proven line: the row it speaks for and its CURRENT envelope content (edits applied). */
export interface FetchedSalonLine {
  messageId: string;
  content: string;
}

/** What a request carries from the moment it leaves, to be checked when its answer lands. */
export interface TailTicket {
  key: string;
  salonRevision: number;
  streamCycle: number;
  session: number;
}

const lines = new SvelteMap<string, FetchedSalonLine>();
/** Per salon: bumped by every live event that could change its tail. */
const salonRevisions = new SvelteMap<string, number>();
/** The stamp each salon was last asked at: the same stamp is never asked twice. */
const askedAt = new SvelteMap<string, string>();
const inFlight = new SvelteSet<string>();
/** Reactive: the effect that asks re-runs when the stream comes up. */
const stream = new SvelteMap<'up', boolean>([['up', false]]);
let streamCycle = 0;
let session = 0;

const stampOf = (key: string): string =>
  `${salonRevisions.get(key) ?? 0}.${streamCycle}.${session}`;

/** The proven line of a salon, or undefined. Reactive: read inside a `$derived`. */
export function fetchedSalonLine(key: string): FetchedSalonLine | undefined {
  return lines.get(key);
}

/** Whether the live stream is up, as `noteSalonStreamState` last said. Reactive. */
export function tailStreamIsUp(): boolean {
  return stream.get('up') === true;
}

/** Feeds the stream's state. A drop withdraws EVERY line and orphans every request in flight. */
export function noteTailStreamState(up: boolean): void {
  if (!up) {
    streamCycle++;
    if (lines.size > 0)
      Log.d('SALON_TAIL', `live stream lost: ${lines.size} fetched line(s) withdrawn`);
    lines.clear();
  }
  stream.set('up', up);
}

/**
 * A live event that could change a salon's tail. With a `messageId` (a delete or an edit) the line
 * is withdrawn only when it speaks for that row; without one (a new message) it always is. Either
 * way the salon's revision moves, so a request in flight is refused when it lands.
 *
 * @returns whether a standing line was withdrawn.
 */
export function noteTailLiveChange(key: string, messageId?: string): boolean {
  salonRevisions.set(key, (salonRevisions.get(key) ?? 0) + 1);
  const line = lines.get(key);
  if (!line || (messageId !== undefined && line.messageId !== messageId)) return false;
  lines.delete(key);
  Log.d(
    'SALON_TAIL',
    `${key.slice(0, 16)} fetched line withdrawn: live change ${messageId ? 'of its row' : 'of the salon'}`
  );
  return true;
}

/**
 * Opens a request for `key`, or says why none is owed: a line stands, one is in flight, the stream is
 * down (nothing could prove the answer), or this stamp was already asked.
 *
 * @returns the ticket to land the answer with, or null.
 */
export function beginTailFetch(key: string): TailTicket | null {
  if (lines.has(key)) return null;
  if (inFlight.has(key)) return null;
  if (!tailStreamIsUp()) {
    Log.d(
      'SALON_TAIL',
      `${key.slice(0, 16)} not asked: the live stream is down, nothing could prove the answer`
    );
    return null;
  }
  const stamp = stampOf(key);
  if (askedAt.get(key) === stamp) return null;
  askedAt.set(key, stamp);
  inFlight.add(key);
  return { key, salonRevision: salonRevisions.get(key) ?? 0, streamCycle, session };
}

/**
 * Lands the answer of a request: the line is kept ONLY when nothing that could change it happened
 * since the request left. `null` (no line to show) just closes the request.
 *
 * @returns whether the line now stands.
 */
export function landTailLine(ticket: TailTicket, line: FetchedSalonLine | null): boolean {
  closeRequest(ticket);
  if (!line) return false;
  const current =
    ticket.session === session &&
    ticket.streamCycle === streamCycle &&
    ticket.salonRevision === (salonRevisions.get(ticket.key) ?? 0) &&
    tailStreamIsUp();
  if (!current) {
    Log.d(
      'SALON_TAIL',
      `${ticket.key.slice(0, 16)} answer dropped: the salon or the stream moved while it was on the wire`
    );
    return false;
  }
  lines.set(ticket.key, line);
  return true;
}

/** Closes a request that produced nothing (an error): no line, and the stamp stays asked. */
export function abandonTailFetch(ticket: TailTicket): void {
  closeRequest(ticket);
}

/** A stale answer (an older session) must not delete the marker of the request the new session owns. */
function closeRequest(ticket: TailTicket): void {
  if (ticket.session === session) inFlight.delete(ticket.key);
}

/**
 * A live frame of this salon ARRIVED (any kind, before it is opened): a request already on the wire
 * may predate it, so its answer is refused. The standing line is left alone: a frame that changes it
 * (a new message, an edit, one that cannot be opened) withdraws it through `noteTailLiveChange`.
 */
export function noteTailFrameArrival(key: string): void {
  salonRevisions.set(key, (salonRevisions.get(key) ?? 0) + 1);
}

let warnedStamp = '';
let suppressed = 0;
/**
 * Whether a failed fetch deserves its own warning: ONE per stream cycle and session, so a flaky link
 * does not repeat it per row. Later failures of the cycle are counted and reported by the next
 * first warning (`suppressed`).
 *
 * @returns `first` and the number of failures swallowed since the previous warning.
 */
export function noteTailFailure(): { first: boolean; suppressed: number } {
  const stamp = `${streamCycle}.${session}`;
  if (warnedStamp === stamp) {
    suppressed++;
    return { first: false, suppressed };
  }
  warnedStamp = stamp;
  const before = suppressed;
  suppressed = 0;
  return { first: true, suppressed: before };
}

/** Forgets everything: the session ended, an answer asked under it belongs to nobody now. */
export function resetTailLedger(): void {
  session++;
  lines.clear();
  salonRevisions.clear();
  askedAt.clear();
  inFlight.clear();
}
