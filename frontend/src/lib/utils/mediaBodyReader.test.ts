import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BodyInterruptedError, StalledRequestError } from '$lib/mls-client/progressDeadline';
import { BodyStalledError } from '$lib/utils/requestDeadline';
import { MEDIA_BODY_STALL_MS, readBodyUnderProgressDeadline } from './mediaBodyReader';

/** A body the test feeds by hand: `push` delivers a chunk, `end` closes it, nothing else moves. */
function manualBody() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start: (c) => (controller = c) });
  return {
    res: new Response(stream),
    push: (n: number) => controller.enqueue(new Uint8Array(n).fill(7)),
    end: () => controller.close(),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('readBodyUnderProgressDeadline', () => {
  it("reports the request guard's BodyStalledError as the same typed stall, whichever timer wins", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start: (c) => c.error(new BodyStalledError('read', MEDIA_BODY_STALL_MS, 'GET', '/api/m', 5)),
    });
    const err = await readBodyUnderProgressDeadline(new Response(stream)).catch((e) => e);
    expect(err).toBeInstanceOf(BodyInterruptedError);
    expect(err.cause).toBeInstanceOf(StalledRequestError);
  });

  it('interrupts a body that stops after its first chunk, typed, naming the bytes that came', async () => {
    const body = manualBody();
    const read = readBodyUnderProgressDeadline(body.res);
    const outcome = read.catch((e) => e);
    body.push(10);
    await vi.advanceTimersByTimeAsync(MEDIA_BODY_STALL_MS + 1);
    const err = await outcome;
    expect(err).toBeInstanceOf(BodyInterruptedError);
    expect(err.bytesReceived).toBe(10);
    expect(err.cause).toBeInstanceOf(StalledRequestError);
    expect(console.warn).toHaveBeenCalled();
  });

  it('never cuts a slow transfer that keeps delivering: it measures silence, not total time', async () => {
    const body = manualBody();
    const read = readBodyUnderProgressDeadline(body.res);
    // Four chunks, each 20 s after the last: 80 s in all, more than twice the window.
    for (let i = 0; i < 4; i++) {
      body.push(5);
      await vi.advanceTimersByTimeAsync(20_000);
    }
    body.end();
    expect(new Uint8Array(await read)).toHaveLength(20);
  });

  it('lets the holder leaving go up unchanged, not as a stall', async () => {
    const body = manualBody();
    const ctrl = new AbortController();
    const outcome = readBodyUnderProgressDeadline(body.res, MEDIA_BODY_STALL_MS, ctrl.signal).catch(
      (e) => e
    );
    ctrl.abort(new DOMException('gone', 'AbortError'));
    const err = await outcome;
    expect(err).not.toBeInstanceOf(BodyInterruptedError);
    expect(err.name).toBe('AbortError');
  });
});
