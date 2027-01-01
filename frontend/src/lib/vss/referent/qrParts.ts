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

import { Log } from '$lib/utils/Log';
import { sha256Hex } from '../hash';

const PART = 'canari-vss-part';
/** Hex digits of the SHA-256 that names the text its parts make. */
const TAG_CHARS = 16;
/** How much of the text one part carries. */
export const PART_CHARS = 300;

/**
 * Names a text by a truncated SHA-256 of all of it: parts of two texts are told apart, and a part that
 * was altered or substituted leaves a reassembled text that does not match its name.
 */
async function tag(text: string): Promise<string> {
  return (await sha256Hex(new TextEncoder().encode(text))).slice(0, TAG_CHARS);
}

/** The codes to show for `text`: itself when it fits one, else its parts. */
export async function codeParts(text: string): Promise<string[]> {
  if (text.length <= PART_CHARS) return [text];
  const total = Math.ceil(text.length / PART_CHARS);
  const group = await tag(text);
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

  async read(data: string): Promise<Read> {
    const match = /^canari-vss-part:([1-9]\d?):([1-9]\d?):([0-9a-f]{16}):([\s\S]*)$/.exec(data);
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
    if ((await tag(text)) === group) return { text };
    Log.w('VSS', 'a code in parts did not match its tag: read again from the start');
    return { done: 0, total: n };
  }
}
