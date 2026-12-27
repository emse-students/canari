/**
 * THE APP SAYS "TU" (lead decision 2026-11-30, restated by the owner 2026-12-17), AND THIS HOLDS IT.
 *
 * Canari's register is "tu", like the Mail screens, Sky, Le Cercle and MiConnect. About 550 older
 * strings still said "vous" and nothing reported a new one: a translator, or an agent copying the
 * nearest string, writes "vous" because the line above it did. This reads EVERY string of
 * `messages/fr.json` - a plural variant (`match`) too, which an array-valued message hides from a
 * naive read - and fails on:
 *
 *  - the pronoun and its possessives (vous, votre, vos, veuillez);
 *  - a second person plural VERB, which the pronoun check cannot see because an imperative has none
 *    ("Réessayez", "choisissez-en", "vous" absent). Any word ending in -ez, plus faites, dites, êtes,
 *    except `NOT_A_VERB` below and a past participle after ont / sont / sauvegardes.
 *
 * EXEMPT FOR GOOD: `legal_*` and `seo_legal*` (the legal texts, the privacy policy and the store texts
 * keep their own formal voice, owner 2026-12-17), and the two pages a stranger meets: the public
 * forms an outside guest fills (`form_guest_*`, plus the explicit `GUEST_FACING` list) and
 * the VSS reporting pages (`vss_*`), which say "vous" (owner, 2026-12-18). There is NO count-based exemption: a family left to
 * convert later breaks the moment another pull request merges into the same file.
 *
 * The native strings follow the same rule (Android `values/strings.xml`, the iOS and notification
 * extension `fr.lproj` files, the Rust push texts): read by the last test of this file.
 *
 * A sentence TRULY addressed to several people is listed in `SEVERAL` by key, with the reason.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const PRONOUN =
  /(?<![\p{L}\p{N}_-])(?:vous(?:-mêmes?)?|votre|vos|veuillez|vôtres?)(?![\p{L}\p{N}_-])/iu;

/** A -ez word, or faites / dites / êtes, unless it follows ont / sont / sauvegardes (a participle). */
const PLURAL_VERB =
  /(?<![\p{L}-])(?:[\p{L}]+ez|(?<!(?:ont|sont|sauvegardes) )faites|dites|êtes)(?![\p{L}])/giu;

/** -ez words that are not a second person plural verb. */
const NOT_A_VERB = new Set(['chez', 'assez', 'nez', 'rez', 'lez']);

/** Legal and store texts: formal for good. */
const LEGAL = /^(?:legal_|seo_legal)/;

/**
 * Guest-facing keys outside the two families, listed one by one: organiser and admin keys that
 * merely MENTION a guest (`form_submitter_guest`, `form_option_conflict_public_guest_tier`...) are
 * read by members and stay tu. Each entry is a string the guest page itself draws.
 */
const GUEST_FACING = [
  'form_view_anonymous_notice$',
  'form_file_error_size_guest$',
  'form_file_error_guest_limit$',
  'form_file_error_guest_form_quota$',
  'form_file_error_guest_unavailable$',
  'form_file_hint_guest$',
];

/**
 * The pages a stranger meets say "vous" (owner, 2026-12-18): the public forms an outside guest
 * fills, and the VSS reporting pages. Matched by key family, so a new string lands in the right voice.
 */
const VOUS_PAGES = new RegExp(`^(?:vss_|form_guest_|${GUEST_FACING.join('|')})`);

/** Keys truly addressed to several people, with why. None today. */
const SEVERAL: Record<string, string> = {};

/** Every string of a message value, plural variants included, never the code in `declarations`. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .filter(([k]) => k !== 'declarations' && k !== 'selectors')
      .flatMap(([, v]) => strings(v));
  }
  return [];
}

/** The offences of one sentence: pronouns first, then plural verbs. */
function offences(text: string): string[] {
  const found: string[] = [];
  if (PRONOUN.test(text)) found.push('pronoun');
  for (const m of text.matchAll(PLURAL_VERB)) {
    if (NOT_A_VERB.has(m[0].toLowerCase())) continue;
    // "rendez-vous" is the noun, "rendez" before a hyphen and "vous" is not an imperative here.
    if (/^rendez$/i.test(m[0]) && text.slice(m.index + m[0].length).startsWith('-vous')) continue;
    found.push(m[0]);
  }
  return found;
}

/** The French values of the native resource files and the Rust push texts, by file. */
function nativeFrench(): Record<string, string[]> {
  const root = resolve(import.meta.dirname, '../../../src-tauri');
  const read = (rel: string): string => readFileSync(resolve(root, rel), 'utf8');
  const android = [
    ...read('gen/android/app/src/main/res/values/strings.xml').matchAll(
      /<string name="[^"]+"\s*>([\s\S]*?)<\/string>/g
    ),
  ].map((m) => m[1]);
  const apple = (rel: string): string[] =>
    [...read(rel).matchAll(/^"[^"]+"\s*=\s*"((?:[^"\\]|\\.)*)";/gm)].map((m) => m[1]);
  const rust = [...read('src/mobile/push_text.rs').matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].map(
    (m) => m[1]
  );
  return {
    'android strings.xml': android,
    'ios Localizable.strings': apple('gen/apple/canari_iOS/fr.lproj/Localizable.strings'),
    'ios InfoPlist.strings': apple('gen/apple/canari_iOS/fr.lproj/InfoPlist.strings'),
    'nse Localizable.strings': apple('gen/apple/canari_NSE/fr.lproj/Localizable.strings'),
    'push_text.rs': rust,
  };
}

const fr = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../../messages/fr.json'), 'utf8')
) as Record<string, unknown>;

describe('the French voice is "tu"', () => {
  it('knows a pronoun and a plural imperative from a noun', () => {
    expect(offences('Vous avez déjà signalé ce post')).toContain('pronoun');
    expect(offences('Entrez votre code')).toEqual(['pronoun', 'Entrez']);
    expect(offences('Réessayez dans un instant')).toEqual(['Réessayez']);
    expect(offences('Connecte-toi, puis choisissez-en un')).toEqual(['choisissez']);
    expect(offences('Salles et rendez-vous')).toEqual([]);
    expect(offences('Passé chez nous, assez, le nez')).toEqual([]);
    expect(offences('Défaites glorieuses ; les sauvegardes faites avant')).toEqual([]);
    expect(offences('Réessaie dans un instant, choisis-en un')).toEqual([]);
  });

  it('reads the plural variants of a message, not only its plain strings', () => {
    const plural = [{ match: { 'n=one': 'Réessayez', 'n=other': 'ok' }, declarations: ['x'] }];
    expect(strings(plural)).toEqual(['Réessayez', 'ok']);
  });

  it('exempts the guest forms and the VSS pages by key family, and nothing else', () => {
    expect(VOUS_PAGES.test('vss_privacy_title')).toBe(true);
    expect(VOUS_PAGES.test('form_guest_submit_failed')).toBe(true);
    expect(VOUS_PAGES.test('form_file_error_size_guest')).toBe(true);
    expect(VOUS_PAGES.test('form_view_anonymous_notice')).toBe(true);
    expect(VOUS_PAGES.test('form_list_title')).toBe(false);
    // Organiser and admin keys that only mention a guest stay tu.
    expect(VOUS_PAGES.test('form_submitter_guest')).toBe(false);
    expect(VOUS_PAGES.test('form_option_conflict_public_guest_tier')).toBe(false);
    expect(VOUS_PAGES.test('form_price_grid_guest_tier')).toBe(false);
    expect(VOUS_PAGES.test('form_refusal_guest_identity_missing')).toBe(false);
    expect(VOUS_PAGES.test('settings_title')).toBe(false);
  });

  it('has no "vous" and no plural verb outside the legal texts', () => {
    const bad: string[] = [];
    for (const [key, value] of Object.entries(fr)) {
      if (LEGAL.test(key) || VOUS_PAGES.test(key) || key in SEVERAL) continue;
      for (const text of strings(value)) {
        const o = offences(text);
        if (o.length > 0) bad.push(`${key}: ${o.join(', ')}`);
      }
    }
    expect(
      bad,
      'say "tu" (te, toi, ton, ta, tes) and the singular imperative; legal text is `legal_*`'
    ).toEqual([]);
  });

  it('says tu in the native strings too (Android, iOS, the extension, the Rust push texts)', () => {
    const files = nativeFrench();
    // A guard that read nothing would pass for ever.
    for (const [file, values] of Object.entries(files)) {
      expect(values.length, `${file} yielded no string`).toBeGreaterThan(5);
    }
    const bad: string[] = [];
    for (const [file, values] of Object.entries(files)) {
      for (const text of values) {
        const o = offences(text);
        if (o.length > 0) bad.push(`${file}: ${text} (${o.join(', ')})`);
      }
    }
    expect(bad, 'native strings say "tu" like the rest of the app').toEqual([]);
  });
});
