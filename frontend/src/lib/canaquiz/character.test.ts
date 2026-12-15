import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/Log', () => ({
  Log: { d: vi.fn(), i: vi.fn(), w: vi.fn(), e: vi.fn() },
}));

import {
  CANAQUIZ_CHARACTER_INVALID,
  CHARACTER_FIELDS,
  CHARACTER_MOODS,
  CHARACTER_SIZES,
  CHARACTER_SLOTS,
  GAME_SLOTS,
  characterPageState,
  DEFAULT_CHARACTER,
  randomCharacter,
  stepCharacter,
  stepGameCharacter,
  validateCharacter,
} from './character';
import { characterSvg } from './characterArt';

const contractDir = join(process.cwd(), '..', 'libs', 'contracts');
const CONTRACT = JSON.parse(readFileSync(join(contractDir, 'canaquiz-character.json'), 'utf8'));
const CASES = JSON.parse(readFileSync(join(contractDir, 'canaquiz-character.cases.json'), 'utf8'))
  .cases as {
  name: string;
  spec: unknown;
  ok?: boolean;
  reason?: string;
  field?: string | null;
}[];

describe('the character contract', () => {
  it('equals libs/contracts/canaquiz-character.json, the server reads the same file', () => {
    expect(CHARACTER_SIZES).toEqual(CONTRACT.sizes);
    expect([...CHARACTER_FIELDS]).toEqual(CONTRACT.fields);
    expect([...CHARACTER_MOODS]).toEqual(CONTRACT.moods);
    expect(CANAQUIZ_CHARACTER_INVALID).toBe(CONTRACT.codes.invalid);
  });

  it.each(CASES)('judges "$name" as the server does', (c) => {
    const result = validateCharacter(c.spec);
    if (c.ok) {
      expect(result.ok).toBe(true);
    } else {
      expect(result).toEqual({ ok: false, refusal: { reason: c.reason, field: c.field } });
    }
  });

  it('has a name for every option of every slot, no more', () => {
    for (const slot of CHARACTER_SLOTS) {
      expect(slot.names).toHaveLength(CHARACTER_SIZES[slot.field]);
      for (const name of slot.names) expect(name().length).toBeGreaterThan(0);
    }
  });
});

describe('choosing a character', () => {
  it('draws an in-range spec from any random source', () => {
    for (const rng of [() => 0, () => 0.999999, () => 0.5]) {
      expect(validateCharacter(randomCharacter(rng)).ok).toBe(true);
    }
  });

  it('wraps at both ends and leaves the other slots alone', () => {
    const last = { ...DEFAULT_CHARACTER, hat: CHARACTER_SIZES.hat - 1 };
    expect(stepCharacter(last, 'hat', 1)).toEqual({ ...last, hat: 0 });
    expect(stepCharacter(DEFAULT_CHARACTER, 'hat', -1).hat).toBe(CHARACTER_SIZES.hat - 1);
  });
});

describe('the game picker', () => {
  it('has exactly six rows, none for the outfit colour', () => {
    expect(GAME_SLOTS.map((slot) => slot.field)).toEqual([
      'skin',
      'hair',
      'hairColor',
      'hat',
      'outfit',
      'accessory',
    ]);
  });

  it('draws a new outfit colour when the outfit changes, and only then', () => {
    const start = { ...DEFAULT_CHARACTER, outfit: 0, outfitColor: 0 };
    const rng = () => 0.99;
    const outfit = stepGameCharacter(start, 'outfit', 1, rng);
    expect(outfit.outfit).toBe(1);
    expect(outfit.outfitColor).toBe(CHARACTER_SIZES.outfitColor - 1);
    expect(stepGameCharacter(start, 'hat', 1, rng).outfitColor).toBe(0);
  });
});

describe('drawing a character', () => {
  it('draws every option of every slot in every mood without throwing, and no raw hex', () => {
    for (const field of CHARACTER_FIELDS) {
      for (let i = 0; i < CHARACTER_SIZES[field]; i++) {
        for (const mood of CHARACTER_MOODS) {
          const svg = characterSvg({ ...DEFAULT_CHARACTER, [field]: i }, mood);
          expect(svg.startsWith('<svg')).toBe(true);
          expect(svg).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        }
      }
    }
  });

  it('draws two different options of a slot differently', () => {
    for (const field of CHARACTER_FIELDS) {
      // Only outfit 3 takes the outfit colour, as in the validated mock-up: judge it there.
      const base = { ...DEFAULT_CHARACTER, outfit: 3 };
      const a = characterSvg({ ...base, [field]: 0 }, 'happy');
      const b = characterSvg({ ...base, [field]: 1 }, 'happy');
      expect(a, field).not.toBe(b);
    }
  });

  it('draws the default for a spec it cannot draw instead of throwing', () => {
    const stale = { ...DEFAULT_CHARACTER, hat: 99 };
    expect(characterSvg(stale, 'happy')).toBe(characterSvg(DEFAULT_CHARACTER, 'happy'));
  });
});

describe('characterPageState', () => {
  it('maps the probe answer to open or unavailable', async () => {
    expect(await characterPageState(async () => true)).toBe('open');
    expect(await characterPageState(async () => false)).toBe('unavailable');
  });

  it('is failed, never open, when the probe cannot answer', async () => {
    const down = async () => {
      throw new Error('503');
    };
    expect(await characterPageState(down)).toBe('failed');
  });
});
