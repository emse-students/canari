import { MediaService, type MediaRef } from '$lib/media';
import { getToken } from '$lib/stores/auth';
import {
  acquireDecryptedMediaBlobUrl,
  releaseDecryptedMediaBlobUrl,
} from '$lib/utils/mediaBlobCache';
import { mediaUrl } from '$lib/utils/apiUrl';
import { downloadDecryptedFile } from '$lib/utils/fileDownload';
import { Log } from '$lib/utils/Log';

/**
 * A MONTH'S MEDIA, AS THE CLIENT MOVES IT (review of #4342): a month's photo and its published PDF
 * and PNG are AES-256-GCM objects of the media service, uploaded here as `calendar-sheet-pending`
 * (chunked past the host's 10 MiB body limit by `encryptAndUpload`) and claimed for the space by
 * the save or the publish that cites them. The server holds the reference - id and key - and hands
 * it only to a caller it admits. docs/wiki/frontend/modules/calendar.md, "A month is a saved
 * project, and publishing it freezes two files".
 */

/** The reference a month stores: the server's `SheetMediaRef`, field for field. */
export interface SheetMediaRef {
  mediaId: string;
  key: string;
  iv: string;
  mimeType: string;
  size: number;
}

/** The `MediaRef` the decrypting reader takes for a month's reference. */
function mediaRefOf(ref: SheetMediaRef): MediaRef {
  return {
    type: ref.mimeType.startsWith('image/') ? 'image' : 'file',
    mediaId: ref.mediaId,
    key: ref.key,
    iv: ref.iv,
    mimeType: ref.mimeType,
    size: ref.size,
  };
}

/**
 * Encrypts and uploads `blob` as a month's object - the one class only this editor names, swept by
 * age unless a save or a publish claims it. `mimeType` is the type the server checks the slot
 * against (`SHEET_MEDIA_TYPES`), stated rather than trusted to the renderer's blob.
 */
export async function uploadSheetMedia(
  blob: Blob,
  fileName: string,
  mimeType: string = blob.type
): Promise<SheetMediaRef> {
  const file = new File([blob], fileName, { type: mimeType });
  const ref = await new MediaService().encryptAndUpload(
    file,
    await getToken(),
    undefined,
    'calendar-sheet-pending'
  );
  Log.d('calendar.month-media: uploaded', { fileName, bytes: blob.size, mediaId: ref.mediaId });
  return { mediaId: ref.mediaId, key: ref.key, iv: ref.iv, mimeType, size: blob.size };
}

/** Runs `use` on the decrypted object `ref` names, holding its blob URL only for that long. */
async function withDecrypted<T>(ref: SheetMediaRef, use: (blobUrl: string) => Promise<T>) {
  const media = mediaRefOf(ref);
  const blobUrl = await acquireDecryptedMediaBlobUrl(media, mediaUrl());
  try {
    return await use(blobUrl);
  } finally {
    releaseDecryptedMediaBlobUrl(media);
  }
}

/**
 * The decrypted bytes `ref` names, read out of the shared pool's blob URL before it is released -
 * so what the caller does next (a save dialog, a reader) never depends on that URL staying alive.
 */
function decryptedBlob(ref: SheetMediaRef): Promise<Blob> {
  return withDecrypted(ref, async (blobUrl) => {
    const blob = await (await fetch(blobUrl)).blob();
    return blob.type ? blob : new Blob([blob], { type: ref.mimeType });
  });
}

/** The month's photo as a data URL, the form the sheet's renderer draws. */
export async function sheetPhotoDataUrl(ref: SheetMediaRef): Promise<string> {
  const blob = await decryptedBlob(ref);
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('photo could not be read'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Saves the decrypted file `ref` names under `fileName`, through `downloadDecryptedFile` - so a
 * phone app gets the OS save dialog, as every other download does.
 */
export async function downloadSheetMedia(ref: SheetMediaRef, fileName: string): Promise<void> {
  await downloadDecryptedFile(await decryptedBlob(ref), fileName);
}
