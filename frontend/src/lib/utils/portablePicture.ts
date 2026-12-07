/**
 * A PHOTO LEAVES CANARI AS A FILE THAT OPENS ANYWHERE (owner, 2026-12-07).
 *
 * Storage keeps WebP: `compressImage` picks the smaller of WebP and JPEG at upload, and that stays
 * as it is. The member who SAVES a photo, however, takes it out of Canari into a gallery, a mail or
 * a printer that may not read `.webp`. So the conversion happens here, CLIENT-SIDE, AT DOWNLOAD TIME,
 * and only for a still WebP:
 *
 * - a still WebP becomes a JPEG at {@link PORTABLE_JPEG_QUALITY}, or a PNG when it declares
 *   transparency (the VP8X alpha flag or the VP8L alpha bit, `webpMayHaveAlpha`: the header says it,
 *   no pixel is guessed at), and its extension follows;
 * - an ANIMATED WebP stays byte-identical (a canvas would keep one frame), as does everything that is
 *   not WebP: JPEG, PNG, GIF, HEIC, ...
 * - WHETHER A FILE IS A PHOTO is never sniffed: the caller says so from what the ref KNOWS
 *   (`MediaRef.type === 'image'`, see {@link isPhotoRef}). A document sent as a file is never offered
 *   to this module.
 *
 * A decode or encode failure is a {@link PortablePictureError}, logged at error level and thrown:
 * saving the WebP instead would hand over exactly the file the member did not want, silently.
 */
import type { MediaRef } from '$lib/media';
import { canvasToBlob } from '$lib/utils/canvasBlob';
import {
  IMAGE_SNIFF_BYTES,
  isAnimatedWebp,
  sniffImageFormat,
  webpMayHaveAlpha,
} from './imageFormat';
import { reencodedMediaName } from './reencodedMediaName';

/** The JPEG quality of a saved photo (owner, 2026-12-07): high, since this is the member's copy. */
export const PORTABLE_JPEG_QUALITY = 0.92;

/** A photo that could not be made portable; saving it as it is would be the silent fallback. */
export class PortablePictureError extends Error {
  constructor(
    readonly reason: 'undecodable' | 'no-canvas' | 'no-encoder',
    cause?: unknown
  ) {
    super(`a photo could not be converted for saving (${reason})`, { cause });
    this.name = 'PortablePictureError';
  }
}

/** The decode and encode steps, injectable so the conversion is testable without a canvas. */
export interface PictureEngine {
  /** Decodes `blob` to a bitmap, or throws. */
  decode: (blob: Blob) => Promise<ImageBitmap>;
  /** Draws `bitmap` and encodes it as `type`; the blob's own `type` is what the engine produced. */
  encode: (bitmap: ImageBitmap, type: string, quality: number) => Blob | null;
}

const canvasEngine: PictureEngine = {
  decode: (blob) => createImageBitmap(blob),
  encode: (bitmap, type, quality) => {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new PortablePictureError('no-canvas');
    ctx.drawImage(bitmap, 0, 0);
    return canvasToBlob(canvas, type, quality);
  },
};

/**
 * Whether a ref is a PHOTO (went through the photo pipeline) rather than a file the member sent as
 * it was. Read from the ref's declared `type`, never from the bytes.
 */
export function isPhotoRef(ref: Pick<MediaRef, 'type'> | null | undefined): boolean {
  return ref?.type === 'image';
}

/**
 * The bytes and the name a saved photo leaves with. Anything that is not a still WebP comes back
 * as the SAME blob and name.
 *
 * @throws {PortablePictureError} when a still WebP cannot be decoded or encoded here.
 */
export async function toPortablePicture(
  blob: Blob,
  fileName: string,
  engine: PictureEngine = canvasEngine
): Promise<{ blob: Blob; fileName: string }> {
  const head = new Uint8Array(await blob.slice(0, IMAGE_SNIFF_BYTES).arrayBuffer());
  const format = sniffImageFormat(head);
  if (format !== 'webp') {
    console.debug(`[picture-save] "${fileName}" is ${format}, saved as it is`);
    return { blob, fileName };
  }
  if (isAnimatedWebp(head)) {
    console.debug(`[picture-save] "${fileName}" is an animated webp, saved as it is`);
    return { blob, fileName };
  }
  const alpha = webpMayHaveAlpha(head);
  const type = alpha ? 'image/png' : 'image/jpeg';
  console.debug(
    `[picture-save] "${fileName}" is a still webp (alpha=${alpha}), converting to ${type}`
  );
  let bitmap: ImageBitmap;
  try {
    bitmap = await engine.decode(blob);
  } catch (error) {
    console.error(`[picture-save] "${fileName}" could not be decoded`, error);
    throw error instanceof PortablePictureError
      ? error
      : new PortablePictureError('undecodable', error);
  }
  try {
    const out = engine.encode(bitmap, type, PORTABLE_JPEG_QUALITY);
    // The blob's own type is what the engine really produced: an engine that answered another
    // type (no JPEG or PNG encoder) is a refusal, not a file to hand over under the wrong name.
    if (!out || out.type !== type) {
      console.error(
        `[picture-save] "${fileName}" encoded as ${out?.type ?? 'nothing'}, not ${type}`
      );
      throw new PortablePictureError('no-encoder');
    }
    return { blob: out, fileName: reencodedMediaName(fileName, type) };
  } catch (error) {
    if (error instanceof PortablePictureError) throw error;
    console.error(`[picture-save] "${fileName}" could not be encoded`, error);
    throw new PortablePictureError('no-encoder', error);
  } finally {
    bitmap.close?.();
  }
}
