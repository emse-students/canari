/** A phrase repeated this many times in a row is a loop, not speech. */
const LOOP_MIN_REPEATS = 4;

/** Longest phrase, in words, a loop is searched for. The loops measured were 1 to 6 words. */
const LOOP_MAX_WORDS = 8;

/**
 * Collapses the runs a Whisper model falls into on a noisy or silent stretch ("tu te remetras, tu te
 * remetras, ..." for a hundred words) to ONE occurrence of the phrase.
 *
 * The model has no stop for it, and the bound on tokens only caps the damage; this removes it from
 * what the user reads. A phrase said up to three times in a row is kept (speech does repeat:
 * "tres tres tres bien"); from four on it is a loop. Words are compared without case or
 * punctuation, and the first occurrence keeps its own spelling.
 */
export function collapseRepetitions(text: string): string {
  const words = text.split(/\s+/).filter(Boolean);
  const key = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const keys = words.map(key);
  const out: string[] = [];
  let i = 0;
  while (i < words.length) {
    let collapsed = false;
    for (let size = 1; size <= LOOP_MAX_WORDS && !collapsed; size++) {
      let repeats = 1;
      while (i + (repeats + 1) * size <= words.length) {
        let same = true;
        for (let k = 0; k < size; k++) {
          if (keys[i + k] !== keys[i + repeats * size + k]) {
            same = false;
            break;
          }
        }
        if (!same) break;
        repeats++;
      }
      if (repeats >= LOOP_MIN_REPEATS) {
        out.push(...words.slice(i, i + size));
        i += repeats * size;
        collapsed = true;
      }
    }
    if (!collapsed) {
      out.push(words[i]);
      i++;
    }
  }
  return out.join(' ');
}
