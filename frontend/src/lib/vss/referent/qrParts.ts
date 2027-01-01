/**
 * A CODE TOO LARGE FOR ONE QR, SHOWN AS SEVERAL IN TURN (docs/wiki/protocols/vss-referent-devices.md,
 * "Cooptation is face to face"). A device card holds an X-Wing public key of 1216 bytes: about 1850
 * characters, past what a symbol at our error correction holds (1273 bytes) and far past what a phone
 * camera reads off a phone screen. The card therefore crosses as parts of {@link PART_CHARS}
 * characters, the density the codes already had, drawn one after the other; the reader keeps them until
 * it has all of them. Nothing leaves the two screens.
 *
 * Which part is on screen is only a matter of display: the text is whole when every part was read, in
 * any order and however many times.
 */

const PART = 'canari-vss-part';
/** How much of the text one part carries. */
export const PART_CHARS = 300;

/** Tells the parts of one text from another's (FNV-1a, 32 bits): a grouping key, not a protection. */
function tag(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** The codes to show for `text`: itself when it fits one, else its parts. */
export function codeParts(text: string): string[] {
  if (text.length <= PART_CHARS) return [text];
  const total = Math.ceil(text.length / PART_CHARS);
  const group = tag(text);
  return Array.from(
    { length: total },
    (_, i) =>
      `${PART}:${i + 1}:${total}:${group}:${text.slice(i * PART_CHARS, (i + 1) * PART_CHARS)}`
  );
}

/** What a scanned code gave: a whole text, or how far a text in parts has got. */
export type Read = { text: string } | { done: number; total: number };

/** Keeps the parts read so far of ONE text; a part of another text starts over. */
export class PartReader {
  private group = '';
  private parts = new Map<number, string>();

  read(data: string): Read {
    const match = /^canari-vss-part:([1-9]\d?):([1-9]\d?):([0-9a-f]{8}):([\s\S]*)$/.exec(data);
    if (!match) return { text: data };
    const [, index, total, group, chunk] = match;
    const [i, n] = [Number(index), Number(total)];
    if (i > n) return { text: data };
    const key = `${group}:${n}`;
    if (key !== this.group) {
      this.group = key;
      this.parts.clear();
    }
    this.parts.set(i, chunk);
    if (this.parts.size < n) return { done: this.parts.size, total: n };
    const text = Array.from({ length: n }, (_, at) => this.parts.get(at + 1)).join('');
    this.group = '';
    this.parts.clear();
    // Parts that do not make the text they were cut from are nobody's code.
    return tag(text) === group ? { text } : { done: 0, total: n };
  }
}
