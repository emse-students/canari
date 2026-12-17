/**
 * A fragmented MP4 written by the SAME muxer and options `prepareVideoForUpload` uses (mediabunny,
 * `fastStart: 'fragmented'`), so the duration tests read the bytes the app ships: `mvhd` duration 0,
 * no `mehd`, one `moof` a second, an `mfra` at the end.
 */
import * as mb from 'mediabunny';
import { childBoxes } from './mp4Duration';

/** The avcC of a 320x240 baseline stream - enough for the muxer; no frame is decoded here. */
const AVCC = new Uint8Array([
  1, 0x42, 0xc0, 0x1e, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0xc0, 0x1e, 1, 0, 4, 0x68, 0xce, 0x3c, 0x80,
]);

/** `frames` frames at 30 fps, muxed as the app muxes an upload. */
export async function fragmentedMp4(frames: number): Promise<Uint8Array<ArrayBuffer>> {
  const output = new mb.Output({
    format: new mb.Mp4OutputFormat({ fastStart: 'fragmented' }),
    target: new mb.BufferTarget(),
  });
  const source = new mb.EncodedVideoPacketSource('avc');
  output.addVideoTrack(source, { frameRate: 30 });
  await output.start();
  for (let i = 0; i < frames; i++) {
    await source.add(
      new mb.EncodedPacket(
        new Uint8Array([0, 0, 0, 1, 0x65]),
        i % 30 === 0 ? 'key' : 'delta',
        i / 30,
        1 / 30
      ),
      i === 0
        ? {
            decoderConfig: {
              codec: 'avc1.42c01e',
              codedWidth: 320,
              codedHeight: 240,
              description: AVCC,
            },
          }
        : undefined
    );
  }
  await output.finalize();
  return new Uint8Array(output.target.buffer!);
}

/**
 * `movie` with a `free` box of `padBytes` put before every `moof`, so each fragment sits in its own
 * stretch of the file and a segmented stream (1 MiB segments) holds one fragment per segment or so.
 * Every `tfra` `moof_offset` is moved to where its fragment really is, so the `mfra` stays true.
 */
export function spreadFragments(movie: Uint8Array, padBytes: number): Uint8Array<ArrayBuffer> {
  const view = new DataView(movie.buffer, movie.byteOffset, movie.byteLength);
  const top = childBoxes(view, 0, movie.byteLength);
  const moofs = top.filter((b) => b.type === 'moof').length;
  const out = new Uint8Array(movie.byteLength + moofs * padBytes);
  const outView = new DataView(out.buffer);
  const moved = new Map<number, number>();
  let at = 0;
  for (const box of top) {
    if (box.type === 'moof') {
      outView.setUint32(at, padBytes);
      out.set([0x66, 0x72, 0x65, 0x65], at + 4);
      at += padBytes;
      moved.set(box.start, at);
    }
    out.set(movie.subarray(box.start, box.end), at);
    at += box.end - box.start;
  }
  const mfra = childBoxes(outView, 0, out.byteLength).find((b) => b.type === 'mfra')!;
  for (const tfra of childBoxes(outView, mfra.body, mfra.end).filter((b) => b.type === 'tfra')) {
    const wide = out[tfra.body] === 1;
    const sizes = outView.getUint32(tfra.body + 8);
    const count = outView.getUint32(tfra.body + 12);
    const stride =
      (wide ? 16 : 8) + ((sizes >> 4) & 3) + 1 + (((sizes >> 2) & 3) + 1) + ((sizes & 3) + 1);
    for (let k = 0; k < count; k++) {
      const offsetAt = tfra.body + 16 + k * stride + (wide ? 8 : 4);
      const old = wide ? Number(outView.getBigUint64(offsetAt)) : outView.getUint32(offsetAt);
      const now = moved.get(old);
      if (now === undefined) throw new Error(`tfra names ${old}, which is no moof`);
      if (wide) outView.setBigUint64(offsetAt, BigInt(now));
      else outView.setUint32(offsetAt, now);
    }
  }
  return out;
}
