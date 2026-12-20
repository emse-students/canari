import type { TimetableEvent } from './icsParser';

/** A string hash (cyrb53, 53 bits, not a security hash): it only has to tell one text from another. */
export function contentId(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}:${text.length}`;
}

/**
 * The identity of what one link's read SAYS: the sorted session ids and starts of its lessons, hashed.
 * NOT the bytes of the file: a generated export (a DTSTAMP of the export time, an "exported on" line in a
 * description) changes its bytes on every fetch, so two openings a minute apart of the same half-published
 * export would look like two different files. Two reads with the same lessons at the same times are ONE
 * sighting; a genuinely different lesson set is another. The silent purge of a removed session needs two
 * different identities ({@link purgeOrphanedEntries}).
 */
export function readIdentity(
  events: readonly Pick<TimetableEvent, 'uid' | 'occ' | 'start'>[]
): string {
  const lines = events.map((e) => `${e.uid}|${e.occ ?? ''}|${e.start}`);
  lines.sort();
  return contentId(lines.join('\n'));
}
