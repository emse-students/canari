/**
 * THE NAME AND THE PICTURE OF THE SECRET ACHIEVEMENTS LIVE ON THE SERVER ONLY (owner decisions of 2026-12-15 and
 * 2026-12-16, charter principle 7, simplicity: `docs/wiki/decisions/2026-12-16/`).
 *
 * A secret achievement keeps its name and its art out of the app bundle, where anyone could read them: the API sends
 * them (the name in the caller's locale) only once the achievement is EARNED, and never its condition (the owner
 * chose, 2026-12-16, that an earned secret shows its image and its name only). Data, not logic: replacing the
 * catalogue is replacing this table. A frontend test fails if an id, a name or a picture here ever reaches
 * `frontend/messages` or the client sources, and it reads this file as text: keep one `label:` per language.
 */
import { SECRET_ART } from './minesweeper.achievements.art';

/** The two languages of the app. */
export type AchievementLocale = 'fr' | 'en';

/** What a client shows of an earned secret achievement. */
export interface AchievementText {
  label: string;
  /** The SVG markup of its badge, coloured by the app's `--color-ach-*` tokens. */
  art: string;
}

/** The name of every secret achievement, in both languages. */
const SECRET_TEXTS: Record<string, Record<AchievementLocale, { label: string }>> = {
  ban: {
    fr: { label: 'Enjoy ton ban' },
    en: { label: 'Enjoy your ban' },
  },
  paris: {
    fr: { label: "Il est 5 heures, Paris s'éveille" },
    en: { label: "Five o'clock, Paris is waking up" },
  },
  chief: {
    fr: { label: 'La zone est dégagée, chef !' },
    en: { label: 'The area is clear, boss!' },
  },
  midi: {
    fr: { label: 'Le Pic du Midi' },
    en: { label: 'Le Pic du Midi' },
  },
  super8: {
    fr: { label: 'Super 8' },
    en: { label: 'Super 8' },
  },
  og: {
    fr: { label: 'OG' },
    en: { label: 'OG' },
  },
  tchao: {
    fr: { label: 'Tchao Pantin' },
    en: { label: 'Tchao Pantin' },
  },
  lounes: {
    fr: { label: 'À la mémoire de Lounès' },
    en: { label: 'In memory of Lounès' },
  },
  trap: {
    fr: { label: 'Bah alors ?' },
    en: { label: 'Well, well?' },
  },
};

/** The language to answer in, from an `Accept-Language` header: English when its first tag is English, else French. */
export function localeOf(acceptLanguage?: string | null): AchievementLocale {
  const first = (acceptLanguage ?? '').split(',')[0]?.trim().toLowerCase() ?? '';
  return first.startsWith('en') ? 'en' : 'fr';
}

/** The name and the art of the secret achievement `id`, or null when it is not a secret one (it has none to send). */
export function secretText(id: string, locale: AchievementLocale): AchievementText | null {
  const text = SECRET_TEXTS[id]?.[locale];
  const art = SECRET_ART[id];
  return text && art ? { label: text.label, art } : null;
}

/**
 * Decorates what a win just unlocked for the answer of the submit: an unlocked SECRET one carries its name and art in
 * the caller's locale (it is earned now), every other one stays `{ id, tier }`.
 */
export function describeUnlocked<T extends { id: string }>(
  unlocked: readonly T[],
  locale: AchievementLocale
): Array<T & Partial<AchievementText>> {
  return unlocked.map((u) => ({ ...u, ...secretText(u.id, locale) }));
}
