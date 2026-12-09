import { describe, expect, it, vi } from 'vitest';
import { encodeMoveLog } from './moveLog';
import type { TimedMove } from './replay';

describe('encodeMoveLog', () => {
  it('writes one token per move, comma-joined, in the documented grammar', () => {
    const moves: TimedMove[] = [
      { type: 'reveal', x: 3, y: 4, t: 0 },
      { type: 'flag', x: 5, y: 6, t: 1500 },
      { type: 'reveal', x: 63, y: 0, t: 7_200_000 },
    ];
    expect(encodeMoveLog(moves)).toBe('r3.4.0,f5.6.1500,r63.0.7200000');
  });

  it('a long game stays one string, whatever its length', () => {
    const moves: TimedMove[] = Array.from({ length: 20_000 }, (_, i) => ({
      type: i % 2 ? 'flag' : 'reveal',
      x: i % 64,
      y: (i * 7) % 64,
      t: i,
    }));
    const log = encodeMoveLog(moves);
    expect(typeof log).toBe('string');
    expect(log.split(',')).toHaveLength(20_000);
  });

  it('an empty log is the empty string (the server refuses it as it refused []) ', () => {
    expect(encodeMoveLog([])).toBe('');
  });

  it('rounds a non-integer value and says so, rather than losing the win', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(encodeMoveLog([{ type: 'reveal', x: 1, y: 2, t: 10.6 }])).toBe('r1.2.11');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
