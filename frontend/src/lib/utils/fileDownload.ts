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
 * On Android the picker is NOT `plugin-dialog`'s `save` followed by a write: the result of that dialog is
 * kept in memory only, so a process the OS killed behind the picker (a one-time grant expiring about a
 * minute after it was given) lost it and left the document the picker had created EMPTY, with nothing
 * said (Mi 9T, 2026-12-16). The native `save_staged_document_as` owns the whole save: the bytes wait in a
 * private pending copy, the result is delivered to the recreated activity, the copy is finished or
 * the empty document removed, and what happened is told at the next start ({@link announcePendingSaveOutcome}).
 * It writes through the provider's own stream, never `plugin-fs`, whose write left the Downloads
 * provider recording a size of 0.
 *
 * Android 9 has no Downloads collection: during a call the save WAITS for the call to end, event
 * driven ({@link whenMediaCaptureIdle}), says so, and opens the picker then.
 */

import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from './openExternal';
import { isAndroidTauriRuntime } from './appVersion';
import { mediaCaptureInUse, whenMediaCaptureIdle } from './audioSession';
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
 * What a save came to: nothing (cancelled), written - `downloadsName` set when it went to Downloads -
 * or DEFERRED (Android 9 during a call or a capture: the member was told it will be saved when that
 * ends, and the save reports itself then). `told` is a save whose ending was already said to the
 * member by the other reader of its outcome (see {@link claimOutcome}): nothing more to say.
 */
type SaveOutcome =
  | { saved: false; deferred?: boolean; told?: boolean }
  | { saved: true; downloadsName?: string; downloadsUri?: string; told?: boolean };

/**
 * Says what a finished save gives the member to know: the Downloads name and the Open action when it
 * went to Downloads (a place the member cannot see being written), a plain confirmation otherwise.
 */
function reportSaved(outcome: { downloadsName?: string; downloadsUri?: string }): void {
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
 * THE SAVES ARE SERIAL: the picker's result carries a document and nothing else, so two saves in
 * flight could not be told apart (the second would be written with the first's bytes). The next save
 * starts only when the previous one has ENDED (saved, cancelled or failed), whoever asked, however
 * many deferred saves a call's end wakes in one tick.
 */
let androidSaveQueue: Promise<unknown> = Promise.resolve();
let androidSavesPending = 0;

function enqueueAndroidSave(
  bytes: Uint8Array,
  fileName: string,
  mime: string
): Promise<SaveOutcome> {
  androidSavesPending += 1;
  console.info(
    `[download] "${fileName}" joins the save queue (${androidSavesPending - 1} ahead of it)`
  );
  const run = androidSaveQueue.then(() => saveThroughAndroidPicker(bytes, fileName, mime));
  androidSaveQueue = run
    .catch((err: unknown) => {
      // The caller of `run` reports it; the queue only needs to move on.
      console.debug('[download] a queued save ended in an error, the next one may start', err);
    })
    .finally(() => {
      androidSavesPending -= 1;
    });
  return run;
}

/**
 * After a LIVE answer from the picker: asks the native side for the outcome it recorded for this
 * save and consumes it. `true` when it was still there, so this page is the one to tell the member;
 * `false` when the startup or event reader took it first (a reload or a restart raced the answer),
 * so nothing is said twice. A claim that cannot be made is logged and counts as "tell the member":
 * a second notice is better than none.
 */
async function claimOutcome(session: string): Promise<boolean> {
  try {
    const { takeSaveOutcome } = await import('$lib/reels/gallery');
    const taken = await takeSaveOutcome(session);
    const mine = taken.status !== 'none';
    console.debug(
      `[download] claiming the outcome of ${session}: ${mine ? 'mine' : 'already told'}`
    );
    return mine;
  } catch (err) {
    console.error(
      '[download] the outcome of this save could not be claimed, telling it anyway',
      err
    );
    return true;
  }
}

/**
 * Android: stages the bytes, then hands them to the native save picker, which copies them into the
 * document the member picks and survives the process being killed behind the picker (see the module
 * comment). The provider's size record is checked and said: an Android picker's `File` takes its
 * length from it, so a document recorded short reads back short or empty when it is picked again
 * (P1 of 1.8.1).
 */
async function saveThroughAndroidPicker(
  bytes: Uint8Array,
  fileName: string,
  mime: string
): Promise<SaveOutcome> {
  const [{ stageBlob, saveStagedDocumentAs }, { galleryCommand }] = await Promise.all([
    import('$lib/reels/gallery'),
    import('$lib/services/galleryCommands'),
  ]);
  const session = crypto.randomUUID();
  /** Removes the staged copy after a failure, so it does not wait for the next launch. */
  const discardStaged = () =>
    invoke(galleryCommand('discardVideo'), { session }).catch((discardErr: unknown) => {
      console.error('[download] the staged copy was not discarded', discardErr);
    });
  console.info(
    `[download] asking where to save "${fileName}", ${bytes.byteLength} bytes, ${session}`
  );
  try {
    await stageBlob(session, new Blob([bytes as BlobPart]));
  } catch (err) {
    console.error('[download] staging for the save picker failed', err);
    await discardStaged();
    throw err;
  }
  let answer: Awaited<ReturnType<typeof saveStagedDocumentAs>>;
  try {
    answer = await saveStagedDocumentAs(session, fileName, mime);
  } catch (err) {
    // The command removes the staged copy on every path it runs; a rejection before it ran (IPC,
    // permission) would leave it behind, so discard it here - a no-op otherwise.
    console.error('[download] the save through the picker failed', err);
    await discardStaged();
    throw err;
  }
  if (answer.status === 'cancelled') {
    console.info('[download] save picker cancelled, nothing written');
    return { saved: false };
  }
  if (answer.status === 'busy') {
    // The queue makes this unreachable: reaching it means another save was started behind its back.
    console.error('[download] the native side already holds another save, this one was refused');
    await discardStaged();
    throw new Error('download: another save is in flight');
  }
  const mine = await claimOutcome(session);
  if (answer.status === 'overwrite_lost') {
    console.error('[download] the copy failed halfway into a document that held content');
    if (!mine) return { saved: false, told: true };
    showToast(m.common_download_overwrite_lost(), 'error');
    return { saved: false, told: true };
  }
  if (answer.status === 'failed') {
    console.error('[download] the copy into the picked document failed');
    if (!mine) return { saved: false, told: true };
    throw new Error('download: the copy into the picked document failed');
  }
  if (!mine) {
    console.info('[download] the save was already told by the outcome reader');
    return { saved: true, told: true };
  }
  const { written, recorded, onDisk } = answer;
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
  console.info(`[download] wrote ${bytes.byteLength} bytes into the picked document`);
  return { saved: true };
}

/**
 * Android 9 (no Downloads collection) while a call or a capture holds a one-time grant: the picker
 * would end the process, so the save waits. The member is told now; the picker opens on the EVENT
 * that ends the call or the capture, and the outcome is reported then, like any save.
 */
function deferSaveUntilCaptureEnds(bytes: Uint8Array, fileName: string, mime: string): void {
  console.info(
    `[download] "${fileName}" waits for the call or capture to end (no Downloads on this Android)`
  );
  showToast(m.common_download_after_capture(), 'info');
  // A page that closes while a save waits loses it (the bytes live only in this page): say so in the
  // log, the one place the loss can still be seen.
  const onPageHide = () => {
    console.warn(
      `[download] a deferred save was dropped: the page closed before "${fileName}" was saved`
    );
  };
  window.addEventListener('pagehide', onPageHide);
  void whenMediaCaptureIdle()
    .then(async () => {
      window.removeEventListener('pagehide', onPageHide);
      console.info(`[download] the capture ended, asking where to save "${fileName}"`);
      const outcome = await enqueueAndroidSave(bytes, fileName, mime);
      if (outcome.saved && !outcome.told) reportSaved(outcome);
    })
    .catch((err: unknown) => {
      window.removeEventListener('pagehide', onPageHide);
      console.error('[download] the deferred save failed', err);
      showToast(m.common_download_failed(), 'error');
    });
}

/**
 * The Tauri path: ASK the member where the file goes (the platform's own save picker: SAF
 * `ACTION_CREATE_DOCUMENT` on Android through {@link saveThroughAndroidPicker}, the document picker on
 * iOS and the OS save panel on desktop through `plugin-dialog`'s `save`, owner 2026-12-16), then
 * write the bytes there.
 *
 * The one exception is Android while a call or a capture is in use ({@link mediaCaptureInUse}): the
 * picker would take the app out of the foreground and kill a one-time grant, so the file goes into
 * Downloads with no dialog, or, where Downloads does not exist (Android 9), waits for the capture to
 * end. The branch is decided from the app's durable state, logged with its reason, and a picker that
 * fails to open is an error, never a reason to switch.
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
      deferSaveUntilCaptureEnds(bytes, fileName, mime);
      return { saved: false, deferred: true };
    }
    console.info(`[download] picker: ${capture.reason}`);
    return enqueueAndroidSave(bytes, fileName, mime);
  }
  console.info('[download] picker: not Android');
  const { save } = await import('@tauri-apps/plugin-dialog');
  const filters = saveDialogFilters(fileName);
  console.info(`[download] asking where to save "${fileName}", ${bytes.byteLength} bytes`);
  const target = await save({ defaultPath: fileName, filters });
  if (!target) {
    console.info('[download] save picker cancelled, nothing written');
    return { saved: false };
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
    // A typed refusal (the row is not one this app saved) is told apart from "no app handles it".
    const refused = (err as { fault?: string } | null)?.fault === 'refused';
    console.error(`[download] the saved file did not open (refused=${refused})`, err);
    showToast(
      refused ? m.common_download_open_refused() : m.common_download_open_failed(),
      'error'
    );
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
    console.info(
      `[download] outcome saved=${outcome.saved}${!outcome.saved && outcome.deferred ? ' deferred' : ''}`
    );
    if (outcome.saved && isTauriRuntime() && !outcome.told) reportSaved(outcome);
  } catch (err) {
    console.error('[download] failed', err);
    showToast(m.common_download_failed(), 'error');
  }
}
