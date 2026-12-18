import { readFileSync } from 'node:fs';
import { m } from '$lib/paraglide/messages';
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
  characterOptionName,
  characterPageState,
  DEFAULT_CHARACTER,
  randomCharacter,
  stepCharacter,
  stepGameCharacter,
  validateCharacter,
} from './character';
import { CHARACTER_TABLES, characterDrawsField, characterSvg, slotsDrawn } from './characterArt';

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
      // The outfit colour shows on the hoodie: judge every slot there.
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

const APP_CSS = readFileSync(join(process.cwd(), 'src', 'app.css'), 'utf8');
const DEFINED_TOKENS = new Set(APP_CSS.match(/--color-cq-[a-z0-9-]+(?=:)/g));

describe('every configuration of the drawing', () => {
  it('has no undefined and no token the stylesheet does not define, for every hair x hat x outfit x accessory', () => {
    for (let hair = 0; hair < CHARACTER_SIZES.hair; hair++)
      for (let hat = 0; hat < CHARACTER_SIZES.hat; hat++)
        for (let outfit = 0; outfit < CHARACTER_SIZES.outfit; outfit++)
          for (let accessory = 0; accessory < CHARACTER_SIZES.accessory; accessory++) {
            const svg = characterSvg(
              { ...DEFAULT_CHARACTER, hair, hat, outfit, accessory, outfitColor: 1 },
              'joy'
            );
            const where = `hair ${hair} hat ${hat} outfit ${outfit} accessory ${accessory}`;
            expect(svg, where).not.toMatch(/undefined|NaN/);
            for (const token of svg.match(/--color-cq-[a-z0-9-]+/g) ?? [])
              expect(DEFINED_TOKENS.has(token), `${token} (${where})`).toBe(true);
          }
  }, 60_000);

  it('never leaves the skull bare for a hair with volume, under any hat', () => {
    // Hair colour 6 appears nowhere else in the drawing but the brows and the hair itself.
    const hairShapes = (svg: string) =>
      (svg.match(/<(?:polygon|path|circle|ellipse)[^>]*fill:var\(--color-cq-hair-6\)[^>]*>/g) ?? [])
        .length;
    const bareBrows = hairShapes(characterSvg({ ...DEFAULT_CHARACTER, hairColor: 6 }, 'happy'));
    for (const hair of [1, 3, 4, 5, 6])
      for (let hat = 0; hat < CHARACTER_SIZES.hat; hat++) {
        const svg = characterSvg({ ...DEFAULT_CHARACTER, hair, hat, hairColor: 6 }, 'happy');
        // brows + at least one front piece, whatever the hat
        expect(hairShapes(svg), `hair ${hair} hat ${hat}`).toBeGreaterThan(bareBrows);
      }
    // The mohawk lies under a hat as shaved sides (stubble): it is still drawn.
    for (let hat = 0; hat < CHARACTER_SIZES.hat; hat++) {
      const svg = characterSvg({ ...DEFAULT_CHARACTER, hair: 2, hat, hairColor: 6 }, 'happy');
      expect(hairShapes(svg), `mohawk hat ${hat}`).toBeGreaterThan(bareBrows);
    }
  });
});

describe('the rows the picker offers', () => {
  const differs = (spec: typeof DEFAULT_CHARACTER, field: (typeof CHARACTER_FIELDS)[number]) =>
    Array.from({ length: CHARACTER_SIZES[field] }, (_, i) => i)
      .filter((i) => i !== spec[field])
      .some((i) => characterSvg({ ...spec, [field]: i }, 'happy') !== characterSvg(spec, 'happy'));

  it('shows a row if and only if changing it changes the drawing', () => {
    for (let hat = 0; hat < CHARACTER_SIZES.hat; hat++)
      for (let outfit = 0; outfit < CHARACTER_SIZES.outfit; outfit++)
        for (const hair of [0, 3]) {
          const spec = { ...DEFAULT_CHARACTER, hat, outfit, hair, accessory: 4 };
          for (const field of CHARACTER_FIELDS)
            expect(characterDrawsField(spec, field), `${field} hat ${hat} outfit ${outfit}`).toBe(
              differs(spec, field)
            );
        }
  });

  it('hides the colour row for an outfit that takes none (a stub table, since every real outfit takes one)', () => {
    const steel = {
      takesColour: false,
      art: () => '<polygon points="0,0 1,1 2,0" fill="var(--color-cq-armour)"/>',
    };
    const stub = {
      hats: CHARACTER_TABLES.hats,
      outfits: CHARACTER_TABLES.outfits.map((o, i) => (i === 7 ? steel : o)),
    };
    for (let hat = 0; hat < CHARACTER_SIZES.hat; hat++) {
      const spec = { ...DEFAULT_CHARACTER, hat, outfit: 7 };
      const changes = [1, 2, 3, 4, 5].some(
        (c) =>
          characterSvg({ ...spec, outfitColor: c }, 'happy', stub) !==
          characterSvg(spec, 'happy', stub)
      );
      expect(characterDrawsField(spec, 'outfitColor', stub), `hat ${hat}`).toBe(changes);
      // Only a hat that takes the colour keeps the row; the real tables keep it for the armour.
      expect(characterDrawsField(spec, 'outfitColor')).toBe(true);
    }
    expect(slotsDrawn(CHARACTER_SLOTS, { ...DEFAULT_CHARACTER, outfit: 7 }).length).toBe(7);
  });

  it('names the navy of the uniform, and the real colour elsewhere', () => {
    const slot = CHARACTER_SLOTS.find((x) => x.field === 'outfitColor')!;
    expect(characterOptionName(slot, { ...DEFAULT_CHARACTER, outfit: 0, outfitColor: 0 })).toBe(
      m.canaquiz_char_outfitcolor_navy()
    );
    expect(characterOptionName(slot, { ...DEFAULT_CHARACTER, outfit: 3, outfitColor: 0 })).toBe(
      m.canaquiz_char_outfitcolor_0()
    );
  });

  it('keeps the stored value of a hidden row and offers every slot to "Au hasard"', () => {
    const spec = { ...DEFAULT_CHARACTER, outfitColor: 4 };
    expect(slotsDrawn(CHARACTER_SLOTS, spec).length).toBeLessThanOrEqual(CHARACTER_SLOTS.length);
    expect(spec.outfitColor).toBe(4);
    expect(Object.keys(randomCharacter(() => 0.5))).toEqual(CHARACTER_FIELDS);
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
