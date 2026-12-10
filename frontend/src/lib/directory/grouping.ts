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
 * The letters PostgreSQL's `unaccent` folds to something other than a plain letter plus a mark
 * (NFD cannot decompose them): the leading letter each one files under. Mirrors the server's sort
 * key (`NAME_SORT_KEY` in `apps/core-service/src/users/userSearch.ts`, which calls `unaccent` itself);
 * the two cannot share one table across the packages, so `grouping.test.ts` lists the cases and the
 * server's spec pins the expression.
 */
const UNACCENT_FIRST_LETTER: Readonly<Record<string, string>> = {
  Ø: 'O',
  ø: 'O',
  Æ: 'A',
  æ: 'A',
  Œ: 'O',
  œ: 'O',
  Ł: 'L',
  ł: 'L',
  ß: 'S',
  Đ: 'D',
  đ: 'D',
  Ð: 'D',
  ð: 'D',
  Þ: 'T',
  þ: 'T',
  ı: 'I',
  Ħ: 'H',
  ħ: 'H',
};

/**
 * The section a name files under: its first character after leading white space, folded like the
 * server (accents stripped, "Ø" an O, "Æ" an A, "ß" an S) and upper-cased, or {@link OTHER_LETTER}
 * for anything else (a digit, punctuation, no name).
 */
export function letterOf(name: string | null | undefined): string {
  const trimmed = (name ?? '').replace(/^\s+/, '');
  const raw = trimmed.charAt(0);
  const folded =
    UNACCENT_FIRST_LETTER[raw] ?? raw.normalize('NFD').replace(/[̀-ͯ]/g, '').charAt(0).toUpperCase();
  return folded >= 'A' && folded <= 'Z' && folded.length === 1 ? folded : OTHER_LETTER;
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

/**
 * Whether the people arrived in A-Z order ({@link OTHER_LETTER} last), as `sort=name` promises. The
 * "this letter was passed, so nobody files under it" reasoning holds only then: a first page that
 * jumps ahead (a server that sorts otherwise) must not turn every letter before it `absent`.
 */
export function arrivedInLetterOrder<T>(
  items: readonly T[],
  nameOf: (item: T) => string | null | undefined
): boolean {
  const rank = (l: string) => (l === OTHER_LETTER ? ALPHABET.length : ALPHABET.indexOf(l));
  let last = -1;
  for (const item of items) {
    const r = rank(letterOf(nameOf(item)));
    if (r < last) return false;
    last = r;
  }
  return true;
}

/**
 * The state of every letter A-Z, given the loaded sections, whether more pages remain and whether
 * the people arrived in letter order (`ordered`, {@link arrivedInLetterOrder}). Out of order, a
 * missing letter is only ever `unloaded` while pages remain: it is never ruled out by being passed.
 */
export function letterStates(
  groups: readonly LetterGroup<unknown>[],
  hasMore: boolean,
  ordered = true
): Record<string, LetterState> {
  const present = new Set(groups.map((g) => g.letter));
  const lastLoaded = ALPHABET.filter((l) => present.has(l)).at(-1) ?? '';
  const states: Record<string, LetterState> = {};
  for (const l of ALPHABET) {
    if (present.has(l)) states[l] = 'present';
    else if (!hasMore) states[l] = 'absent';
    else states[l] = !ordered || l > lastLoaded ? 'unloaded' : 'absent';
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
  hasMore: boolean,
  ordered = true
): boolean {
  return letterStates(groups, hasMore, ordered)[letter] === 'unloaded';
}

/**
 * The side bar's tap target, in px: a button shorter than this is hard to hit (a thumb is about
 * 44 px wide). A bar that cannot give every letter this much shows every STEP-th letter instead.
 */
export const LETTER_TARGET_PX = 44;

/**
 * The letters the side bar shows for `availablePx` of height: all 26 when each can have
 * {@link LETTER_TARGET_PX}, otherwise every second, third... letter (the smallest step that fits,
 * as contacts apps do), the skipped ones drawn as a dot under their neighbour. `step` is the gap.
 */
export function visibleLetters(availablePx: number): { letters: string[]; step: number } {
  const slots = Math.max(1, Math.floor(availablePx / LETTER_TARGET_PX));
  let step = 1;
  while (Math.ceil(ALPHABET.length / step) > slots && step < ALPHABET.length) step += 1;
  return { letters: ALPHABET.filter((_, i) => i % step === 0), step };
}

/** How many pages ONE letter jump may load before it stops and says so (50 people each). */
export const MAX_JUMP_PAGES = 6;
