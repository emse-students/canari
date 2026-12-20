/**
 * The identity of one relayed calendar file: what tells two READS of a link apart without a clock. A hash
 * of the file's own text (cyrb53, 53 bits, not a security hash: it only has to tell a file from another),
 * so two openings that fetch the SAME half-published file share an identity, and a second, different
 * state of the school's export has another. The silent purge of a removed session needs two different
 * identities ({@link purgeOrphanedEntries}): a file read twice and never republished is one sighting.
 */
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
