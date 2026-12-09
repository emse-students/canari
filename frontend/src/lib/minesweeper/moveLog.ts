import type { TimedMove } from './replay';

/**
 * The compact move log: a ranked submit carries its whole game as ONE string.
 *
 * Why: the shared host's WAF (CrowdSec AppSec) refuses with a 403 any JSON body of more than 1000
 * leaves, and the array `[{type,x,y,t}, ...]` has four per move, so every game of 250 moves or more was
 * refused from 2026-12-09 (docs/wiki/infrastructure/request-body-ceiling.md).
 *
 * Grammar: `move ("," move)*`, `move = ("r" | "f") x "." y "." t` with `r` = reveal and `f` = flag,
 * each number a canonical decimal (no sign, no leading zero). `x`, `y` are 0-63 and `t` is the
 * milliseconds since the first dig, 0-7200000. This is the ONLY encoder; the only decoder is the
 * server's `apps/social-service/src/minesweeper/move-log.ts`, which holds the bounds. Example: a reveal
 * at (3, 4) at 0 ms then a flag at (5, 6) at 1500 ms is `r3.4.0,f5.6.1500`.
 */
export function encodeMoveLog(moves: ReadonlyArray<TimedMove>): string {
  console.debug('[minesweeper] encoding the move log', moves.length);
  const parts: string[] = [];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const [x, y, t] = [m.x, m.y, m.t].map((n) => {
      if (Number.isInteger(n) && n >= 0) return n;
      // The game only records whole, non-negative numbers; a value that is not one is an entry written
      // by something else. It is sent rounded so the win still reaches the server's own verdict, and said.
      console.warn('[minesweeper] move log holds a non-integer or negative value', { index: i, n });
      return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
    });
    const type = m.type;
    parts.push(`${type === 'reveal' ? 'r' : 'f'}${x}.${y}.${t}`);
  }
  return parts.join(',');
}
