/**
 * Saving a decrypted attachment to the user's own storage.
 *
 * A WebView is not a browser. `<a download>` - which is the whole of the web download path -
 * is handled by the *shell*, not by the page: Chrome and Safari own a download manager,
 * Android's WebView hands the request to a `DownloadListener` and drops it when none is set,
 * and WKWebView needs a `WKDownloadDelegate`. Tauri installs neither, so on Android and iOS
 * the anchor click succeeds, dispatches, and produces nothing at all - no file, no error, no
 * console line. That is the whole of "the download button does nothing on mobile".
 *
 * On Tauri the bytes are therefore read back out of the object URL and written through the
 * native save dialog: `ACTION_CREATE_DOCUMENT` (SAF) on Android, a document picker on iOS,
 * the OS save panel on desktop. The picked destination is added to the `fs` scope by the
 * dialog plugin itself, so no broad filesystem grant is needed - but `fs:allow-write-file`
 * and `dialog:allow-save` must both be in `capabilities/default.json`, or this rejects on the
 * device with `fs.write_file not allowed` while building and shipping perfectly.
 *
 * THE MEMBER CHOOSES THE LOCATION wherever the platform offers a picker (owner, 2026-12-16): desktop and
 * iOS always, Android EXCEPT while the microphone is in use. The picker is another activity, and
 * Android ends the process of an app that holds a microphone or camera grant "only this time" the
 * moment it leaves the foreground (Mi 9T, 2026-12-13). So on Android, while a call or a recording
 * holds the microphone ({@link mediaCaptureInUse}, the app's own durable state, never a timer and never
 * a failure), the file goes silently into `MediaStore.Downloads` ({@link saveIntoDownloads}, Android
 * 10+, no picker, no permission) and the notice carries an Open action. The 2026-12-13 rule is
 * narrowed to that case, not replaced. Where Downloads is unavailable (Android 9) the picker is used.
 *
 * Where the dialog is used on Android the destination is a `content://` document, and it is NOT written through
 * `plugin-fs`: that write left the Downloads provider recording a size of 0 (see
 * {@link isProviderDocument}). It goes through the provider's own stream instead.
 */

import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from './openExternal';
import { isAndroidTauriRuntime } from './appVersion';
import { mediaCaptureInUse } from './audioSession';
import { showToast } from '$lib/stores/toast.svelte';
import { m } from '$lib/paraglide/messages';
import { toPortablePicture } from './portablePicture';

/** The web path: hand the object URL to the browser's own download machinery. */
function anchorDownload(url: string, fileName: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.click();
}

/**
 * The extension of a file name, without its dot, or `null` when it has none: `a.mp3` -> `mp3`,
 * `a.tar.gz` -> `gz`, and `Makefile`, `.bashrc` (a dotfile) and `name.` (trailing dot) -> `null`.
 */
export function fileExtension(fileName: string): string | null {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0 || dot === fileName.length - 1) return null;
  return fileName.slice(dot + 1);
}

/**
 * The save dialog's filters for a file name. WHY: Android's `ACTION_CREATE_DOCUMENT` carries a
 * MIME type, and the documents provider only treats the name's extension as an extension when
 * that MIME type matches it. With no filter the dialog asks for the wildcard type, the provider
 * reads `X.mp3` as a bare name, and the second save of it becomes `X.mp3 (1)` - extension lost -
 * instead of `X (1).mp3`. The extension as a filter makes the plugin send the matching type.
 */
export function saveDialogFilters(fileName: string): { name: string; extensions: string[] }[] {
  const extension = fileExtension(fileName);
  return extension ? [{ name: extension, extensions: [extension] }] : [];
}

/**
 * Whether the save dialog's answer is a document owned by a provider (`content://`, Android's
 * `ACTION_CREATE_DOCUMENT`) rather than a path. The URI itself carries the fact: only a provider's
 * own stream may write it (see {@link writeIntoDocument}).
 */
export function isProviderDocument(target: string): boolean {
  return target.startsWith('content://');
}

/**
 * Writes into an Android document through the provider's own stream, opened and closed natively.
 *
 * WHY NOT `writeFile`: `plugin-fs` detaches the descriptor from its `ParcelFileDescriptor`, which
 * tells the provider "closed" before a byte is written. The Downloads provider records the size
 * then - 0 - and keeps it, so the file lists as "0 octet(s)" and an app it is shared to from there
 * (Messenger) refuses it or reads 0 bytes, while the disk holds every byte (Mi 9T, 2026-11-04).
 * The bytes are staged into the app cache exactly as a reel or a shared file is (Android IPC is
 * JSON), then copied by `write_staged_document`, which removes the staged copy on every path.
 */
async function writeIntoDocument(bytes: Uint8Array, target: string): Promise<void> {
  const [{ stageBlob }, { galleryCommand }] = await Promise.all([
    import('$lib/reels/gallery'),
    import('$lib/services/galleryCommands'),
  ]);
  const session = crypto.randomUUID();
  /** Removes the staged copy after a failure, so it does not wait for the next launch. */
  const discardStaged = () =>
    invoke(galleryCommand('discardVideo'), { session }).catch((discardErr: unknown) => {
      console.error('[download] the staged copy was not discarded', discardErr);
    });
  console.debug(`[download] staging ${bytes.byteLength} bytes for a provider document, ${session}`);
  try {
    await stageBlob(session, new Blob([bytes as BlobPart]));
  } catch (err) {
    console.error('[download] staging for the provider document failed', err);
    await discardStaged();
    throw err;
  }
  let written: number;
  let recorded: number | undefined;
  let onDisk: number | undefined;
  try {
    ({ written, recorded, onDisk } = await invoke<{
      written: number;
      recorded?: number;
      onDisk?: number;
    }>(galleryCommand('writeStagedDocument'), { session, uri: target }));
  } catch (err) {
    // The command removes the staged copy on every path it runs; a rejection before it ran
    // (IPC, permission) would leave the copy behind, so discard it here - a no-op otherwise.
    console.error('[download] writing the provider document failed', err);
    await discardStaged();
    throw err;
  }
  // WHAT A PICKER WILL READ BACK: an Android picker's `File` takes its length from the size the
  // provider states, so a document recorded short of what was written is one that, picked again -
  // in Canari's own composer too - reads short or empty (P1 of 1.8.1). Said, never silent.
  if (recorded === undefined) {
    console.warn(
      `[download] the provider took ${written} bytes and states no size for the document`
    );
  } else if (recorded !== written && onDisk === written) {
    // THE FILE IS WHOLE, THE PROVIDER'S RECORD LAGS: its close listener runs on its own thread, so
    // the size asked right after the close can still be the 0 the document was created with (Mi 9T,
    // 2026-12-08: 2122183 bytes written and held, 0 recorded). Not a short file, so not an error; a
    // warning because a picker that reads the record before it catches up still sees it short.
    console.warn(
      `[download] the document holds all ${written} bytes but its provider records ${recorded} when asked right after the close`
    );
  } else if (recorded !== written) {
    console.error(
      `[download] the provider took ${written} bytes but records ${recorded} and the document holds ${onDisk ?? 'an unreadable size'} - it will read back short when picked`
    );
  } else {
    console.debug(
      `[download] the provider's stream took ${written} bytes, closed, and records them`
    );
  }
}

/** What a save came to: nothing (cancelled), or written - `downloadsName` set when it went to Downloads. */
type SaveOutcome =
  | { saved: false }
  | { saved: true; downloadsName?: string; downloadsUri?: string };

/**
 * Android 10+: writes the bytes into the shared Downloads collection under their own name, with no
 * dialog. Returns the name MediaStore kept (a second file of the same name becomes `name (1).ext`),
 * and the `content://` row it published (for the Open action), or `null` when the device has no such
 * collection (Android 9), where the caller falls back to the picker.
 */
async function saveIntoDownloads(
  bytes: Uint8Array,
  fileName: string,
  mime: string
): Promise<{ name: string; uri?: string } | null> {
  const [{ stageBlob, saveStagedDownload }, { galleryCommand }] = await Promise.all([
    import('$lib/reels/gallery'),
    import('$lib/services/galleryCommands'),
  ]);
  const session = crypto.randomUUID();
  const discardStaged = () =>
    invoke(galleryCommand('discardVideo'), { session }).catch((discardErr: unknown) => {
      console.error('[download] the staged copy was not discarded', discardErr);
    });
  console.debug(`[download] saving ${bytes.byteLength} bytes into Downloads, ${session}`);
  try {
    await stageBlob(session, new Blob([bytes as BlobPart]));
    const outcome = await saveStagedDownload(session, fileName, mime);
    if (outcome.status === 'unsupported') {
      console.debug('[download] no Downloads collection on this Android either');
      return null;
    }
    console.debug(`[download] saved into Downloads, ${bytes.byteLength} bytes`);
    return { name: outcome.name, uri: outcome.uri };
  } catch (err) {
    // The command removes the staged copy on every path it runs; a rejection before it ran (staging,
    // IPC, permission) would leave it behind, so discard it here - a no-op otherwise.
    console.error('[download] saving into Downloads failed', err);
    await discardStaged();
    throw err;
  }
}

/**
 * The Tauri path: ASK the member where the file goes (the platform's own save picker: SAF
 * `ACTION_CREATE_DOCUMENT` on Android, the document picker on iOS, the OS save panel on desktop -
 * `plugin-dialog`'s `save`, owner 2026-12-16), then write the bytes there.
 *
 * The one exception is Android while the microphone is in use ({@link mediaCaptureInUse}): the
 * picker would take the app out of the foreground and kill a one-time grant, so the file goes into
 * Downloads with no dialog. The branch is decided from the app's durable state, logged with its
 * reason, and a picker that fails to open is an error, never a reason to switch.
 */
async function writeThroughSaveDialog(
  bytes: Uint8Array,
  fileName: string,
  mime = 'application/octet-stream'
): Promise<SaveOutcome> {
  if (isAndroidTauriRuntime()) {
    const capture = mediaCaptureInUse();
    if (capture.active) {
      console.info(
        `[download] Downloads, no picker: ${capture.reason} (a one-time grant would not survive the picker)`
      );
      const saved = await saveIntoDownloads(bytes, fileName, mime);
      if (saved !== null) {
        return { saved: true, downloadsName: saved.name, downloadsUri: saved.uri };
      }
      console.warn('[download] no Downloads collection on this Android, the picker is used');
    } else {
      console.info(`[download] picker: ${capture.reason}`);
    }
  } else {
    console.info('[download] picker: not Android');
  }
  const { save } = await import('@tauri-apps/plugin-dialog');
  const filters = saveDialogFilters(fileName);
  console.info(`[download] asking where to save "${fileName}", ${bytes.byteLength} bytes`);
  const target = await save({ defaultPath: fileName, filters });
  if (!target) {
    console.info('[download] save picker cancelled, nothing written');
    return { saved: false };
  }

  if (isProviderDocument(target)) {
    await writeIntoDocument(bytes, target);
    console.info(`[download] wrote ${bytes.byteLength} bytes into the picked document`);
    return { saved: true };
  }
  const { writeFile } = await import('@tauri-apps/plugin-fs');
  await writeFile(target, bytes);
  console.info(`[download] wrote ${bytes.byteLength} bytes to the picked location`);
  return { saved: true };
}

/**
 * Writes an already-decrypted object URL to a file chosen by the user.
 *
 * @param url - Object URL of the decrypted bytes.
 * @param fileName - Suggested file name.
 * @returns `true` once written, `false` when the user cancelled the save dialog.
 * @throws When reading the blob or writing the file fails; callers report it.
 */
export async function saveObjectUrlAs(url: string, fileName: string): Promise<boolean> {
  return (await saveObjectUrlOutcome(url, fileName)).saved;
}

async function saveObjectUrlOutcome(url: string, fileName: string): Promise<SaveOutcome> {
  console.debug(`[download] saving "${fileName}" (tauri=${isTauriRuntime()})`);

  if (!isTauriRuntime()) {
    anchorDownload(url, fileName);
    return { saved: true };
  }

  // Read the bytes BEFORE the dialog: the object URL belongs to the caller and the dialog
  // hands control to another activity, which is exactly when a component may unmount.
  const response = await fetch(url);
  return writeThroughSaveDialog(new Uint8Array(await response.arrayBuffer()), fileName);
}

/**
 * {@link saveObjectUrlAs} for a caller that already holds the bytes. It owns the object URL's
 * whole lifetime, so nothing leaks when the download is one of the many that are generated on
 * the spot (an .ics, an .xlsx export, a decrypted vault document).
 */
export async function saveBlobAs(blob: Blob, fileName: string): Promise<boolean> {
  return (await saveBlobOutcome(blob, fileName)).saved;
}

/**
 * A blob's type without its parameters (`text/csv;charset=utf-8` -> `text/csv`), or `undefined` when
 * it has none. The native side takes a bare `type/subtype` and refuses a `;`, which turned every CSV
 * or text export on Android into a failed download.
 */
function bareMime(type: string): string | undefined {
  const bare = type.split(';')[0].trim();
  return bare || undefined;
}

async function saveBlobOutcome(blob: Blob, fileName: string): Promise<SaveOutcome> {
  console.debug(`[download] saving "${fileName}" (tauri=${isTauriRuntime()})`);

  if (!isTauriRuntime()) {
    const url = URL.createObjectURL(blob);
    try {
      anchorDownload(url, fileName);
    } finally {
      // Not immediately: revoking in the same task can beat the browser's own read of the
      // URL the click just queued.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
    return { saved: true };
  }

  return writeThroughSaveDialog(
    new Uint8Array(await blob.arrayBuffer()),
    fileName,
    bareMime(blob.type)
  );
}

/** The Open action of the "saved into Downloads" notice: a refusal (no app for the type) is said. */
async function openSavedDownload(uri: string): Promise<void> {
  console.info('[download] open requested from the Downloads notice');
  try {
    const { openDownload } = await import('$lib/reels/gallery');
    await openDownload(uri);
  } catch (err) {
    console.error('[download] the saved file did not open', err);
    showToast(m.common_download_open_failed(), 'error');
  }
}

/**
 * The reporting wrapper every UI download goes through: a confirmation toast on Tauri (where
 * nothing else signals success - there is no download shelf) and an error toast on failure. A
 * silent failure here is the bug this module exists to remove, so nothing is swallowed
 * without a log.
 *
 * @param source - Either an object URL the caller owns, or the bytes themselves.
 * @param options.photo - The ref is a PHOTO (`isPhotoRef`): a still WebP leaves as a JPEG or PNG
 *   (`toPortablePicture`, owner 2026-12-07). A failed conversion is reported like a failed save and
 *   nothing is written: the WebP is never the fallback. Absent for every file sent as a file.
 */
export async function downloadDecryptedFile(
  source: string | Blob,
  fileName: string,
  options: { photo?: boolean } = {}
): Promise<void> {
  console.info(`[download] start "${fileName}" photo=${options.photo === true}`);
  try {
    let name = fileName;
    let bytes: string | Blob = source;
    if (options.photo) {
      const blob = typeof source === 'string' ? await (await fetch(source)).blob() : source;
      ({ blob: bytes, fileName: name } = await toPortablePicture(blob, fileName));
    }
    const outcome =
      typeof bytes === 'string'
        ? await saveObjectUrlOutcome(bytes, name)
        : await saveBlobOutcome(bytes, name);
    console.info(`[download] outcome saved=${outcome.saved}`);
    if (outcome.saved && isTauriRuntime()) {
      // Downloads is a place the member cannot see being written: say where, and under what name.
      const uri = outcome.downloadsUri;
      showToast(
        outcome.downloadsName
          ? m.common_download_saved_to_downloads({ name: outcome.downloadsName })
          : m.common_download_saved(),
        'info',
        uri
          ? { action: { label: m.common_download_open(), run: () => void openSavedDownload(uri) } }
          : {}
      );
    }
  } catch (err) {
    console.error('[download] failed', err);
    showToast(m.common_download_failed(), 'error');
  }
}
