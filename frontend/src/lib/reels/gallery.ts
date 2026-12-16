/**
 * THE PHONE'S GALLERY AND ITS SETTINGS PAGE, from the WebView (`tauri-plugin-gallery`, C6).
 *
 * `saveVideoToGallery` STAGES the decrypted video into the app cache in base64 chunks, then asks
 * the platform to import that file. Chunks because on Android every IPC call is JSON through
 * `postMessage` - Tauri never uses its custom-protocol transport there, the WebView cannot read a
 * request body - so a `Uint8Array` would cross as a JSON array of numbers, several times the video
 * in one string. Measured on the Mi 9T (2026-10-02): a raw body reached Rust as JSON. Each chunk
 * carries its offset, and Rust refuses one that does not start where the file ends.
 *
 * The answer is an OUTCOME: `saved`, or `denied` when the member refused the gallery access iOS (or
 * Android 9) asks for; a failure to save is a thrown `GalleryError`, and the staged file is
 * discarded on that path.
 *
 * `openAppSettings` opens this app's page in the system settings: the remedy a "denied" camera,
 * microphone or gallery names, so the screen that names it can offer it.
 */
import { invoke } from '@tauri-apps/api/core';
import { isMobileTauriRuntime } from '$lib/utils/appVersion';
import { galleryCommand } from '$lib/services/galleryCommands';

export type GallerySaveOutcome = 'saved' | 'denied';

/**
 * Why the platform could not do it: not a phone build, the save itself failed, or the native side
 * REFUSED the request (an address it does not own): an answer, never a failure to retry.
 */
export type GalleryFault = 'unavailable' | 'failed' | 'refused';

export class GalleryError extends Error {
  constructor(
    readonly fault: GalleryFault,
    message: string,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = 'GalleryError';
  }
}

/**
 * Bytes per staged chunk: a multiple of 3, so no chunk but the last carries base64 padding, and
 * small enough that one IPC message stays around a megabyte of text.
 */
export const GALLERY_CHUNK_BYTES = 3 * 256 * 1024;

/** Whether this build has a gallery to save into and a settings page to open: the phone apps. */
export function hasNativeGallery(): boolean {
  return isMobileTauriRuntime();
}

/** One slice of a blob as base64, read by the engine (`readAsDataURL`) rather than a JS loop. */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Stages a blob chunk by chunk under `session`: a reel on its way to the gallery, or any decrypted
 * file on its way to the share sheet (`sharing/shareOut.ts`).
 */
export async function stageBlob(session: string, blob: Blob): Promise<void> {
  await stageBlobAt(session, blob, 0);
}

/**
 * Stages `blob` into `session` starting at byte `offset` of the staged file, and returns the offset
 * after it: a file written in PIECES (a live replay, segment by segment - never the whole of it in
 * memory) calls this once per piece with the offset the last call returned. Rust refuses a chunk that
 * does not start where the file ends, so a wrong offset is a failure, never a corrupt file.
 */
export async function stageBlobAt(session: string, blob: Blob, offset: number): Promise<number> {
  let at = offset;
  for (let done = 0; done < blob.size; done += GALLERY_CHUNK_BYTES) {
    const data = await blobToBase64(blob.slice(done, done + GALLERY_CHUNK_BYTES));
    await invoke<number>(galleryCommand('appendVideoChunk'), { session, offset: at, data });
    at += Math.min(GALLERY_CHUNK_BYTES, blob.size - done);
  }
  return at;
}

/**
 * Saves a video into the phone's gallery (Android `Movies/Canari`, iOS Photos). `mime` is the
 * container it is in (a reel is an MP4, a feed video may be a mov or a webm); `name` carries its
 * extension, which iOS reads the container from.
 */
export async function saveVideoToGallery(
  video: Blob,
  name: string,
  mime = 'video/mp4'
): Promise<GallerySaveOutcome> {
  if (!hasNativeGallery()) throw new GalleryError('unavailable', 'gallery: not a phone build');
  const session = crypto.randomUUID();
  console.debug(`[gallery] saving ${name}, ${video.size} bytes, session ${session}`);
  try {
    await stageBlob(session, video);
  } catch (err) {
    return discardStaged(session, err);
  }
  return commitStaged(session, name, mime);
}

/** Removes a staged file after a failure BEFORE `save_video` (which removes its own on every path), then throws. */
export async function discardStaged(session: string, err: unknown): Promise<never> {
  console.error('[gallery] the save failed', err);
  await invoke(galleryCommand('discardVideo'), { session }).catch((discardErr: unknown) => {
    console.error('[gallery] the staged copy was not discarded', discardErr);
  });
  throw new GalleryError('failed', 'gallery: the save failed', { cause: err });
}

/** Asks the platform to import the file staged under `session`; `name` carries the extension iOS reads. */
export async function commitStaged(
  session: string,
  name: string,
  mime = 'video/mp4'
): Promise<GallerySaveOutcome> {
  let answer: { status: string };
  try {
    answer = await invoke<{ status: string }>(galleryCommand('saveVideo'), {
      session,
      name,
      mime,
    });
  } catch (err) {
    return discardStaged(session, err);
  }
  if (answer.status === 'saved' || answer.status === 'denied') {
    console.debug(`[gallery] ${answer.status}`);
    return answer.status;
  }
  console.error(`[gallery] the platform answered an unknown status: ${answer.status}`);
  throw new GalleryError('failed', `gallery: unknown status ${answer.status}`);
}

/** What the shared Downloads collection answered: the name it kept, or that it cannot be used here. */
export type DownloadSaveOutcome =
  | { status: 'saved'; name: string; uri?: string }
  | { status: 'unsupported' };

/**
 * Saves the file staged under `session` into the shared Downloads collection (Android 10+,
 * `MediaStore.Downloads`: no picker, no permission). WHY: the save dialog is another activity, and
 * Android ends the process of an app holding a one-time microphone or camera grant when it leaves
 * the foreground. `unsupported` is a fact from the device (Android 9 has no such collection), not a
 * failure: the caller keeps the dialog there. The staged copy is removed by the command.
 */
export async function saveStagedDownload(
  session: string,
  name: string,
  mime: string
): Promise<DownloadSaveOutcome> {
  console.debug(`[gallery] saving a download into Downloads, session ${session}`);
  let answer: { status: string; name?: string; uri?: string };
  try {
    answer = await invoke<{ status: string; name?: string; uri?: string }>(
      galleryCommand('saveStagedDownload'),
      { session, name, mime }
    );
  } catch (err) {
    console.error('[gallery] the download was not saved into Downloads', err);
    throw new GalleryError('failed', 'gallery: the download was not saved', { cause: err });
  }
  if (answer.status === 'saved' && answer.name) {
    console.debug('[gallery] the download was saved into Downloads');
    return { status: 'saved', name: answer.name, uri: answer.uri };
  }
  if (answer.status === 'unsupported') {
    console.debug('[gallery] no Downloads collection on this Android, the dialog is kept');
    return { status: 'unsupported' };
  }
  console.error(`[gallery] Downloads answered an unknown status: ${answer.status}`);
  throw new GalleryError('failed', `gallery: unknown download status ${answer.status}`);
}

/**
 * Opens a file saved into Downloads (`uri` from {@link saveStagedDownload}) with the app that
 * handles its type: the Open action of the "saved into Downloads" notice. Rejects when no app can.
 */
export async function openDownload(uri: string): Promise<void> {
  console.info('[gallery] opening a download');
  let answer: { status: string };
  try {
    answer = await invoke<{ status: string }>(galleryCommand('openDownload'), { uri });
  } catch (err) {
    console.error('[gallery] the download did not open', err);
    throw new GalleryError('failed', 'gallery: the download did not open', { cause: err });
  }
  if (answer.status === 'refused') {
    // Native only opens a row this app put in Downloads; anything else is a typed refusal.
    console.warn(
      "[gallery] the native side refused to open that address (not this app's Downloads row)"
    );
    throw new GalleryError('refused', 'gallery: not a download this app saved');
  }
  if (answer.status !== 'opened') {
    console.error(`[gallery] open_download answered an unknown status: ${answer.status}`);
    throw new GalleryError('failed', `gallery: unknown open status ${answer.status}`);
  }
}

/**
 * What the Android save picker came to: the member cancelled, the bytes are in the chosen document,
 * the copy failed (`failed`: the document the member picked was empty or new and is removed, or an
 * existing one is untouched), the copy failed halfway into a document that HELD content (`overwrite_lost`:
 * the old content is gone, and the member must be told), or the native side already holds ANOTHER
 * save (`busy`: a typed refusal, the page's queue is meant to make it unreachable).
 */
type DocumentSaveOutcome =
  | { status: 'cancelled' }
  | { status: 'saved'; name: string; written: number; recorded?: number; onDisk?: number }
  | { status: 'failed' }
  | { status: 'overwrite_lost' }
  | { status: 'busy' };

/**
 * Android: opens the save picker for the staged file of `session` and copies it into the document
 * the member picks. The native side keeps a private pending copy until the picker answers, so the
 * save completes even if the OS kills the app behind the picker (the result then reaches the
 * recreated activity, and {@link takeSaveOutcome} tells the page afterwards). The staged copy is
 * removed by the command on every path. `session` IS the save's id: it names the parked copy and the
 * recorded outcome, so a result is only ever applied to the save it belongs to. Rejects with a
 * `failed` {@link GalleryError} only when the command did not run (IPC, permission).
 */
export async function saveStagedDocumentAs(
  session: string,
  name: string,
  mime: string
): Promise<DocumentSaveOutcome> {
  console.info(`[gallery] asking where to save a staged file, session ${session}`);
  let answer: {
    status: string;
    name?: string;
    written?: number;
    recorded?: number;
    onDisk?: number;
  };
  try {
    answer = await invoke(galleryCommand('saveStagedDocumentAs'), { session, name, mime });
  } catch (err) {
    console.error('[gallery] the document was not saved', err);
    throw new GalleryError('failed', 'gallery: the document was not saved', { cause: err });
  }
  if (answer.status === 'cancelled') {
    console.info('[gallery] the save picker was cancelled');
    return { status: 'cancelled' };
  }
  if (
    answer.status === 'failed' ||
    answer.status === 'overwrite_lost' ||
    answer.status === 'busy'
  ) {
    console.warn(`[gallery] the save did not complete: ${answer.status}`);
    return { status: answer.status } as DocumentSaveOutcome;
  }
  if (answer.status === 'saved' && answer.name !== undefined && answer.written !== undefined) {
    return {
      status: 'saved',
      name: answer.name,
      written: answer.written,
      recorded: answer.recorded,
      onDisk: answer.onDisk,
    };
  }
  console.error(`[gallery] the save picker answered an unknown status: ${answer.status}`);
  throw new GalleryError('failed', `gallery: unknown save status ${answer.status}`);
}

/**
 * What became of a save whose page could not be told directly (the process was killed behind the
 * picker, or the page was reloaded): `saved`, `failed` (the copy failed and a document proven new was
 * removed), `overwrite_lost` (it failed halfway into a document that held content: that content is
 * gone), `abandoned` (the picker never answered a restarted process: nothing written, nothing kept) or
 * `none`. Taken once: asking again answers `none`.
 */
type PendingSaveOutcome = {
  status: 'saved' | 'failed' | 'overwrite_lost' | 'abandoned' | 'none';
  name?: string;
  id?: string;
};

/**
 * Reads, and so consumes, the recorded outcome. With an `id` it is an ACKNOWLEDGEMENT: only that
 * save's outcome is taken, so a live page that has just been answered directly learns whether the
 * startup reader already told the member (`none`) and says nothing twice.
 */
export async function takeSaveOutcome(id?: string): Promise<PendingSaveOutcome> {
  console.debug(`[gallery] asking what became of a save the restart hid (ack=${id !== undefined})`);
  try {
    const answer = await invoke<PendingSaveOutcome>(
      galleryCommand('takeSaveOutcome'),
      id === undefined ? undefined : { id }
    );
    if (answer.status !== 'none') console.info(`[gallery] a hidden save came to: ${answer.status}`);
    return answer;
  } catch (err) {
    console.error('[gallery] the outcome of a hidden save could not be read', err);
    throw new GalleryError('failed', 'gallery: the save outcome was not read', { cause: err });
  }
}

/** The OS's answer for the camera permission; `unknown` when the plugin could not say. */
export type CameraPermissionState = 'granted' | 'denied' | 'prompt' | 'unknown';

/**
 * The camera permission as ANDROID holds it, asked without prompting the member. The WebView
 * rejects a camera the OS refused with `NotReadableError`, the name of a camera another app holds,
 * so the error cannot say which it is and this fact does (`classifyCameraRefusal`). Android only:
 * the command is not implemented on iOS, which reports a refusal as `NotAllowedError`.
 */
export async function cameraPermission(): Promise<CameraPermissionState> {
  if (!hasNativeGallery())
    throw new GalleryError('unavailable', 'camera permission: not a phone build');
  try {
    const state = await invoke<string>(galleryCommand('cameraPermission'));
    console.debug(`[gallery] camera permission: ${state}`);
    return state === 'granted' || state === 'denied' || state === 'prompt' ? state : 'unknown';
  } catch (err) {
    console.error('[gallery] the camera permission could not be read', err);
    throw new GalleryError('failed', 'camera permission: not read', { cause: err });
  }
}

/** Opens this app's page in the system settings. */
export async function openAppSettings(): Promise<void> {
  if (!hasNativeGallery()) throw new GalleryError('unavailable', 'settings: not a phone build');
  console.debug('[gallery] opening the app settings');
  try {
    await invoke(galleryCommand('openAppSettings'));
  } catch (err) {
    console.error('[gallery] the settings page did not open', err);
    throw new GalleryError('failed', 'settings: did not open', { cause: err });
  }
}
