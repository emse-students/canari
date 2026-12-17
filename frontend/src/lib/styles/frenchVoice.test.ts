/**
 * THE APP SAYS "TU" (lead decision 2026-11-30, restated by the owner 2026-12-17), AND THIS HOLDS IT.
 *
 * Canari's register is "tu", like the Mail screens, Sky, Le Cercle and MiConnect. About 550 older
 * strings still said "vous" and nothing reported a new one: a translator, or an agent copying the
 * nearest string, writes "vous" because the line above it did. This reads `messages/fr.json` and
 * fails on a "vous", "votre", "vos", "veuillez" in a value, EXCEPT:
 *
 *  - the legal texts, the privacy policy and the store texts, which keep their own formal voice
 *    (owner, 2026-12-17: not to be touched) - `legal_*` and `seo_legal*`, exempt for good;
 *  - the families listed in RATCHET, BY EXACT COUNT: they belong to a pull request in flight when
 *    the conversion was made. The count may only fall, and a family that reached zero fails until
 *    its line is deleted, so the list cannot go stale.
 *
 * "rendez-vous" is a noun, not the pronoun: a hyphen before the word is not a match.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const VOUS = /(?<![\w-])(?:vous|votre|vos|veuillez|vôtres?)(?![\w-])/i;

/** Key prefixes in the formal voice for good. */
const LEGAL = /^(?:legal_|seo_legal)/;

/** Families still to convert, with the exact number of strings left in each and why. */
const RATCHET: Record<string, { count: number; why: string }> = {
  form_: {
    count: 101,
    why: 'the forms pages are in a pull request of their own; convert with them (guests answer these)',
  },
  mail_: { count: 2, why: 'the mail screens are in a pull request of their own' },
  admin_: { count: 5, why: 'the admin pages are in a pull request of their own' },
};

const fr = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../../messages/fr.json'), 'utf8')
) as Record<string, unknown>;

/** The keys whose French value says "vous", split into the exempt and the rest. */
function vousKeys(): string[] {
  return Object.entries(fr)
    .filter(([key, value]) => typeof value === 'string' && VOUS.test(value) && !LEGAL.test(key))
    .map(([key]) => key);
}

describe('the French voice is "tu"', () => {
  it('knows a pronoun from a noun', () => {
    expect(VOUS.test('Vous avez déjà signalé ce post')).toBe(true);
    expect(VOUS.test('Entrez votre code')).toBe(true);
    expect(VOUS.test('Veuillez réessayer')).toBe(true);
    expect(VOUS.test('Salles et rendez-vous')).toBe(false);
    expect(VOUS.test('Tu as déjà signalé ce post')).toBe(false);
  });

  it('has no "vous" outside the legal texts and the listed families', () => {
    const outside = vousKeys().filter(
      (key) => !Object.keys(RATCHET).some((p) => key.startsWith(p))
    );
    expect(outside, 'say "tu" (te, toi, ton, ta, tes); a legal text is `legal_*`').toEqual([]);
  });

  it.each(Object.entries(RATCHET))('%s still holds exactly its listed strings', (prefix, entry) => {
    expect(vousKeys().filter((key) => key.startsWith(prefix)).length).toBe(entry.count);
    expect(entry.why.length).toBeGreaterThan(20);
  });
});
