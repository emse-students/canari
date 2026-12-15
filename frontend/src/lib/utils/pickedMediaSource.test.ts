import { describe, expect, it } from 'vitest';
import {
  ASSEMBLY_CHUNK_BYTES,
  assembleFile,
  customSourceOptions,
  readRange,
  type PickedMediaSource,
} from './pickedMediaSource';

/** A source of a declared size that records each slice asked and answers zeros (never allocates the whole). */
function recordingSource(size: number) {
  const asked: Array<[number, number]> = [];
  const source: PickedMediaSource = {
    size,
    type: 'video/mp4',
    name: 'v.mp4',
    slice: (start, end) => ({
      arrayBuffer: async () => {
        asked.push([start, end]);
        return new ArrayBuffer(Math.max(0, Math.min(end, size) - start));
      },
    }),
  };
  return { source, asked };
}

describe('PickedMediaSource', () => {
  it('a web File satisfies it as it is', async () => {
    const file = new File([new Uint8Array([1, 2, 3, 4])], 'a.bin', { type: 'application/x-test' });
    const source: PickedMediaSource = file;
    expect([...(await readRange(source, 1, 3))]).toEqual([2, 3]);
  });

  it('customSourceOptions reads by the range the demuxer asks, and reports the declared size', async () => {
    const { source, asked } = recordingSource(1_800_000_000);
    const options = customSourceOptions(source);
    expect(await options.getSize()).toBe(1_800_000_000);
    const bytes = await options.read(10, 4106);
    expect(bytes.byteLength).toBe(4096);
    expect(asked).toEqual([[10, 4106]]);
  });

  it('assembleFile reads in bounded chunks and keeps name, type and every byte', async () => {
    const size = 3 * ASSEMBLY_CHUNK_BYTES + 5;
    const { source, asked } = recordingSource(size);
    const file = await assembleFile(source, 'v.mp4');
    expect(file.size).toBe(size);
    expect(file.type).toBe('video/mp4');
    expect(Math.max(...asked.map(([s, e]) => e - s))).toBeLessThanOrEqual(ASSEMBLY_CHUNK_BYTES);
    expect(asked).toHaveLength(4);
  });

  it('assembleFile stops when aborted', async () => {
    const { source } = recordingSource(2 * ASSEMBLY_CHUNK_BYTES);
    const controller = new AbortController();
    controller.abort();
    await expect(assembleFile(source, 'v.mp4', { signal: controller.signal })).rejects.toThrow(
      /aborted/
    );
  });
});
