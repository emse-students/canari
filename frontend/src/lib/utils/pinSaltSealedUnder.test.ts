/**
 * THE GATE TELLS "RESET ELSEWHERE" FROM "CHANGED ELSEWHERE" BY THE SALT THE STATE WAS SEALED UNDER
 * (owner, 2026-12-02): a different salt is a reset, the same one a change, none recorded unknown.
 */
import { describe, it, expect } from 'vitest';
import {
  notePinSaltSealedUnder,
  readPinSaltSealedUnder,
  sealedStateCause,
} from './pinSaltSealedUnder';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  };
}

describe('pinSaltSealedUnder', () => {
  it('reads back what was noted, per account', () => {
    const storage = memoryStorage();
    expect(readPinSaltSealedUnder(storage, 'alice')).toBeNull();
    notePinSaltSealedUnder(storage, 'alice', 'fp-a');
    expect(readPinSaltSealedUnder(storage, 'alice')).toBe('fp-a');
    expect(readPinSaltSealedUnder(storage, 'bob')).toBeNull();
  });

  it('a different salt is a reset, the same one a change, none recorded unknown', () => {
    expect(sealedStateCause('fp-old', 'fp-new')).toBe('reset_elsewhere');
    expect(sealedStateCause('fp-same', 'fp-same')).toBe('changed_elsewhere');
    expect(sealedStateCause(null, 'fp-new')).toBe('unknown');
  });
});
