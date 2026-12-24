/**
 * THE ONE ENCODE OF A REEL TAKE SENT TO SEVERAL SALONS (reels-in-chat 15.1, RC-8).
 *
 * A take sent to N salons becomes N salon attachments (a salon has no MLS group, so no shared outbox
 * take, and each one uploads the file its message names). Each would encode the raw take at the chat
 * profile on its own - N encodes of the same bytes behind the one encoder lease. This module runs the
 * encode ONCE per raw `File` and hands every attachment the same prepared file.
 *
 * - The encode is shared by identity of the raw `File` (the press hands every salon the same one).
 * - One attachment's cancel never stops the others' encode: it aborts only when EVERY waiter has
 *   aborted (a count of waiters, never a clock).
 * - A failed encode is forgotten, so a Retry asks the encoder again; a prepared one is kept for the
 *   life of the raw file, so a salon that retries its UPLOAD never encodes twice.
 */
import { MediaKind } from '$lib/proto/codec';
import { UploadAbortedError } from '$lib/utils/uploadXhr';
import type { PrepareReelOptions, PreparedSalonReel } from '$lib/utils/chat/salonAttachmentSend';
import type { PreparedOutboxMedia } from '$lib/utils/chat/outbox';

/** Runs the real encode of one raw take (injectable: a test counts the runs). */
export type ReelEncode = (
  file: File,
  opts: PrepareReelOptions
) => Promise<PreparedOutboxMedia & { durationMs?: number }>;

interface SharedEncode {
  promise: Promise<PreparedSalonReel>;
  controller: AbortController;
  waiters: number;
  progress: Set<(fraction: number) => void>;
}

/**
 * Builds a preparer that encodes each distinct raw `File` once through `encode`.
 *
 * @returns the `prepareReel` of a salon attachment (`SalonAttachmentDeps.prepareReel`).
 */
export function createSalonReelPreparer(
  encode: ReelEncode
): (file: File, opts: PrepareReelOptions) => Promise<PreparedSalonReel> {
  const shared = new WeakMap<File, SharedEncode>();

  function start(file: File): SharedEncode {
    const controller = new AbortController();
    const progress = new Set<(fraction: number) => void>();
    const run: SharedEncode = {
      controller,
      waiters: 0,
      progress,
      promise: encode(file, {
        signal: controller.signal,
        onProgress: (fraction) => {
          for (const report of progress) report(fraction);
        },
      }).then((prepared) => ({
        file: new File([prepared.bytes as BlobPart], prepared.fileName ?? 'reel', {
          type: prepared.mimeType,
        }),
        ...(prepared.width ? { width: prepared.width } : {}),
        ...(prepared.height ? { height: prepared.height } : {}),
        durationMs: prepared.durationMs ?? 1,
        ...(prepared.loudness ? { loudness: prepared.loudness } : {}),
      })),
    };
    // A failed encode is forgotten at once, so the next ask runs the encoder again.
    run.promise.catch((error: unknown) => {
      if (shared.get(file) === run) shared.delete(file);
      console.warn(`[reel-salon] the shared encode of ${file.size} bytes failed:`, error);
    });
    shared.set(file, run);
    return run;
  }

  return async (file, opts) => {
    // Asked of an attempt already cancelled: no encode is started for nobody.
    if (opts.signal.aborted) throw new UploadAbortedError(opts.signal.reason);
    let run = shared.get(file);
    if (run?.controller.signal.aborted) {
      // Its last waiter left and the stop is on its way: this ask must not inherit that stop.
      console.debug(
        `[reel-salon] the shared encode of ${file.size} bytes is stopping - a new one starts`
      );
      shared.delete(file);
      run = undefined;
    }
    if (run) {
      console.debug(`[reel-salon] a take of ${file.size} bytes joins the encode already made`);
    } else {
      console.debug(`[reel-salon] encoding a take of ${file.size} bytes (once for every salon)`);
      run = start(file);
    }
    const encoding = run;
    encoding.waiters += 1;
    encoding.progress.add(opts.onProgress);
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => {
        encoding.waiters -= 1;
        if (encoding.waiters <= 0) {
          console.debug('[reel-salon] every waiter left: the encode is stopped');
          encoding.controller.abort(opts.signal.reason);
        }
        reject(new UploadAbortedError(opts.signal.reason));
      };
      opts.signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([encoding.promise, aborted]);
    } finally {
      encoding.progress.delete(opts.onProgress);
      if (onAbort) opts.signal.removeEventListener('abort', onAbort);
    }
  };
}

/**
 * The real encode: the DM outbox's own preparation of a raw chat-reel take
 * (`prepareQueuedChatReel`: chat profile, the server's chat cap, the shared encoder lease).
 */
export const encodeChatReelTake: ReelEncode = async (file, opts) => {
  const { prepareQueuedChatReel } = await import('$lib/utils/chat/prepareQueuedChatReel');
  return prepareQueuedChatReel(
    {
      kind: MediaKind.MEDIA_KIND_VIDEO,
      mimeType: file.type,
      size: file.size,
      fileName: file.name,
      prepare: 'chat-reel',
      fileBytes: new Uint8Array(await file.arrayBuffer()),
    },
    opts
  );
};

/** The preparer the messaging layer hands to every salon reel attachment (one per page life). */
export const prepareSalonReel = createSalonReelPreparer(encodeChatReelTake);
