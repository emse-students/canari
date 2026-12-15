/**
 * THE ONE PACING HELPER OF EVERY TYPE-TO-SEARCH FIELD (owner, 2026-12-15: "a chaque lettre s'il y a
 * une ou deux secondes d'attente, histoire d'avoir fluidite sans faire 50 requetes").
 *
 * Two small pieces, kept apart on purpose:
 *
 * - {@link createPacer}: WHEN a request leaves. A pause in typing of {@link SERVER_PACE_MS} fires the
 *   last scheduled run; an explicit submit runs at once and cancels the pause. This is a USER-INPUT
 *   DEBOUNCE and nothing else: nothing is correct because of it, and nothing would be wrong without
 *   it except traffic (it paces a human, it never waits for a state).
 * - {@link createLatest}: WHICH answer is shown. Every request takes a ticket; an answer whose ticket
 *   is not the latest is dropped, so the order the network answers in never decides what is shown.
 *
 * A search that is purely local (no request) uses neither: it filters on every keystroke.
 */
import { Log } from '$lib/utils/Log';

/**
 * How long the typing must pause before the words are sent to a server. 400 ms: under the owner's
 * "one or two seconds" ceiling, and snappy enough that the list follows a typist; a typical burst
 * between two letters is 150-300 ms, so a word costs one request, not one per letter.
 */
export const SERVER_PACE_MS = 400;

/** The pause that fires a run once typing stops, and the explicit "now" that skips it. */
export interface Pacer {
  /** (Re)starts the pause: `run` leaves once {@link SERVER_PACE_MS} passes with no newer call. */
  schedule(run: () => void): void;
  /** Cancels any pause and runs `run` immediately (Enter, the phone's search key, a picked filter). */
  now(run: () => void): void;
  /** Cancels the pause without running (a new submit, the field emptied, the page left). */
  cancel(): void;
  /** Whether a run is waiting for the pause to end. */
  readonly pending: boolean;
}

/** Builds a pacer; `paceMs` is overridable for a test, never for a screen. */
export function createPacer(paceMs: number = SERVER_PACE_MS): Pacer {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return {
    schedule(run) {
      cancel();
      timer = setTimeout(() => {
        timer = null;
        Log.d('SEARCH', 'typing paused: the paced search leaves');
        run();
      }, paceMs);
    },
    now(run) {
      cancel();
      run();
    },
    cancel,
    get pending() {
      return timer !== null;
    },
  };
}

/** Tickets: the latest one wins, an older answer is dropped. */
export interface Latest {
  /** Takes the next ticket; every earlier one stops being current. */
  next(): number;
  /** Whether `ticket` is still the latest one asked for. */
  isCurrent(ticket: number): boolean;
  /** The latest ticket (0 before any request): what a follow-up request ("load more") binds itself to. */
  readonly current: number;
}

/** Builds a ticket counter for one search's requests. */
export function createLatest(): Latest {
  let last = 0;
  return {
    next: () => ++last,
    isCurrent: (ticket) => ticket === last,
    get current() {
      return last;
    },
  };
}
