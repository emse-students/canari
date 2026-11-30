/**
 * A WON RANKED GAME IS DURABLE UNTIL THE SERVER ANSWERS ITS SUBMIT.
 *
 * The win used to live only in the page: one `fetch` fired on the winning move, and a transport
 * failure, a backgrounded app or a page left right after the win lost it for good - the challenge
 * stays `open` on the server, which cannot tell a player who quit from one whose submit never landed.
 * So the log is written HERE, per account, BEFORE it is sent, and removed only once an ANSWER came:
 *
 *  - an accepted submit (2xx) - including the server's idempotent answer to a re-submit whose first
 *    answer was lost;
 *  - a TERMINAL refusal (a 4xx that is a verdict about this submit: replay failed, expired, not found,
 *    banned...). Classified by the TYPE the throw carries ({@link isTerminalRefusal}), never by prose.
 *
 * Anything else is no answer (offline, a 5xx, a 401/408/429, a page of the edge's own) and the entry
 * stays for the next trigger: the page mounting, the browser's `online`, the app's foreground.
 *
 * A WIN IS NEVER LOST TO A CLOCK (owner, 2026-11-30): the server verifies a log by replay and timings
 * whenever it arrives - after the 2 h window, or after a later start labelled its challenge expired -
 * so this entry only ever leaves on an answer.
 *
 * Per account, in `localStorage` like every per-account record (`accountLocalKeys.ts`).
 */
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { submitMinesweeperChallenge, type MinesweeperSubmitResponse } from './api';
import type { TimedMove } from './replay';

/** One won game whose submit has not been answered. */
export interface PendingSubmit {
  challengeId: string;
  moves: TimedMove[];
  claimedDurationMs: number;
}

/** What delivering one pending submit came to. */
export type DeliveryOutcome =
  | { kind: 'accepted'; result: MinesweeperSubmitResponse }
  /** The server answered with a verdict: the entry is cleared. */
  | { kind: 'refused'; status: number; error: ApiRefusalError }
  /** No answer: the entry stays, for the next trigger. */
  | { kind: 'unanswered'; error: unknown };

/** Sends one entry; the real one is {@link submitMinesweeperChallenge}. */
export type SubmitFn = (entry: PendingSubmit) => Promise<MinesweeperSubmitResponse>;

const sendEntry: SubmitFn = (e) =>
  submitMinesweeperChallenge(e.challengeId, e.moves, e.claimedDurationMs);

/** Statuses that are about the REQUEST, not a verdict on the submit: asked again later. */
const RETRYABLE_4XX = new Set([401, 408, 425, 429]);

/**
 * Whether `error` is the server's final word on a submit. A 4xx from the app other than the
 * transient ones is; a 5xx, a non-app answer (the edge's own page), or no status at all is not.
 * The status is the type: no message is read.
 */
export function isTerminalRefusal(error: unknown): error is ApiRefusalError {
  return (
    error instanceof ApiRefusalError &&
    error.origin === 'gateway' &&
    error.status >= 400 &&
    error.status < 500 &&
    !RETRYABLE_4XX.has(error.status)
  );
}

function isPending(v: unknown): v is PendingSubmit {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.challengeId === 'string' &&
    Array.isArray(e.moves) &&
    typeof e.claimedDurationMs === 'number'
  );
}

function read(userId: string): PendingSubmit[] {
  let raw: string | null;
  try {
    raw = localStorage.getItem(ACCOUNT_KEY.minesweeperPendingSubmits(userId));
  } catch (e) {
    console.error(`[minesweeper] pending submits unreadable, none resent: ${String(e)}`);
    return [];
  }
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isPending) : [];
  } catch (e) {
    console.error(`[minesweeper] pending submits corrupt, dropped: ${String(e)}`);
    return [];
  }
}

function write(userId: string, entries: PendingSubmit[]): void {
  try {
    const key = ACCOUNT_KEY.minesweeperPendingSubmits(userId);
    if (entries.length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(entries));
  } catch (e) {
    // The win is still sent from memory this once; what is lost is only the durable copy.
    console.error(`[minesweeper] pending submits not stored, the win is not durable: ${String(e)}`);
  }
}

/** The entries `userId` still owes the server an answer for. */
export function pendingSubmits(userId: string): PendingSubmit[] {
  return read(userId);
}

/** Keeps a won game BEFORE it is sent; a second keep of the same challenge replaces the first. */
export function keepPendingSubmit(userId: string, entry: PendingSubmit): void {
  console.debug('[minesweeper] pending submit kept', {
    challengeId: entry.challengeId,
    moveCount: entry.moves.length,
  });
  write(userId, [...read(userId).filter((e) => e.challengeId !== entry.challengeId), entry]);
}

function clearPendingSubmit(userId: string, challengeId: string, why: string): void {
  console.debug('[minesweeper] pending submit cleared', { challengeId, why });
  write(
    userId,
    read(userId).filter((e) => e.challengeId !== challengeId)
  );
}

/** One delivery that came to a conclusion, as {@link onPendingSettled} listeners hear it. */
export interface SettledSubmit {
  userId: string;
  challengeId: string;
  outcome: DeliveryOutcome;
  /** False when the live game of this page asked for it and shows the outcome itself. */
  announce: boolean;
}

const settledListeners = new Set<(s: SettledSubmit) => void>();

/** Hears every delivery that settles (accepted, refused or unanswered); returns the unsubscribe. */
export function onPendingSettled(listener: (s: SettledSubmit) => void): () => void {
  settledListeners.add(listener);
  return () => settledListeners.delete(listener);
}

/** The delivery in flight per `userId:challengeId`: a live submit and a resend never overlap. */
const inFlight = new Map<string, Promise<DeliveryOutcome | null>>();

/**
 * Sends the kept entry of `challengeId` and settles it by what the server said. Resolves `null` when
 * no such entry is kept (already settled). Never throws.
 */
export function deliverPendingSubmit(
  userId: string,
  challengeId: string,
  { send = sendEntry, announce = false }: { send?: SubmitFn; announce?: boolean } = {}
): Promise<DeliveryOutcome | null> {
  const scope = `${userId}:${challengeId}`;
  const running = inFlight.get(scope);
  if (running) return running;
  const run = (async (): Promise<DeliveryOutcome | null> => {
    const entry = read(userId).find((e) => e.challengeId === challengeId);
    if (!entry) return null;
    try {
      const result = await send(entry);
      clearPendingSubmit(userId, challengeId, 'accepted');
      return { kind: 'accepted', result };
    } catch (error) {
      if (isTerminalRefusal(error)) {
        clearPendingSubmit(userId, challengeId, `refused ${error.status}`);
        return { kind: 'refused', status: error.status, error };
      }
      console.debug('[minesweeper] pending submit unanswered, kept for the next trigger', {
        challengeId,
        error,
      });
      return { kind: 'unanswered', error };
    }
  })()
    .then((outcome) => {
      if (outcome) {
        for (const listener of settledListeners) {
          try {
            listener({ userId, challengeId, outcome, announce });
          } catch (e) {
            console.error('[minesweeper] a settled-submit listener threw', e);
          }
        }
      }
      return outcome;
    })
    .finally(() => inFlight.delete(scope));
  inFlight.set(scope, run);
  return run;
}

/**
 * One pass over everything `userId` owes: each entry is delivered once, sequentially, and the
 * outcomes are returned for the caller to tell the player about.
 */
export async function flushPendingSubmits(
  userId: string,
  send?: SubmitFn
): Promise<Array<{ challengeId: string; outcome: DeliveryOutcome }>> {
  const owed = read(userId);
  if (owed.length > 0) console.debug('[minesweeper] resending pending submits', owed.length);
  const done: Array<{ challengeId: string; outcome: DeliveryOutcome }> = [];
  for (const { challengeId } of owed) {
    const outcome = await deliverPendingSubmit(userId, challengeId, { send, announce: true });
    if (outcome) done.push({ challengeId, outcome });
  }
  return done;
}
