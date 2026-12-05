/**
 * THE NAME A RE-ENCODED PHOTO OR VIDEO LEAVES WITH: ITS OWN, ALWAYS (owner, 2026-12-05).
 *
 * This REVERSES the owner's decision of 2026-11-29 (#4365), which replaced the name with
 * `photo.<ext>` / `video.<ext>` because a gallery names a file by its capture time
 * (`IMG_20261129_143012.jpg`). He was then asked whether to keep only the names people chose and
 * still neutralise the dated camera names, and answered "toujours le nom d'origine": a photo or a
 * video that is sent keeps the picked file's name, even a camera name that carries a date.
 *
 * Only the NAME is kept. The GPS, device and date METADATA inside the file is still stripped by the
 * re-encoders; that is a separate guarantee and untouched here.
 *
 * What changes is the extension alone: the bytes are no longer the picked file's, so
 * `IMG_1234.HEIC` re-encoded to WebP is `IMG_1234.webp` and `soiree.mov` becomes `soiree.mp4`.
 */

/** The extension each content type the re-encoders write is given; anything else falls back. */
const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/png': 'png',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
};

/**
 * The picked name without its LAST extension (`a.b.jpg` -> `a.b`; `photo` -> `photo`; a leading
 * dot, as in `.jpg`, is a name and not an extension).
 */
function stemOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * The picked file's name stem plus the extension of the new content type.
 *
 * An EMPTY name (after trimming) is the only case that falls back, to `photo` or `video` by type;
 * it is logged, since a picker that names nothing is worth knowing about.
 *
 * @param original The picked file's name, e.g. `IMG_1234.HEIC`; may be empty.
 * @param mimeType The re-encoded file's type, e.g. `image/webp` or `video/mp4; codecs="avc1..."`
 *   (its parameters are ignored).
 * @returns `<stem>.<ext>`.
 */
export function reencodedMediaName(original: string, mimeType: string): string {
  const base = mimeType.split(';')[0].trim().toLowerCase();
  const extension = EXTENSIONS[base] ?? (base.split('/')[1] || 'bin');
  let stem = stemOf(original.trim());
  if (stem === '') {
    stem = base.startsWith('video/') ? 'video' : 'photo';
    console.debug(`[media] the picked file had no name, using "${stem}"`);
  }
  return `${stem}.${extension}`;
}
