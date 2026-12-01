/**
 * A VIDEO LEAVES WITHOUT ITS POSITION, ITS DEVICE OR ITS DATE (owner, 2026-11-29; principle 1),
 * read in the OUTPUT CONTAINER's bytes, never in the options that were passed.
 *
 * The source is what an Android camera writes: an MP4 whose `moov/udta` holds a `(c)xyz` GPS atom and
 * the maker and model, with creation times in its headers. It goes through mediabunny's own
 * conversion - the muxer `prepareVideoForUpload` drives, with the same container options - and the
 * bytes that come out are walked box by box. The conversion COPIES the packets here (no test engine
 * has WebCodecs, so nothing can be re-encoded): the muxer and its metadata writing are the real
 * ones, which is the half that leaked. The control case shows the leak the default makes, so the
 * reader is proven to see one.
 */
import * as mb from 'mediabunny';
import { metadataLeftIn, strippedOutputTags } from './mp4Metadata';

/** The avcC of a 320x240 baseline stream - enough for the muxer; no frame is decoded here. */
const AVCC = new Uint8Array([
  1, 0x42, 0xc0, 0x1e, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0xc0, 0x1e, 1, 0, 4, 0x68, 0xce, 0x3c, 0x80,
]);

const GPS = '+45.4397+004.3872/';

/** A box: a 32-bit size, a four-character type, a payload. */
function box(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  new DataView(out.buffer).setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i) & 0xff;
  out.set(payload, 8);
  return out;
}

/** A QuickTime "international text" atom: 16-bit length, 16-bit language, the text. */
function textAtom(type: string, text: string): Uint8Array {
  const body = new TextEncoder().encode(text);
  const payload = new Uint8Array(4 + body.length);
  new DataView(payload.buffer).setUint16(0, body.length);
  new DataView(payload.buffer).setUint16(2, 0x15c7);
  payload.set(body, 4);
  return box(type, payload);
}

/**
 * An MP4 as an Android camera writes it: one second of H.264 packets, headers stamped with the
 * recording's date, and a `moov/udta` with `(c)xyz`, `(c)mak` and `(c)mod`. The `moov` is written LAST
 * (`fastStart: false`), so the `udta` appended to it moves no chunk offset.
 */
async function androidCameraMp4(): Promise<Uint8Array<ArrayBuffer>> {
  const output = new mb.Output({
    format: new mb.Mp4OutputFormat({ fastStart: false }),
    target: new mb.BufferTarget(),
  });
  output.setMetadataTags({ creationTime: new Date('2026-11-29T14:30:12Z') });
  const source = new mb.EncodedVideoPacketSource('avc');
  output.addVideoTrack(source, { frameRate: 30 });
  await output.start();
  for (let i = 0; i < 30; i++) {
    await source.add(
      new mb.EncodedPacket(
        new Uint8Array([0, 0, 0, 1, 0x65]),
        i === 0 ? 'key' : 'delta',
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
  const plain = new Uint8Array(output.target.buffer!);

  const udta = box(
    'udta',
    new Uint8Array([
      ...textAtom('©xyz', GPS),
      ...textAtom('©mak', 'Xiaomi'),
      ...textAtom('©mod', 'Mi 9T'),
    ])
  );
  // The moov is the last top-level box: grow it by the udta's length and append the udta.
  const view = new DataView(plain.buffer);
  let at = 0;
  while (at < plain.length) {
    const size = view.getUint32(at);
    const type = String.fromCharCode(...plain.subarray(at + 4, at + 8));
    if (type === 'moov') {
      if (at + size !== plain.length) throw new Error('fixture: moov is not last');
      const out = new Uint8Array(plain.length + udta.length);
      out.set(plain);
      out.set(udta, plain.length);
      new DataView(out.buffer).setUint32(at, size + udta.length);
      return out;
    }
    at += size;
  }
  throw new Error('fixture: no moov');
}

/** Converts `bytes` to the upload's container (fragmented MP4), with or without the stripped tags. */
async function convert(bytes: Uint8Array, strip: boolean): Promise<Uint8Array> {
  const input = new mb.Input({
    source: new mb.BufferSource(bytes as Uint8Array<ArrayBuffer>),
    formats: mb.ALL_FORMATS,
  });
  const output = new mb.Output({
    format: new mb.Mp4OutputFormat({ fastStart: 'fragmented' }),
    target: new mb.BufferTarget(),
  });
  const conversion = await mb.Conversion.init({
    input,
    output,
    showWarnings: false,
    ...(strip ? { tags: strippedOutputTags } : {}),
  });
  expect(conversion.isValid).toBe(true);
  await conversion.execute();
  input.dispose();
  return new Uint8Array(output.target.buffer!);
}

/** Whether `needle` occurs anywhere in `bytes`. */
function contains(bytes: Uint8Array, needle: string): boolean {
  const n = new TextEncoder().encode(needle);
  outer: for (let i = 0; i + n.length <= bytes.length; i++) {
    for (let j = 0; j < n.length; j++) if (bytes[i + j] !== n[j]) continue outer;
    return true;
  }
  return false;
}

describe('a video leaves without its metadata', () => {
  it('the fixture carries what a camera writes, and the reader sees it', async () => {
    const source = await androidCameraMp4();
    const input = new mb.Input({ source: new mb.BufferSource(source), formats: mb.ALL_FORMATS });
    const tags = await input.getMetadataTags();
    input.dispose();
    expect(tags.raw?.['©xyz']).toBe(GPS);
    expect(tags.creationTime?.toISOString()).toBe('2026-11-29T14:30:12.000Z');
    expect(metadataLeftIn(source)).toEqual(
      expect.arrayContaining(['moov/mvhd time', 'moov/udta', 'moov/trak/tkhd time'])
    );
  });

  it('the muxer left to its default COPIES the GPS atom (the leak this closes)', async () => {
    const out = await convert(await androidCameraMp4(), false);
    expect(contains(out, GPS)).toBe(true);
    expect(metadataLeftIn(out).length).toBeGreaterThan(0);
  });

  it('with the stripped tags, the output has no position, device, date or user-data box', async () => {
    const out = await convert(await androidCameraMp4(), true);
    expect(metadataLeftIn(out)).toEqual([]);
    for (const leaked of [GPS, 'Xiaomi', 'Mi 9T', '©xyz']) {
      expect(contains(out, leaked)).toBe(false);
    }
    const input = new mb.Input({
      source: new mb.BufferSource(out as Uint8Array<ArrayBuffer>),
      formats: mb.ALL_FORMATS,
    });
    const tags = await input.getMetadataTags();
    // Still a playable movie: the stream survived, only the description went.
    expect(await input.getPrimaryVideoTrack()).not.toBeNull();
    input.dispose();
    expect(tags.raw ?? {}).toEqual({});
    expect(tags.creationTime ?? null).toBeNull();
  });

  it('names a user-data box and a stamped header wherever they sit', () => {
    const mvhd = box('mvhd', new Uint8Array([0, 0, 0, 0, 0, 0, 0, 7, 0, 0, 0, 0, 0, 0, 0, 0]));
    const trak = box('trak', box('udta', new Uint8Array()));
    const moov = box('moov', new Uint8Array([...mvhd, ...trak]));
    expect(metadataLeftIn(new Uint8Array([...moov, ...box('uuid', new Uint8Array(16))]))).toEqual([
      'moov/mvhd time',
      'moov/trak/udta',
      'uuid',
    ]);
  });

  it('a fresh object per call, so a conversion editing it cannot change the next one', () => {
    expect(strippedOutputTags()).not.toBe(strippedOutputTags());
    expect(strippedOutputTags()).toEqual({ creationTime: null });
  });
});
