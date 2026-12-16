import { Log } from '$lib/utils/Log';
import { m } from '$lib/paraglide/messages';
import { showToast } from '$lib/stores/toast.svelte';
import { MediaService } from '$lib/media';
import { rawQueueCeiling, type PreparedMedia } from '$lib/posts/publishQueue/prepareBeforeQueue';
import { preparedMediaPlaceholder } from '$lib/reels/reelFirstFrame';
import { isVideoPrepareError, prepareVideoForUpload } from '$lib/video/prepareVideoForUpload';
import { warnLowerQuality } from '$lib/video/videoDurationLimit';
import { rememberPreparedAtPick } from '$lib/video/preparedAtPick';
import { videoPrepareFailureMessage } from '$lib/video/videoPrepareMessages';
import { assembleFile, type PickedMediaSource } from '$lib/utils/pickedMediaSource';
import {
  inspectPickedFile,
  nativePickedSource,
  PickedFileError,
  releasePickedFile,
} from '$lib/utils/chat/nativePickedFile';
import { nativePick, type NativePickFlow } from '$lib/utils/chat/nativePickState.svelte';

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
 * - a video over `WHOLE_PICK_MAX_BYTES` is ENCODED FROM RANGES (the demuxer asks for the slices it
 *   needs) and the picker hands back the small result, recorded in `preparedAtPick` so no later step
 *   encodes it twice;
 * - anything else over that bound is refused, unread;
 * - the rest is assembled into a `File` slice by slice, and the composers' previews, drafts and chat
 *   staging all take a `File`.
 *
 * THE BOUND IS NOT THE SERVER'S CEILING. The ceiling is a platform setting (200 MB by default since
 * #4868) and assembling a 190 MB pick whole costs the WebView about twice that at the peak (the parts,
 * then the `File`): the same crash class as the 1.8 GB one. 50 MiB is what shipped before the setting
 * (about 100 MB at the peak, which iPhones carried); a video above it is streamed whatever the
 * ceiling, and a document or image above it is refused, as a photo or a PDF that large is not a
 * thing a member attaches from a phone.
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
    readonly reason: 'too-large' | 'prepare-failed' | 'cancelled' | 'refused',
    message: string,
    options?: { cause?: unknown; userMessage?: string }
  ) {
    super(message, options);
    this.userMessage = options?.userMessage;
    this.name = 'PickRefused';
  }

  /** For `refused`: the sentence the member is shown (the caller's own, already localized). */
  readonly userMessage: string | undefined;
}

/**
 * The TYPED way a pick failed, for a log line: `pick-refused:<reason>` (cancelled, too-large,
 * prepare-failed, refused), `picked-file:<kind>` (a read the native side refused) or `unexpected`.
 * Never the message: a distinction carried in prose is one nobody can count.
 */
export function pickFailureKind(error: unknown): string {
  if (error instanceof PickRefused) return `pick-refused:${error.reason}`;
  if (error instanceof PickedFileError) return `picked-file:${error.kind}`;
  return 'unexpected';
}

/** What Rust says of a copy, plus its type: what a caller's {@link PickPrecheck} decides on, before any byte moves. */
interface PickProbe {
  size: number;
  durationMs: number | null;
  type: string;
}

/**
 * A caller's refusal of a pick it could never use, decided from the size and duration alone: the
 * sentence to show, or `null` to take it. It runs BEFORE any encode - a CanaReels pick over the
 * longest a reel may be was once encoded for minutes and only then refused.
 */
export type PickPrecheck = (probe: PickProbe) => string | null;

/**
 * The largest pick assembled whole in the WebView, whatever the upload ceiling says (see the module
 * doc): 50 MiB, the old shipped ceiling.
 */
const WHOLE_PICK_MAX_BYTES = 50 * 1024 * 1024;

/** What one pick-time encode planned, for the ONE lower-quality warning of the batch. */
type PickOutcome = { shortSide: number; reduced: boolean };

/** Encodes a video from its native copy, by ranges, and records the result as prepared. */
async function prepareFromRanges(
  flow: NativePickFlow,
  source: PickedMediaSource,
  limits: { maxPlaintextBytes: number } | null,
  durationMs: number | null,
  outcomes: PickOutcome[]
): Promise<File> {
  Log.i(
    'NativeAttachPicker',
    `compression start: ${source.size} bytes, duration ${durationMs ?? 'unknown'} ms`
  );
  const progress = flow.startPreparing();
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
    rememberPreparedAtPick(prepared, limits?.maxPlaintextBytes);
    outcomes.push({ shortSide: Math.min(video.width, video.height), reduced: video.reduced });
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
 * @param options `flow` is the caller's own progress state; `known` is the name and MIME type when the
 *        caller has them (a share's manifest); `precheck` may refuse the pick before any encode.
 * @throws PickRefused for a pick the member is told about (or that they cancelled), a
 *         `PickedFileError` when a slice could not be read.
 */
export async function fileFromNativePick(
  path: string,
  limits: { maxPlaintextBytes: number } | null,
  options: {
    flow: NativePickFlow;
    known?: { name: string; type: string };
    precheck?: PickPrecheck;
    /** Receives each encode's plan so the caller warns once per batch (see `warnLowerQuality`). */
    outcomes?: PickOutcome[];
  }
): Promise<File> {
  const { flow, known, precheck } = options;
  // A share's manifest already names and types its copies; the picker's paths only carry a name.
  const name = known?.name ?? pickedFileName(path);
  const type = known?.type ?? mimeForPickedName(name);
  const info = await inspectPickedFile(path);
  Log.i(
    'NativeAttachPicker',
    `picked ${type || 'untyped'}: ${info.size} bytes, duration ${info.durationMs ?? 'unknown'} ms`
  );
  const refusal = precheck?.({ size: info.size, durationMs: info.durationMs, type }) ?? null;
  if (refusal !== null) {
    Log.i('NativeAttachPicker', 'a pick refused by its caller before any encode');
    throw new PickRefused('refused', 'refused by the caller before any encode', {
      userMessage: refusal,
    });
  }
  const source = nativePickedSource(path, name, type, info.size);
  // The smaller of the two: a lower server ceiling still wins, a higher one never lets a pick in whole.
  const bound = Math.min(rawQueueCeiling(limits), WHOLE_PICK_MAX_BYTES);
  if (info.size > bound) {
    if (!type.startsWith('video/')) {
      Log.w(
        'NativeAttachPicker',
        `a ${type || 'typeless'} pick of ${info.size} bytes is refused (bound ${bound})`
      );
      throw new PickRefused('too-large', `a ${type || 'typeless'} pick over the bound`);
    }
    Log.i(
      'NativeAttachPicker',
      `a video of ${info.size} bytes over the bound ${bound}: encoded from ranges`
    );
    return prepareFromRanges(flow, source, limits, info.durationMs, options.outcomes ?? []);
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
  options: { single?: boolean; precheck?: PickPrecheck } = {}
): Promise<File[]> {
  const multiple = !options.single;
  Log.i('NativeAttachPicker', `pick start: ${kind}${multiple ? '' : ' (one file)'}`);
  const flow = nativePick.begin();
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
    const outcomes: PickOutcome[] = [];
    let unread = 0;
    let tooLarge = 0;
    const failures: string[] = [];
    const refusals: string[] = [];
    // A cancel is the member's answer for the WHOLE batch, not for the one encode it interrupted.
    let cancelledBatch = false;
    for (const path of paths) {
      if (cancelledBatch) {
        Log.i('NativeAttachPicker', 'a pick left unread: the member cancelled the batch');
        await releasePickedFile(path);
        continue;
      }
      try {
        files.push(
          await fileFromNativePick(path, limits, { flow, precheck: options.precheck, outcomes })
        );
      } catch (error) {
        if (error instanceof PickRefused && error.reason === 'cancelled') {
          Log.i(
            'NativeAttachPicker',
            'the member cancelled a pick: the rest of the batch is dropped'
          );
          cancelledBatch = true;
        } else if (error instanceof PickRefused && error.reason === 'refused') {
          if (error.userMessage) refusals.push(error.userMessage);
          Log.i('NativeAttachPicker', 'a pick was refused by its caller: left out, unencoded');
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
    // ONE toast for the batch, worded by the web pick's own function; the staging step skips what
    // was encoded here (`preparedAtPick`), so a pick is never warned twice.
    warnLowerQuality(outcomes);
    // THE ESSENTIAL IS NEVER LOST SILENTLY (principle 2): 8 of 11 picks vanished and the screen only
    // showed a count. Whatever could not be handed back is said, with how many.
    if (unread > 0) {
      showToast(m.composer_native_pick_unread({ count: unread, total: paths.length }), 'error');
    }
    if (tooLarge > 0) {
      showToast(
        m.chat_media_pick_too_large({
          limit: Math.floor(
            Math.min(rawQueueCeiling(limits), WHOLE_PICK_MAX_BYTES) / (1024 * 1024)
          ),
        }),
        'error'
      );
    }
    for (const message of new Set([...failures, ...refusals])) showToast(message, 'error');
    return files;
  } finally {
    flow.end();
  }
}
