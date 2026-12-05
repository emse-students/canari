/**
 * THE NAME A RE-ENCODED PHOTO OR VIDEO LEAVES WITH (owner, 2026-11-29; charter principle 1).
 *
 * A gallery names a file by its capture time (`IMG_20261129_143012.jpg`, `VID_20261129_143012.mp4`),
 * and the name travels to every reader inside the encrypted message (`MediaRef.fileName`). Stripping
 * the container of its date then sends the date anyway. So a picture or a video the device
 * RE-ENCODED - the bytes are no longer the picked file's - takes a name derived from what it now
 * is, its content type, and nothing of the source.
 *
 * Documents keep their names on purpose: a mail attachment and a file of an association's document
 * vault are sent as the member chose them, and their name is part of what they are.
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
 * `photo.<ext>` for a picture, `video.<ext>` for a video, from `mimeType` alone (its parameters, such
 * as `codecs=...`, are ignored).
 *
 * @param mimeType The re-encoded file's type, e.g. `image/webp` or `video/mp4; codecs="avc1..."`.
 * @returns A name that says what the file is and nothing about where or when it was made.
 */
export function neutralMediaName(mimeType: string): string {
  const base = mimeType.split(';')[0].trim().toLowerCase();
  const stem = base.startsWith('video/') ? 'video' : 'photo';
  const extension = EXTENSIONS[base] ?? (base.split('/')[1] || 'bin');
  return `${stem}.${extension}`;
}
