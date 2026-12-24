import { Logger } from '@nestjs/common';

const logger = new Logger('CanaquizOrdering');

/** FNV-1a over the text, 32 bits: a stable seed, the same on every node and every read. */
function seedOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32: a small seeded generator, so the shuffle is a pure function of the question. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * How an ordering question is SHOWN: `shown[p]` is the index, in the stored (correct) order, of the
 * item displayed at position `p`. A pure function of the items, so the phone, the projector, a reload
 * and the scorer all agree with no state to keep. Never the identity (the answer would be shown),
 * which a rotation by one fixes when the shuffle lands on it.
 */
export function shownOrder(items: readonly string[]): number[] {
  const n = items.length;
  const next = rng(seedOf(items.join('\u0001')));
  const shown = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [shown[i], shown[j]] = [shown[j], shown[i]];
  }
  if (shown.every((v, i) => v === i)) {
    logger.debug('[CANAQUIZ] shuffle landed on the answer, rotated by one');
    shown.push(shown.shift() as number);
  }
  return shown;
}

/**
 * Judges a player's order: `order[k]` is the DISPLAY position the player put at rank `k`. Returns the
 * normalised order and whether it is exactly the right one, or `null` when it is not a permutation of
 * the positions (a repeated, missing or out-of-range position, a wrong length, a non-integer).
 */
export function judgeOrder(
  items: readonly string[],
  raw: unknown
): { order: number[]; correct: boolean } | null {
  const n = items.length;
  if (!Array.isArray(raw) || raw.length !== n) return null;
  if (!raw.every((v) => Number.isInteger(v) && v >= 0 && v < n)) return null;
  if (new Set(raw as number[]).size !== n) return null;
  const shown = shownOrder(items);
  const order = raw as number[];
  return { order, correct: order.every((pos, rank) => shown[pos] === rank) };
}

/** The display positions in the RIGHT order: what a reveal shows (`correct[rank]` = position). */
export function correctPositions(items: readonly string[]): number[] {
  const shown = shownOrder(items);
  return items.map((_, rank) => shown.indexOf(rank));
}
