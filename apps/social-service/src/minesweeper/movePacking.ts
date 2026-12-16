/**
 * THE MOVE LOG ON THE WIRE, client and server. A ranked win submits every dig and flag with its time; as
 * JSON that is ~42 bytes a move (20 KB for a typical game, 40 KB for a long one), and a body that size was
 * refused with a 403 by a filter in front of the service (2026-12-09) while the service never saw it. Packed
 * it is ~5 characters a move: a type bit and two 6-bit coordinates in two bytes, then the time since the
 * previous move as a zigzag varint (gaps are small, so usually one or two bytes), the whole in base64url.
 *
 * The file imports nothing (the engine is a different import path on each side), which is what lets the two
 * copies be byte-identical (`declared-duplicates.mjs`). Moves cannot be read as text by a filter, and the
 * server still validates every field it unpacks.
 */

/** One timed move, as the log carries it. */
export interface PackedMove {
  type: 'reveal' | 'flag';
  x: number;
  y: number;
  t: number;
}

/** Most moves one packed log may hold (the DTO's own cap for a plain log). */
export const MAX_PACKED_MOVES = 20_000;

/** Latest time a move may carry, as the DTO bounds it. */
const MAX_T_MS = 21_600_000;

/** Packs the log; the inverse of {@link unpackMoves}. Coordinates must be integers in 0..63. */
export function packMoves(moves: ReadonlyArray<PackedMove>): string {
  const bytes: number[] = [];
  let previous = 0;
  for (const m of moves) {
    const word = (m.type === 'flag' ? 1 << 12 : 0) | (m.x << 6) | m.y;
    bytes.push(word >> 8, word & 0xff);
    let zig = m.t - previous >= 0 ? (m.t - previous) * 2 : (previous - m.t) * 2 - 1;
    previous = m.t;
    while (zig >= 0x80) {
      bytes.push((zig % 0x80) | 0x80);
      zig = Math.floor(zig / 0x80);
    }
    bytes.push(zig);
  }
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Unpacks a log, or `null` when the text is not one this module wrote: bad alphabet, a truncated move, a
 * time outside 0..{@link MAX_T_MS}, more than {@link MAX_PACKED_MOVES} moves, or no move at all. Never throws,
 * so the server can answer 400 for what a client cannot produce.
 */
export function unpackMoves(packed: string): PackedMove[] | null {
  if (!/^[A-Za-z0-9_-]+$/.test(packed)) return null;
  let binary: string;
  try {
    binary = atob(packed.replace(/-/g, '+').replace(/_/g, '/'));
  } catch {
    return null;
  }
  const moves: PackedMove[] = [];
  let i = 0;
  let t = 0;
  while (i < binary.length) {
    if (i + 2 > binary.length || moves.length >= MAX_PACKED_MOVES) return null;
    const word = (binary.charCodeAt(i) << 8) | binary.charCodeAt(i + 1);
    i += 2;
    if (word >> 13 !== 0) return null;
    let zig = 0;
    let scale = 1;
    for (;;) {
      if (i >= binary.length || scale > 0x80 ** 4) return null;
      const b = binary.charCodeAt(i++);
      zig += (b & 0x7f) * scale;
      scale *= 0x80;
      if (b < 0x80) break;
    }
    t += zig % 2 === 0 ? zig / 2 : -(zig + 1) / 2;
    if (t < 0 || t > MAX_T_MS) return null;
    moves.push({
      type: word & (1 << 12) ? 'flag' : 'reveal',
      x: (word >> 6) & 63,
      y: word & 63,
      t,
    });
  }
  return moves.length > 0 ? moves : null;
}
