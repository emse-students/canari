/**
 * THE COLOUR OF A SUBJECT (owner, 2026-12-19, "Automatiques, modifiables"): a lesson block is tinted
 * from what it TEACHES, so "Cours X", "TD X" and "Examen ecrit X" of one subject read as one colour,
 * whichever link they came from. The link's own colour stays as the block's edge.
 *
 * The mapping is a pure function of the title, and the "modifiables" half plugs in at ONE place: an
 * `overrides` record (subject key -> palette slot) consulted before the hash.
 */
import { Log } from '$lib/utils/Log';

/** How many `--color-subject-N` tokens `app.css` defines. */
export const SUBJECT_PALETTE_SIZE = 8;

/**
 * The session kinds a school titles its lessons with, written normalised (lower case, no accent).
 * Longest first: "tutorat de" must win over "tutorat", "examen ecrit" over "examen".
 */
const KIND_PREFIXES = [
  'examen ecrit',
  'examen oral',
  'tutorat de',
  'conference',
  'examen',
  'tutorat',
  'cours',
  'td',
  'tp',
];

/** Lower case, accents and apostrophes gone, every run of non-alphanumerics one space. */
function normalise(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * The key two lessons of one subject share: the title without its session kind ("Cours", "TD",
 * "Examen ecrit"...) and without what follows a " - " (the teacher or the group), normalised.
 * A title that is only a kind keeps itself as its key, so nothing maps to the empty string.
 */
export function subjectKey(title: string): string {
  const head = title.split(/\s\p{Pd}\s/u)[0] ?? title;
  let key = normalise(head);
  for (let stripped = true; stripped;) {
    stripped = false;
    for (const prefix of KIND_PREFIXES) {
      if (key.startsWith(`${prefix} `)) {
        key = key.slice(prefix.length + 1).trim();
        stripped = true;
        break;
      }
    }
  }
  return key || normalise(title);
}

/** FNV-1a, 32 bits: stable across runs, devices and releases (a colour must not move). */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** The palette slot (1-based) of a subject key: the override when there is one, else the hash. */
export function subjectSlot(key: string, overrides: Readonly<Record<string, number>> = {}): number {
  const chosen = overrides[key];
  if (Number.isInteger(chosen) && chosen >= 1 && chosen <= SUBJECT_PALETTE_SIZE) return chosen;
  if (chosen !== undefined) Log.w('timetable', `subject override out of the palette: ${chosen}`);
  return (hash(key) % SUBJECT_PALETTE_SIZE) + 1;
}

/** The CSS colour a lesson of this title is tinted with (a `--color-subject-N` token). */
export function subjectColor(
  title: string,
  overrides: Readonly<Record<string, number>> = {}
): string {
  return `var(--color-subject-${subjectSlot(subjectKey(title), overrides)})`;
}
