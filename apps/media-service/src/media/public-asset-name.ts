/**
 * THE TRUE NAME OF A PUBLIC IMAGE.
 *
 * A public image is a static, immutable file, but its address (`/api/media/public/<id>`) used to carry
 * no extension, so the host in front of Canari counted every one as a distinct dynamic address (its
 * crawl protection: a page of 100 logos looked like a crawl). The address now carries the file's real
 * type - `/api/media/public/<id>.webp` - as any site does. The old, bare address keeps working
 * (installed clients, stored URLs), and both answer the SAME object under the same headers.
 *
 * ONLY A REAL IMAGE EXTENSION IS EVER ACCEPTED, and only the one the stored content type names: an
 * address that names another type is answered with a redirect to the true name, never served as it
 * was spelt. Nothing here applies to an API or data route.
 */

/** Stored content type -> the extension that names it. Only the three public image formats exist. */
const EXTENSION_OF: Record<string, string> = {
  'image/webp': 'webp',
  'image/png': 'png',
  'image/jpeg': 'jpg',
};

/** Extensions an address may carry; `jpeg` is a spelling of `jpg`. */
const KNOWN_EXTENSION = /^(.+)\.(webp|png|jpe?g)$/i;

/** What a request's last segment names: the object id, and the extension it carried (lower case), if any. */
export function parsePublicAssetName(segment: string): { id: string; extension: string | null } {
  const m = KNOWN_EXTENSION.exec(segment);
  if (!m) return { id: segment, extension: null };
  const ext = m[2].toLowerCase();
  return { id: m[1], extension: ext === 'jpeg' ? 'jpg' : ext };
}

/** The extension that truly names a stored content type, or null for a type that is not a public image. */
export function trueExtensionOf(contentType: string): string | null {
  return EXTENSION_OF[contentType.toLowerCase()] ?? null;
}
