/**
 * A DIG THAT NO HAND MADE (owner, 2026-12-03). A real press, click or key produces trusted events
 * (`event.isTrusted`), which only the browser can make: a script that calls the game's functions from the
 * console, or dispatches events of its own, produces none. A ranked dig that no trusted input of the last
 * moments came before is therefore not a hand's, and a handful of them in one game is a script at work.
 *
 * It is a deterrent, like the trap (`trap.ts`): the client's code is the cheater's to read, and a cheater who
 * patches it passes. It stops the script copied from a chat, which is the population that cheats today. It is
 * client-only on purpose: the server sees no events, only the log, which is what `cheat.ts` judges.
 */

/** A trusted input this recent is the hand behind the dig: a press, then the long-press timer firing. */
export const TRUST_WINDOW_MS = 1500;

/**
 * Digs without a trusted input behind them, in one game, that make the game a script's. Not one: the first
 * dig of a game waits for its challenge to come back, which can outlast the window on a slow network.
 */
export const UNTRUSTED_LIMIT = 3;

/** The events that are a hand's: a pointer (mouse, pen, finger), a click, a context menu or a key. */
export const INPUT_EVENTS = [
  'pointerdown',
  'pointermove',
  'pointerup',
  'pointercancel',
  'click',
  'contextmenu',
  'keydown',
] as const;

export interface InputWitness {
  /** When the last TRUSTED input happened (`performance.now()`), or null before any. */
  lastAt: number | null;
  /** Digs made with no trusted input behind them. */
  unwitnessed: number;
}

export function createInputWitness(): InputWitness {
  return { lastAt: null, unwitnessed: 0 };
}

/** Whether the browser itself made this event. The one place that asks, so a test can say yes for its synthetic ones. */
export function isTrustedEvent(event: Event): boolean {
  return event.isTrusted;
}

/** Remembers a trusted input; an event a script made is ignored. */
export function noteInput(witness: InputWitness, trusted: boolean, now: number): void {
  if (trusted) witness.lastAt = now;
}

/** Counts a dig as witnessed or not: called as the dig is made, before it is applied. */
export function witnessDig(witness: InputWitness, now: number): void {
  if (witness.lastAt === null || now - witness.lastAt > TRUST_WINDOW_MS) witness.unwitnessed++;
}

/** Whether this game's digs are a script's rather than a hand's. */
export function scriptedInput(witness: InputWitness): boolean {
  return witness.unwitnessed >= UNTRUSTED_LIMIT;
}
