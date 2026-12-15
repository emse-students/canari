/**
 * THE TEXT OF THE SECRET ACHIEVEMENTS LIVES ON THE SERVER ONLY (owner decision of 2026-12-15, charter principle 7,
 * simplicity: `docs/wiki/decisions/2026-12-15/minesweeper-achievements-secret-text-lives-on-the-server.md`).
 *
 * A secret achievement keeps its name and its criterion out of the app bundle, where anyone could read them: the API
 * sends them (in the caller's locale) only once the achievement is EARNED. Data, not logic: replacing the catalogue
 * is replacing this table. A frontend test fails if an id or a text here ever reaches `frontend/messages` or the
 * client catalogue, and it reads this file as text: keep one `label:` and one `criterion:` per language.
 */

/** The two languages of the app. */
export type AchievementLocale = 'fr' | 'en';

/** What a client shows of an earned secret achievement. */
export interface AchievementText {
  label: string;
  criterion: string;
}

/** The text of every secret achievement, in both languages. */
export const SECRET_TEXTS: Record<string, Record<AchievementLocale, AchievementText>> = {
  kamikaze: {
    fr: {
      label: 'Kamikaze',
      criterion: 'Perdre une partie au tout premier coup possible',
    },
    en: {
      label: 'Kamikaze',
      criterion: 'Lose a game on the very first possible move',
    },
  },
  one_cell_left: {
    fr: {
      label: 'À un doigt',
      criterion: "Perdre une partie alors qu'il ne restait qu'une case sûre",
    },
    en: {
      label: 'One finger away',
      criterion: 'Lose a game with only one safe cell left',
    },
  },
  shadow: {
    fr: {
      label: "Plus vite que l'ombre",
      criterion: 'Gagner une partie classée en moins de 90 secondes',
    },
    en: {
      label: 'Faster than the shadow',
      criterion: 'Win a ranked game in under 90 seconds',
    },
  },
  insomniac: {
    fr: {
      label: 'Insomniaque',
      criterion: 'Gagner une partie classée entre 3 h et 5 h du matin, heure de Paris',
    },
    en: {
      label: 'Insomniac',
      criterion: 'Win a ranked game between 3 and 5 in the morning, Paris time',
    },
  },
};

/** The language to answer in, from an `Accept-Language` header: English when its first tag is English, else French. */
export function localeOf(acceptLanguage?: string | null): AchievementLocale {
  const first = (acceptLanguage ?? '').split(',')[0]?.trim().toLowerCase() ?? '';
  return first.startsWith('en') ? 'en' : 'fr';
}

/** The text of the secret achievement `id`, or null when it is not a secret one (it has none to send). */
export function secretText(id: string, locale: AchievementLocale): AchievementText | null {
  const text = SECRET_TEXTS[id]?.[locale];
  return text ?? null;
}

/**
 * Decorates what a win just unlocked for the answer of the submit: an unlocked SECRET one carries its name and
 * criterion in the caller's locale (it is earned now), every other one stays `{ id, tier }`.
 */
export function describeUnlocked<T extends { id: string }>(
  unlocked: readonly T[],
  locale: AchievementLocale
): Array<T & Partial<AchievementText>> {
  return unlocked.map((u) => ({ ...u, ...secretText(u.id, locale) }));
}
