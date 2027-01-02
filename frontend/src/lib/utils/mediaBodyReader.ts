import { swallowed } from '$lib/utils/swallowed';
import { BODY_STALL_MS, BodyStalledError } from '$lib/utils/requestDeadline';
import { BodyInterruptedError, StalledRequestError } from '$lib/mls-client/progressDeadline';

/**
 * The longest SILENCE tolerated in a media body. It measures silence, never total time: the timer is
 * re-armed on every chunk, so a slow link that keeps delivering is never cut, whatever the size. A
 * choice, not a measurement; wrong, it cuts a stall late or a very quiet link early, and the retry
 * is one tap. The SAME number as the guard every read body already lives under
 * (`requestDeadline.ts`), which can fire first: its {@link BodyStalledError} is reported here as the
 * same stall, so one failure type reaches the caller whichever timer wins.
 */
export const MEDIA_BODY_STALL_MS = BODY_STALL_MS;

/**
 * Reads a media body to its end under a PROGRESS deadline, because the body is read INSIDE the
 * gate's slot (`mediaBlobCache.requestMedia`): a socket that hangs mid-transfer would otherwise hold
 * a slot - the only large one, for a video - for ever and block every video behind it.
 *
 * - **Silence past `stallMs`** cancels the read, says so on the console as a warning that names the
 *   bytes that did arrive, and throws {@link BodyInterruptedError} (the type the MLS client already
 *   uses for "the answer started and stopped"), its cause a {@link StalledRequestError}. The slot is
 *   freed by the throw.
 * - **The holder leaving** (`signal` aborted) goes up unchanged: an abandoned load is not a stall.
 * - **A body with no stream** (a null-body answer) is read as the platform reads it, the one
 *   capability check this function makes.
 *
 * Same mechanism as `fetchJsonUnderProgressDeadline` (`mls-client/progressDeadline.ts`), applied to
 * bytes instead of JSON: re-armed per arrival, raced against the read so a stream that ignores
 * cancellation cannot leave the read pending.
 */
export async function readBodyUnderProgressDeadline(
  res: Response,
  stallMs: number = MEDIA_BODY_STALL_MS,
  signal?: AbortSignal
): Promise<ArrayBuffer> {
  if (!res.body) return res.arrayBuffer();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fail!: (e: Error) => void;
  const silence = new Promise<never>((_, reject) => (fail = reject));
  // Raced against every read, which takes the rejection; this only covers a stall no race sees.
  silence.catch(() => {});
  const heard = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      fail(new Error('stalled'));
    }, stallMs);
  };
  const onAbort = () =>
    fail(signal?.reason instanceof Error ? signal.reason : new Error('aborted'));
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    heard();
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), silence]);
      if (done) break;
      if (!value) continue;
      bytes += value.byteLength;
      chunks.push(value);
      heard();
    }
  } catch (err) {
    await reader
      .cancel()
      .catch(swallowed('MEDIA', 'cancelling the body reader after a failed read', 'd'));
    if (stalled || err instanceof BodyStalledError) {
      console.warn(
        `[mediaBody] no byte for ${stallMs} ms after ${bytes} byte(s) - the transfer is stopped and its slot freed`
      );
      throw new BodyInterruptedError(bytes, new StalledRequestError(stallMs, true, bytes));
    }
    if (signal?.aborted) throw err;
    console.warn(`[mediaBody] the body stopped after ${bytes} byte(s)`, err);
    throw new BodyInterruptedError(bytes, err);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
  const out = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}
