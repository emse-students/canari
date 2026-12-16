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

/** Why the platform could not do it: not a phone build, or the save itself failed. */
export type GalleryFault = 'unavailable' | 'failed';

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
  try {
    await invoke(galleryCommand('openDownload'), { uri });
  } catch (err) {
    console.error('[gallery] the download did not open', err);
    throw new GalleryError('failed', 'gallery: the download did not open', { cause: err });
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
