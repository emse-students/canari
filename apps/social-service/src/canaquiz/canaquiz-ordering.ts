import { randomInt } from 'node:crypto';
import { Logger } from '@nestjs/common';

const logger = new Logger('CanaquizOrdering');

/** A source of a uniform integer in `[0, max)`; the default is the OS's cryptographic one. */
export type RandomInt = (max: number) => number;

/**
 * Draws how an ordering question is SHOWN, once per game: `shown[p]` is the index, in the stored
 * (correct) order, of the item displayed at position `p`. Drawn from crypto randomness at game
 * creation and PERSISTED in the game's question snapshot, so nothing public (the items, this code)
 * lets a player recompute it. Never the identity (that would display the answer): a redraw, not a
 * rotation, so every other permutation stays equally likely. `rand` is injectable for the specs.
 */
export function drawShownOrder(n: number, rand: RandomInt = randomInt): number[] {
  if (n < 2) return Array.from({ length: n }, (_, i) => i);
  for (;;) {
    const shown = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const j = rand(i + 1);
      [shown[i], shown[j]] = [shown[j], shown[i]];
    }
    if (shown.some((v, i) => v !== i)) return shown;
    logger.debug('[CANAQUIZ] shuffle landed on the answer, drawn again');
  }
}

/**
 * The snapshot of a game's questions with the display order of every ordering question drawn and
 * stored in its config (`shown`). Other questions are returned as they are.
 */
export function withShownOrders<Q extends { kind: string; config: Record<string, unknown> }>(
  questions: readonly Q[],
  rand: RandomInt = randomInt
): Q[] {
  return questions.map((q) => {
    if (q.kind !== 'ordering') return q;
    const items = q.config.items as unknown[];
    return { ...q, config: { ...q.config, shown: drawShownOrder(items.length, rand) } };
  });
}

/**
 * The stored display order of an ordering question, checked to be a permutation of its items. A game
 * always carries one (drawn at creation), so a missing or malformed one is a defect and is thrown, never
 * papered over with a guessable default.
 */
export function shownOf(config: Record<string, unknown>): number[] {
  const items = config.items as unknown[];
  const shown = config.shown;
  const ok =
    Array.isArray(shown) &&
    shown.length === items.length &&
    shown.every((v) => Number.isInteger(v) && v >= 0 && v < items.length) &&
    new Set(shown as number[]).size === items.length;
  if (!ok) {
    logger.error('[CANAQUIZ] an ordering question has no valid stored display order');
    throw new Error('CanaQuiz ordering question without a stored display order');
  }
  return shown as number[];
}

/**
 * Judges a player's order: `order[k]` is the DISPLAY position the player put at rank `k`. Returns the
 * normalised order and whether it is exactly the right one, or `null` when it is not a permutation of
 * the positions (a repeated, missing or out-of-range position, a wrong length, a non-integer).
 */
export function judgeOrder(
  shown: readonly number[],
  raw: unknown
): { order: number[]; correct: boolean } | null {
  const n = shown.length;
  if (!Array.isArray(raw) || raw.length !== n) return null;
  if (!raw.every((v) => Number.isInteger(v) && v >= 0 && v < n)) return null;
  if (new Set(raw as number[]).size !== n) return null;
  const order = raw as number[];
  return { order, correct: order.every((pos, rank) => shown[pos] === rank) };
}

/** The display positions in the RIGHT order: what a reveal shows (`correct[rank]` = position). */
export function correctPositions(shown: readonly number[]): number[] {
  return shown.map((_, rank) => shown.indexOf(rank));
}
