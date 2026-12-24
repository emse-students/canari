import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UploadAbortedError } from '$lib/utils/uploadXhr';
import { createSalonReelPreparer, type ReelEncode } from './salonReelPrepare';

function raw(name = 'take.webm'): File {
  return new File([new Uint8Array(8)], name, { type: 'video/webm' });
}

const encoded = {
  bytes: new Uint8Array([1, 2, 3]),
  mimeType: 'video/mp4',
  fileName: 'take.mp4',
  width: 540,
  height: 960,
  durationMs: 9000,
};

function opts(signal = new AbortController().signal) {
  return { signal, onProgress: vi.fn() };
}

beforeEach(() => {
  for (const m of ['log', 'debug', 'warn'] as const)
    vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('the one encode of a reel take sent to several salons', () => {
  it('encodes a take ONCE however many salons ask, and hands each the same prepared file', async () => {
    const encode = vi.fn<ReelEncode>().mockResolvedValue(encoded);
    const prepare = createSalonReelPreparer(encode);
    const take = raw();
    const [a, b, c] = await Promise.all([
      prepare(take, opts()),
      prepare(take, opts()),
      prepare(take, opts()),
    ]);
    expect(encode).toHaveBeenCalledTimes(1);
    expect(a.file).toBe(b.file);
    expect(b.file).toBe(c.file);
    expect(a).toMatchObject({ width: 540, height: 960, durationMs: 9000 });
    expect(a.file.type).toBe('video/mp4');
    expect(a.file.size).toBe(3);
  });

  it('a salon that retries its upload later still does not encode again', async () => {
    const encode = vi.fn<ReelEncode>().mockResolvedValue(encoded);
    const prepare = createSalonReelPreparer(encode);
    const take = raw();
    await prepare(take, opts());
    await prepare(take, opts());
    expect(encode).toHaveBeenCalledTimes(1);
  });

  it('two different takes are two encodes', async () => {
    const encode = vi.fn<ReelEncode>().mockResolvedValue(encoded);
    const prepare = createSalonReelPreparer(encode);
    await prepare(raw('a.webm'), opts());
    await prepare(raw('b.webm'), opts());
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it('fans the encoder`s progress out to every salon waiting for it', async () => {
    let report: (fraction: number) => void = () => {};
    let finish: (v: typeof encoded) => void = () => {};
    const encode = vi.fn<ReelEncode>((_file, o) => {
      report = o.onProgress;
      return new Promise((resolve) => (finish = resolve));
    });
    const prepare = createSalonReelPreparer(encode);
    const take = raw();
    const first = opts();
    const second = opts();
    const waiting = Promise.all([prepare(take, first), prepare(take, second)]);
    await vi.waitFor(() => expect(encode).toHaveBeenCalled());
    report(0.4);
    expect(first.onProgress).toHaveBeenCalledWith(0.4);
    expect(second.onProgress).toHaveBeenCalledWith(0.4);
    finish(encoded);
    await waiting;
  });

  it('one salon cancelling does NOT stop the encode the others wait for', async () => {
    let seenSignal: AbortSignal | undefined;
    let finish: (v: typeof encoded) => void = () => {};
    const encode = vi.fn<ReelEncode>((_file, o) => {
      seenSignal = o.signal;
      return new Promise((resolve) => (finish = resolve));
    });
    const prepare = createSalonReelPreparer(encode);
    const take = raw();
    const quitter = new AbortController();
    const quit = prepare(take, opts(quitter.signal));
    const stayer = prepare(take, opts());
    await vi.waitFor(() => expect(encode).toHaveBeenCalled());
    quitter.abort('cancel');
    await expect(quit).rejects.toBeInstanceOf(UploadAbortedError);
    expect(seenSignal?.aborted).toBe(false);
    finish(encoded);
    await expect(stayer).resolves.toMatchObject({ durationMs: 9000 });
  });

  it('the encode stops once EVERY salon has cancelled', async () => {
    let seenSignal: AbortSignal | undefined;
    const encode = vi.fn<ReelEncode>((_file, o) => {
      seenSignal = o.signal;
      return new Promise((_resolve, reject) =>
        o.signal.addEventListener('abort', () => reject(new UploadAbortedError('stopped')))
      );
    });
    const prepare = createSalonReelPreparer(encode);
    const take = raw();
    const one = new AbortController();
    const two = new AbortController();
    const a = prepare(take, opts(one.signal));
    const b = prepare(take, opts(two.signal));
    await vi.waitFor(() => expect(encode).toHaveBeenCalled());
    one.abort('cancel');
    expect(seenSignal?.aborted).toBe(false);
    two.abort('cancel');
    await expect(a).rejects.toBeInstanceOf(UploadAbortedError);
    await expect(b).rejects.toBeInstanceOf(UploadAbortedError);
    expect(seenSignal?.aborted).toBe(true);
  });

  it('a failed encode is forgotten, so a Retry asks the encoder again', async () => {
    const encode = vi
      .fn<ReelEncode>()
      .mockRejectedValueOnce(new Error('cap unreadable'))
      .mockResolvedValue(encoded);
    const prepare = createSalonReelPreparer(encode);
    const take = raw();
    await expect(prepare(take, opts())).rejects.toThrow('cap unreadable');
    await expect(prepare(take, opts())).resolves.toMatchObject({ durationMs: 9000 });
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it('refuses at once for a salon whose attempt was already aborted', async () => {
    const encode = vi.fn<ReelEncode>().mockResolvedValue(encoded);
    const prepare = createSalonReelPreparer(encode);
    const ctl = new AbortController();
    ctl.abort('cancel');
    await expect(prepare(raw(), opts(ctl.signal))).rejects.toBeInstanceOf(UploadAbortedError);
  });

  it('a salon joining an encode whose last waiter just left starts a fresh one', async () => {
    let runs = 0;
    const encode = vi.fn<ReelEncode>((_file, o) =>
      o.signal.aborted || ++runs > 1
        ? Promise.resolve(encoded)
        : new Promise((_, reject) =>
            o.signal.addEventListener('abort', () => reject(new UploadAbortedError('cancel')))
          )
    );
    const prepare = createSalonReelPreparer(encode);
    const take = raw();
    const first = new AbortController();
    const dying = prepare(take, opts(first.signal));
    dying.catch(() => {});
    first.abort('cancel');
    // The stop is on its way when the second salon asks: it must not inherit it.
    const second = await prepare(take, opts());
    expect(second.file.size).toBe(3);
    expect(encode).toHaveBeenCalledTimes(2);
    await expect(dying).rejects.toBeInstanceOf(UploadAbortedError);
  });
});
