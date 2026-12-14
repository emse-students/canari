import { Log } from '$lib/utils/Log';
import { m } from '$lib/paraglide/messages';
import { showToast } from '$lib/stores/toast.svelte';
import { MediaService } from '$lib/media';
import { rawQueueCeiling, type PreparedMedia } from '$lib/posts/publishQueue/prepareBeforeQueue';
import { preparedMediaPlaceholder } from '$lib/reels/reelFirstFrame';
import { isVideoPrepareError, prepareVideoForUpload } from '$lib/video/prepareVideoForUpload';
import { rememberPreparedAtPick } from '$lib/video/preparedAtPick';
import { videoPrepareFailureMessage } from '$lib/video/videoPrepareMessages';
import { assembleFile, type PickedMediaSource } from '$lib/utils/pickedMediaSource';
import {
  inspectPickedFile,
  nativePickedSource,
  releasePickedFile,
} from '$lib/utils/chat/nativePickedFile';
import { nativePick } from '$lib/utils/chat/nativePickState.svelte';

/**
 * THE iOS APP'S PHOTO LIBRARY AND DOCUMENT PICKER, OPENED NATIVELY - so the composer's menu is the
 * only menu (see `attachSources.ts` for why a file input cannot do it on iOS).
 *
 * `tauri-plugin-dialog`'s `open` presents `PHPickerViewController` for `pickerMode: 'media'` and
 * `UIDocumentPickerViewController` (as a copy) otherwise, and returns where it COPIED each pick.
 *
 * A PICK NEVER CROSSES INTO THE WEBVIEW WHOLE (2026-12-14). It did - one `take_picked_file` returned
 * the copy's bytes in one IPC body - and a 3:36 4K60 video (1.8 GB) killed the WebContent process, so
 * the page rebooted before anything could compress it. Now each copy is a HANDLE: Rust says its size
 * and duration first (`inspect_picked_file`), the page reads it by ranges (`nativePickedFile.ts`),
 * and releases it when done. What becomes of it is decided from the size, known before a byte moves:
 *
 * - a video over the upload ceiling is ENCODED FROM RANGES (the demuxer asks for the slices it
 *   needs) and the picker hands back the small result, recorded in `preparedAtPick` so no later step
 *   encodes it twice;
 * - anything else over the ceiling is refused, unread (a document the server would refuse anyway);
 * - the rest is assembled into a `File` slice by slice: at most the ceiling (50 MB on the shipped
 *   servers), the size the queue keeps whole on the device regardless (`prepareBeforeQueue.ts`),
 *   and the composers' previews, drafts and chat staging all take a `File`.
 *
 * The `File` is named as the picker named it, typed from its extension - the picker hands no MIME
 * type, and the rest of the pipeline reads `file.type` exactly as it does for an input's files.
 */

/** Extension -> MIME for what the two pickers hand back. An unknown one stays `''`, as a browser leaves it. */
const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  mov: 'video/quicktime',
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  zip: 'application/zip',
  txt: 'text/plain',
};

/** The last path segment of a picked path or `file://` URL, percent-decoded. */
export function pickedFileName(path: string): string {
  const last = path.split(/[\\/]/).pop() ?? path;
  try {
    return decodeURIComponent(last);
  } catch {
    console.warn(`[NativeAttachPicker] a picked name is not percent-encoded text, kept as is`);
    return last;
  }
}

/** The MIME type of a picked file, from its extension. */
export function mimeForPickedName(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return '';
  return MIME_BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? '';
}

/** The way a pick that cannot be handed back ended, for ONE file - typed at the throw. */
class PickRefused extends Error {
  constructor(
    readonly reason: 'too-large' | 'prepare-failed' | 'cancelled',
    message: string,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = 'PickRefused';
  }
}

/** Encodes a video from its native copy, by ranges, and records the result as prepared. */
async function prepareFromRanges(
  source: PickedMediaSource,
  limits: { maxPlaintextBytes: number } | null,
  durationMs: number | null
): Promise<File> {
  Log.i(
    'NativeAttachPicker',
    `compression start: ${source.size} bytes, duration ${durationMs ?? 'unknown'} ms`
  );
  const progress = nativePick.startPreparing();
  const started = performance.now();
  try {
    const video = await prepareVideoForUpload(source, {
      maxBytes: limits?.maxPlaintextBytes,
      onProgress: progress.onProgress,
      signal: progress.signal,
    });
    const placeholder = await preparedMediaPlaceholder(video.file);
    const prepared: PreparedMedia = {
      file: video.file,
      dims: { width: video.width, height: video.height },
      durationMs: Math.round(video.durationSeconds * 1000),
      ...(placeholder ? { placeholder } : {}),
      ...(video.loudness ? { loudness: video.loudness } : {}),
    };
    rememberPreparedAtPick(prepared);
    Log.i(
      'NativeAttachPicker',
      `compression end: ${video.sourceBytes} -> ${video.outputBytes} bytes in ${Math.round(performance.now() - started)} ms`
    );
    return video.file;
  } catch (error) {
    if (isVideoPrepareError(error)) {
      throw new PickRefused(
        error.fault === 'aborted' ? 'cancelled' : 'prepare-failed',
        `video preparation ended: ${error.fault}`,
        { cause: error }
      );
    }
    throw error;
  }
}

/**
 * Turns one native copy into the `File` a composer takes - see the module doc for the three outcomes.
 *
 * @param known The name and MIME type when the caller has them (a share's manifest).
 * @throws PickRefused for a pick the member is told about (or that they cancelled), a
 *         `PickedFileError` when a slice could not be read.
 */
export async function fileFromNativePick(
  path: string,
  limits: { maxPlaintextBytes: number } | null,
  known?: { name: string; type: string }
): Promise<File> {
  // A share's manifest already names and types its copies; the picker's paths only carry a name.
  const name = known?.name ?? pickedFileName(path);
  const type = known?.type ?? mimeForPickedName(name);
  const info = await inspectPickedFile(path);
  Log.i(
    'NativeAttachPicker',
    `picked ${type || 'untyped'}: ${info.size} bytes, duration ${info.durationMs ?? 'unknown'} ms`
  );
  const source = nativePickedSource(path, name, type, info.size);
  const ceiling = rawQueueCeiling(limits);
  if (info.size > ceiling) {
    if (!type.startsWith('video/')) {
      throw new PickRefused('too-large', `a ${type || 'typeless'} pick over the ceiling`);
    }
    return prepareFromRanges(source, limits, info.durationMs);
  }
  return assembleFile(source, name);
}

/**
 * Opens the native picker and resolves with what was picked - `[]` when the reader cancelled. A pick
 * that cannot be handed back is said (a toast per kind, with how many), left out, and the others
 * still arrive. Every copy is released whatever became of it.
 *
 * `single` lets a caller that keeps one file (the CanaReels gallery) make the picker offer one, so
 * nothing it would throw away is ever read.
 */
export async function pickNatively(
  kind: 'library' | 'files',
  options: { single?: boolean } = {}
): Promise<File[]> {
  const multiple = !options.single;
  Log.i('NativeAttachPicker', `pick start: ${kind}${multiple ? '' : ' (one file)'}`);
  nativePick.begin();
  try {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const picked =
      kind === 'library'
        ? await open({ multiple, pickerMode: 'media' })
        : await open({ multiple, fileAccessMode: 'copy' });
    const paths = picked === null ? [] : Array.isArray(picked) ? picked : [picked];
    Log.i('NativeAttachPicker', `${kind}: ${paths.length} path(s) returned`);
    if (paths.length === 0) return [];
    // `null` is a server that could not be asked: `rawQueueCeiling` then says so and falls back.
    const limits = await new MediaService().uploadLimits();
    const files: File[] = [];
    let unread = 0;
    let tooLarge = 0;
    const failures: string[] = [];
    for (const path of paths) {
      try {
        files.push(await fileFromNativePick(path, limits));
      } catch (error) {
        if (error instanceof PickRefused && error.reason === 'cancelled') {
          Log.i('NativeAttachPicker', 'the member cancelled a pick');
        } else if (error instanceof PickRefused && error.reason === 'too-large') {
          tooLarge += 1;
          Log.i('NativeAttachPicker', 'a pick is over the upload ceiling: left out, unread');
        } else if (error instanceof PickRefused && isVideoPrepareError(error.cause)) {
          const message = videoPrepareFailureMessage(error.cause);
          if (message) failures.push(message);
          console.error(`[NativeAttachPicker] a video could not be prepared: ${error.cause.fault}`);
        } else {
          unread += 1;
          const cause =
            error instanceof Error
              ? `${error.name}:${(error as { kind?: string }).kind ?? ''}`
              : 'unknown';
          console.error(`[NativeAttachPicker] a picked file could not be read: ${cause}`);
        }
      } finally {
        await releasePickedFile(path);
      }
    }
    Log.i('NativeAttachPicker', `${files.length} of ${paths.length} handed back`);
    // THE ESSENTIAL IS NEVER LOST SILENTLY (principle 2): 8 of 11 picks vanished and the screen only
    // showed a count. Whatever could not be handed back is said, with how many.
    if (unread > 0) {
      showToast(m.composer_native_pick_unread({ count: unread, total: paths.length }), 'error');
    }
    if (tooLarge > 0) {
      showToast(
        m.chat_media_pick_too_large({
          limit: Math.floor(rawQueueCeiling(limits) / (1024 * 1024)),
        }),
        'error'
      );
    }
    for (const message of new Set(failures)) showToast(message, 'error');
    return files;
  } finally {
    nativePick.end();
  }
}
