import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));

import { Log } from '$lib/utils/Log';
import { DEFAULT_CHARACTER } from './character';
import { characterFor } from './gameCharacters';

describe('characterFor', () => {
  it('uses the validated spec the server sent', () => {
    const spec = { ...DEFAULT_CHARACTER, skin: 1 };
    expect(characterFor({ p1: spec }, 'p1')).toEqual(spec);
  });

  it('draws the same character from the id for a guest, on every screen', () => {
    expect(characterFor({}, 'guest-7')).toEqual(characterFor(undefined, 'guest-7'));
    expect(characterFor({}, 'guest-7')).not.toEqual(characterFor({}, 'guest-8'));
  });

  it('logs and falls back when the spec cannot be drawn', () => {
    const out = characterFor({ p1: { skin: 999 } }, 'p1');
    expect(out).toEqual(characterFor({}, 'p1'));
    expect(Log.w).toHaveBeenCalled();
  });
});
