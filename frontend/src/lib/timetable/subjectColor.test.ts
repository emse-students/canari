import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SUBJECT_PALETTE_SIZE, subjectColor, subjectKey, subjectSlot } from './subjectColor';

describe('the subject key', () => {
  it('collapses the session kinds and the teacher onto one subject', () => {
    const keys = [
      "Cours PROCEDES POUR L'ENERGIE - Anne Dupont",
      "Examen écrit PROCEDES POUR L'ENERGIE",
      "Conférence PROCEDES POUR L'ENERGIE - Paul Martin",
      "TD Procédés pour l'énergie - groupe B",
      "Tutorat de procedes pour l'energie",
    ].map(subjectKey);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toBe('procedes pour l energie');
  });

  it('strips stacked kinds, and keeps a title that is only a kind', () => {
    expect(subjectKey('TP TD Optique')).toBe('optique');
    expect(subjectKey('Examen')).toBe('examen');
  });

  it('does not strip a kind that is only the start of a word', () => {
    expect(subjectKey('Tpe de physique')).toBe('tpe de physique');
    expect(subjectKey('Courses et logistique')).toBe('courses et logistique');
  });
});

describe('the subject colour', () => {
  it('is the same for the same subject, whatever its kind', () => {
    expect(subjectColor('Cours Algebre - X')).toBe(subjectColor('TD ALGEBRE'));
    expect(subjectColor('Cours Algebre')).toBe(subjectColor('Cours Algebre'));
  });

  it('is a token of the palette', () => {
    expect(subjectColor('Thermodynamique')).toMatch(/^var\(--color-subject-[1-8]\)$/);
  });

  it('usually differs between subjects', () => {
    const subjects = [
      'Algebre',
      'Thermodynamique',
      'Mecanique des fluides',
      'Anglais',
      'Procedes pour l energie',
      'Electronique',
      'Chimie organique',
      'Gestion de projet',
    ];
    const slots = new Set(subjects.map((s) => subjectSlot(subjectKey(s))));
    expect(slots.size).toBeGreaterThanOrEqual(4);
    expect([...slots].every((s) => s >= 1 && s <= SUBJECT_PALETTE_SIZE)).toBe(true);
  });

  it('is pinned: a colour must not move between releases', () => {
    // Literal slots, written from the first release: a changed hash would move every colour.
    expect(
      ['algebre', 'procedes pour l energie', 'optique', 'anglais', 'mecanique des fluides'].map(
        (key) => subjectSlot(key)
      )
    ).toEqual([4, 6, 7, 5, 8]);
  });

  it('takes an override before the hash, and ignores one outside the palette', () => {
    const base = subjectSlot('algebre');
    const other = (base % SUBJECT_PALETTE_SIZE) + 1;
    expect(subjectSlot('algebre', { algebre: other })).toBe(other);
    expect(subjectColor('Cours Algebre', { algebre: other })).toBe(`var(--color-subject-${other})`);
    expect(subjectSlot('algebre', { algebre: 99 })).toBe(base);
  });
});

/**
 * THE TEXT ON A TINTED BLOCK STAYS READABLE: a block is 18 % of its subject colour over the surface
 * (`.tt-block` in TimetableTimeGrid), and the muted text on it must keep 4.5:1 in both themes. At the
 * 28 % the hover once used, light slots 1-6 and 8 fell to about 4.0:1. Read from `app.css`, so a new
 * slot or a changed value is measured, not remembered.
 */
describe('the subject tokens', () => {
  const css = readFileSync('src/app.css', 'utf8');
  const hexes = (name: string): string[] =>
    [...css.matchAll(new RegExp(`^\\s*--${name}:\\s*(#[0-9a-fA-F]{6})`, 'gm'))].map((x) => x[1]);
  const channels = (hex: string): number[] =>
    [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const luminance = (rgb: number[]): number => {
    const [r, g, b] = rgb.map((c) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: number[], b: number[]): number => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const tint = (slot: number[], surface: number[]): number[] =>
    slot.map((c, i) => Math.round(c * 0.18 + surface[i] * 0.82));

  it('defines one token per slot in each theme', () => {
    for (let n = 1; n <= SUBJECT_PALETTE_SIZE; n++) expect(hexes(`subject-${n}`)).toHaveLength(2);
  });

  it.each([
    ['light', 0],
    ['dark', 1],
  ])('keeps the muted text at 4.5:1 or more on every %s tint', (_theme, at) => {
    const surface = channels(hexes('cn-surface')[at]);
    const muted = channels(hexes('text-muted')[at]);
    for (let n = 1; n <= SUBJECT_PALETTE_SIZE; n++) {
      const slot = channels(hexes(`subject-${n}`)[at]);
      expect(ratio(muted, tint(slot, surface)), `slot ${n}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
