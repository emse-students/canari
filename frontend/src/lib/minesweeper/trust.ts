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

/** A mouse press further than this from where the pointer last was, with no move between, was not carried there. */
const TELEPORT_PX = 4;

/** Teleported presses that make the game a script's: a mouse cannot arrive without a move event. */
export const TELEPORT_LIMIT = 3;

/** A press this close to the middle of its target (px, each axis) is a "dead centre" one. */
const CENTRE_PX = 1;

/** Dead-centre presses in a row that make the game a script's: a hand scatters over a 20 px cell. */
export const CENTRED_LIMIT = 8;

/** The largest target (px) whose middle means anything: a cell, never the whole board. */
const CENTRE_MAX_TARGET_PX = 80;

/** What the shape of a pointer event needs, so the rules stay pure and a test needs no DOM. */
export interface PointerShape {
  type: string;
  pointerType: string;
  x: number;
  y: number;
  /** The middle of the target the pointer hit, or null when the target is too large to mean anything. */
  centre: { x: number; y: number } | null;
}

export interface InputWitness {
  /** When the last TRUSTED input happened (`performance.now()`), or null before any. */
  lastAt: number | null;
  /** Digs made with no trusted input behind them. */
  unwitnessed: number;
  /** Where the last trusted mouse event was, or null before any. */
  lastPos: { x: number; y: number } | null;
  /** Mouse presses that arrived from elsewhere with no move event (a script's pointer jumping). */
  teleports: number;
  /** Consecutive mouse presses at the dead centre of their target. */
  centred: number;
}

export function createInputWitness(): InputWitness {
  return { lastAt: null, unwitnessed: 0, lastPos: null, teleports: 0, centred: 0 };
}

/**
 * Reads the shape of a TRUSTED mouse event: a real mouse reaches a cell through move events and lands
 * anywhere in it, while an automation driving the browser presses where it is told, with no move before
 * and the same spot every time. Touch has neither hover nor a pointer to carry, so it is never judged.
 */
export function noteShape(witness: InputWitness, trusted: boolean, p: PointerShape): void {
  if (!trusted || p.pointerType !== 'mouse') return;
  if (p.type === 'pointerdown') {
    const last = witness.lastPos;
    if (last !== null && Math.hypot(p.x - last.x, p.y - last.y) > TELEPORT_PX) witness.teleports++;
    const c = p.centre;
    const dead = c !== null && Math.abs(p.x - c.x) <= CENTRE_PX && Math.abs(p.y - c.y) <= CENTRE_PX;
    witness.centred = dead ? witness.centred + 1 : 0;
  }
  witness.lastPos = { x: p.x, y: p.y };
}

/** The shape of a pointer event, or null for any other event. */
export function pointerShape(e: Event): PointerShape | null {
  if (!e.type.startsWith('pointer')) return null;
  const p = e as PointerEvent;
  const t = e.target;
  let centre: PointerShape['centre'] = null;
  if (t instanceof Element) {
    const r = t.getBoundingClientRect();
    if (r.width > 0 && r.width <= CENTRE_MAX_TARGET_PX && r.height <= CENTRE_MAX_TARGET_PX)
      centre = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  return { type: e.type, pointerType: p.pointerType, x: p.clientX, y: p.clientY, centre };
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
  return (
    witness.unwitnessed >= UNTRUSTED_LIMIT ||
    witness.teleports >= TELEPORT_LIMIT ||
    witness.centred >= CENTRED_LIMIT
  );
}
