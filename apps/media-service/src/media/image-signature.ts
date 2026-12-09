/**
 * The public image formats the service stores in clear (`uploadPublicAsset`: jpeg, png, webp), told
 * apart by their file signature. Everything else in the bucket is ciphertext (E2EE chat objects, which
 * start with random bytes) or a vault document, so a signature match is what separates "a public image
 * whose index entry was lost" from "an object that must stay private". Used only by the orphan
 * reclaim, to give a re-registered public image its `publicAsset` flag back.
 */
export type PublicImageFormat = 'jpeg' | 'png' | 'webp';

/** How many leading bytes {@link publicImageFormatOf} needs. */
export const IMAGE_SIGNATURE_BYTES = 12;

/** The format named by the first bytes of an object, or null when they are not a public image's. */
export function publicImageFormatOf(head: Buffer): PublicImageFormat | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg';
  if (
    head.length >= 8 &&
    head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'png';
  }
  if (
    head.length >= 12 &&
    head.subarray(0, 4).toString('latin1') === 'RIFF' &&
    head.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}
