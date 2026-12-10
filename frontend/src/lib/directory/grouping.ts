/**
 * THE DIRECTORY'S A-Z SECTIONS: which letter a person files under, how a list of people becomes
 * letter sections, and which letters the side bar may jump to.
 *
 * The server sends pages in A-Z order (`sort=name`, accent- and case-insensitive: the same
 * normalisation as {@link letterOf}), but the grouping here never DEPENDS on that order: a section is
 * keyed by its letter and the sections are put in alphabet order, so a page appended later joins the
 * section it belongs to. Kept out of the page so the rules are tested without a DOM.
 */

/** The letters of the side bar, in order. */
export const ALPHABET: readonly string[] = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

/** The section of every name that does not start with a letter A-Z (a digit, a symbol, no name). */
export const OTHER_LETTER = '#';

/**
 * The section a name files under: its first letter, upper-cased and stripped of accents ("Émile" is
 * an E), or {@link OTHER_LETTER} for anything else.
 */
export function letterOf(name: string | null | undefined): string {
  const first = (name ?? '').trim().normalize('NFD').replace(/[̀-ͯ]/g, '').charAt(0).toUpperCase();
  return first >= 'A' && first <= 'Z' && first.length === 1 ? first : OTHER_LETTER;
}

/** One letter section: its letter and the people under it, in the order they were given. */
export interface LetterGroup<T> {
  letter: string;
  items: T[];
}

/** Sections in alphabet order, {@link OTHER_LETTER} last; an empty section is never made. */
export function groupByLetter<T>(
  items: readonly T[],
  nameOf: (item: T) => string | null | undefined
): LetterGroup<T>[] {
  const byLetter = new Map<string, T[]>();
  for (const item of items) {
    const letter = letterOf(nameOf(item));
    const bucket = byLetter.get(letter);
    if (bucket) bucket.push(item);
    else byLetter.set(letter, [item]);
  }
  const order = [...ALPHABET, OTHER_LETTER];
  return order
    .filter((l) => byLetter.has(l))
    .map((letter) => ({ letter, items: byLetter.get(letter)! }));
}

/**
 * What a letter of the side bar does:
 * - `present`: a section exists, the jump scrolls to it;
 * - `unloaded`: no section yet but the pages are A-Z and some are still to load, past this letter,
 *   so a jump loads on until the letter shows up (or is passed);
 * - `absent`: nobody files under it, the button is disabled.
 */
export type LetterState = 'present' | 'unloaded' | 'absent';

/** The state of every letter A-Z, given the loaded sections and whether more pages remain. */
export function letterStates(
  groups: readonly LetterGroup<unknown>[],
  hasMore: boolean
): Record<string, LetterState> {
  const present = new Set(groups.map((g) => g.letter));
  const lastLoaded = ALPHABET.filter((l) => present.has(l)).at(-1) ?? '';
  const states: Record<string, LetterState> = {};
  for (const l of ALPHABET) {
    if (present.has(l)) states[l] = 'present';
    else states[l] = hasMore && l > lastLoaded ? 'unloaded' : 'absent';
  }
  return states;
}

/**
 * Whether a jump to `letter` must load another page first: the section is missing, the pages are
 * A-Z and the loaded ones have not reached it yet. `false` means scroll now (or the letter is empty).
 */
export function needsMorePagesFor(
  letter: string,
  groups: readonly LetterGroup<unknown>[],
  hasMore: boolean
): boolean {
  return letterStates(groups, hasMore)[letter] === 'unloaded';
}
