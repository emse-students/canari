/**
 * A VIDEO LEAVES WITHOUT ITS POSITION, ITS DEVICE OR ITS DATE (owner, 2026-11-29; principle 1),
 * read in the OUTPUT CONTAINER's bytes, never in the options that were passed.
 *
 * The sources are what the phones write: an Android camera's MP4 (a `(c)xyz` GPS atom, maker and model
 * in `moov/udta`), an iPhone's (the QuickTime `com.apple.quicktime.location.ISO6709` and `model` keys
 * in `moov/meta`), both with named tracks (`trak/udta/name`, which mediabunny copies whatever the
 * tags say) and stamped headers. Each goes through mediabunny's own conversion - the muxer
 * `prepareVideoForUpload` drives, with the same container and the same two steps after it - and the
 * bytes that come out are walked box by box. The conversion COPIES the packets here (no test engine
 * has WebCodecs, so nothing can be re-encoded): the muxer and its metadata writing are the real
 * ones, which is the half that leaked. The control case shows the leak the default makes, so the
 * reader is proven to see one.
 */
import * as mb from 'mediabunny';
import { metadataLeftIn, neutraliseTrackUserData, strippedOutputTags } from './mp4Metadata';
import { box, fullBox, u32, utf8 } from './mp4Box.test-helper';

/** The avcC of a 320x240 baseline stream - enough for the muxer; no frame is decoded here. */
const AVCC = new Uint8Array([
  1, 0x42, 0xc0, 0x1e, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0xc0, 0x1e, 1, 0, 4, 0x68, 0xce, 0x3c, 0x80,
]);

const GPS = '+45.4397+004.3872/';
const IOS_GPS = '+45.4397+004.3872+512.000/';
const VIDEO_NAME = 'Core Media Video';
const AUDIO_NAME = 'Core Media Audio';

/** A QuickTime "international text" atom: 16-bit length, 16-bit language, the text. */
function textAtom(type: string, text: string): Uint8Array {
  const body = utf8(text);
  const head = new Uint8Array(4);
  new DataView(head.buffer).setUint16(0, body.length);
  new DataView(head.buffer).setUint16(2, 0x15c7);
  return box(type, head, body);
}

/** Android's `moov/udta`: position, maker, model. */
const androidUdta = () =>
  box('udta', textAtom('©xyz', GPS), textAtom('©mak', 'Xiaomi'), textAtom('©mod', 'Mi 9T'));

/** An iPhone's `moov/meta`: an `mdta` handler, two QuickTime keys, their UTF-8 values. */
function iosMeta(): Uint8Array {
  const keys = ['com.apple.quicktime.location.ISO6709', 'com.apple.quicktime.model'];
  const values = [IOS_GPS, 'iPhone 12'];
  const hdlr = fullBox('hdlr', 0, u32(0), utf8('mdta'), new Uint8Array(12), new Uint8Array(1));
  const keyBox = fullBox('keys', 0, u32(keys.length), ...keys.map((k) => box('mdta', utf8(k))));
  const ilst = box(
    'ilst',
    ...values.map((v, i) =>
      box(String.fromCharCode(0, 0, 0, i + 1), box('data', u32(1), u32(0), utf8(v)))
    )
  );
  return box('meta', hdlr, keyBox, ilst);
}

/**
 * A camera's MP4: one second of named H.264 packets (and, with `audio`, named AAC packets), headers
 * stamped with the recording's date, and `extra` appended inside the `moov`. The `moov` is written
 * LAST (`fastStart: false`), so what is appended to it moves no chunk offset.
 */
async function cameraMp4(extra: Uint8Array, audio: boolean): Promise<Uint8Array<ArrayBuffer>> {
  const output = new mb.Output({
    format: new mb.Mp4OutputFormat({ fastStart: false }),
    target: new mb.BufferTarget(),
  });
  output.setMetadataTags({ creationTime: new Date('2026-11-29T14:30:12Z') });
  const video = new mb.EncodedVideoPacketSource('avc');
  output.addVideoTrack(video, { frameRate: 30, name: VIDEO_NAME });
  const sound = audio ? new mb.EncodedAudioPacketSource('aac') : null;
  if (sound) output.addAudioTrack(sound, { name: AUDIO_NAME });
  await output.start();
  for (let i = 0; i < 30; i++) {
    await video.add(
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
  if (sound) {
    const frame = 1024 / 44_100;
    for (let i = 0; i * frame < 1; i++) {
      await sound.add(
        new mb.EncodedPacket(new Uint8Array([0x21, 0x10, 0x04]), 'key', i * frame, frame),
        i === 0
          ? {
              decoderConfig: {
                codec: 'mp4a.40.2',
                numberOfChannels: 2,
                sampleRate: 44_100,
                description: new Uint8Array([0x12, 0x10]),
              },
            }
          : undefined
      );
    }
  }
  await output.finalize();
  const plain = new Uint8Array(output.target.buffer!);

  // The moov is the last top-level box: grow it by `extra` and append it.
  const view = new DataView(plain.buffer);
  for (let at = 0; at < plain.length; at += view.getUint32(at)) {
    if (String.fromCharCode(...plain.subarray(at + 4, at + 8)) !== 'moov') continue;
    const size = view.getUint32(at);
    if (at + size !== plain.length) throw new Error('fixture: moov is not last');
    const out = new Uint8Array(plain.length + extra.length);
    out.set(plain);
    out.set(extra, plain.length);
    new DataView(out.buffer).setUint32(at, size + extra.length);
    return out;
  }
  throw new Error('fixture: no moov');
}

/**
 * Converts `bytes` into the upload's container (fragmented MP4). `strip` does what
 * `prepareVideoForUpload` does: the stripped tags, then the track user data blanked in place.
 */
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
  const out = new Uint8Array(output.target.buffer!);
  if (strip) neutraliseTrackUserData(out);
  return out;
}

/** Whether `needle` occurs anywhere in `bytes`, one byte per character (as box types are written). */
function contains(bytes: Uint8Array, needle: string): boolean {
  const n = Array.from(needle, (c) => c.charCodeAt(0) & 0xff);
  outer: for (let i = 0; i + n.length <= bytes.length; i++) {
    for (let j = 0; j < n.length; j++) if (bytes[i + j] !== n[j]) continue outer;
    return true;
  }
  return false;
}

/** Reads `bytes` back through mediabunny: its tags and its tracks' names. */
async function readBack(bytes: Uint8Array) {
  const input = new mb.Input({
    source: new mb.BufferSource(bytes as Uint8Array<ArrayBuffer>),
    formats: mb.ALL_FORMATS,
  });
  const tags = await input.getMetadataTags();
  const tracks = await input.getTracks();
  const names = await Promise.all(tracks.map((t) => t.getName()));
  input.dispose();
  return { tags, names, kinds: tracks.map((t) => t.type) };
}

const SOURCES = [
  {
    phone: 'Android',
    make: () => cameraMp4(androidUdta(), true),
    leaks: [GPS, 'Xiaomi', 'Mi 9T', '©xyz'],
  },
  {
    phone: 'iPhone',
    make: () => cameraMp4(iosMeta(), true),
    leaks: [IOS_GPS, 'iPhone 12', 'com.apple.quicktime.location.ISO6709'],
  },
];

describe('a video leaves without its metadata', () => {
  it.each(SOURCES)('the $phone fixture carries what its camera writes', async ({ make, leaks }) => {
    const source = await make();
    for (const leaked of leaks) expect(contains(source, leaked)).toBe(true);
    const { tags, names } = await readBack(source);
    expect(tags.creationTime?.toISOString()).toBe('2026-11-29T14:30:12.000Z');
    expect(names).toEqual([VIDEO_NAME, AUDIO_NAME]);
    expect(metadataLeftIn(source)).toEqual(
      expect.arrayContaining([
        'moov/mvhd time',
        'moov/trak/tkhd time',
        'moov/trak/mdia/mdhd time',
        'moov/trak/udta',
      ])
    );
  });

  it('the muxer left to its default COPIES the GPS atom and the track names (the leak this closes)', async () => {
    const out = await convert(await SOURCES[0].make(), false);
    expect(contains(out, GPS)).toBe(true);
    expect(contains(out, VIDEO_NAME)).toBe(true);
    expect(metadataLeftIn(out).length).toBeGreaterThan(0);
  });

  it('even with the stripped tags, the muxer still writes the track names into trak/udta', async () => {
    const input = new mb.Input({
      source: new mb.BufferSource(await SOURCES[0].make()),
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
      tags: strippedOutputTags,
    });
    await conversion.execute();
    input.dispose();
    const out = new Uint8Array(output.target.buffer!);
    expect(metadataLeftIn(out)).toEqual(['moov/trak/udta', 'moov/trak/udta']);
    expect(neutraliseTrackUserData(out)).toBe(2);
    expect(metadataLeftIn(out)).toEqual([]);
  });

  it.each(SOURCES)(
    'the $phone clip, stripped: no position, device, date, name or user-data box, still a movie',
    async ({ make, leaks }) => {
      const out = await convert(await make(), true);
      expect(metadataLeftIn(out)).toEqual([]);
      for (const leaked of [...leaks, VIDEO_NAME, AUDIO_NAME]) {
        expect(contains(out, leaked)).toBe(false);
      }
      const { tags, names, kinds } = await readBack(out);
      // Still a playable movie: both streams survived, only the description went.
      expect(kinds).toEqual(['video', 'audio']);
      expect(names).toEqual([null, null]);
      expect(tags.raw ?? {}).toEqual({});
      expect(tags.creationTime ?? null).toBeNull();
    }
  );

  it('names a user-data box and a stamped header wherever they sit, in the four levels it walks', () => {
    const stamped = new Uint8Array([0, 0, 0, 7, 0, 0, 0, 0, 0, 0, 0, 0]);
    const mvhd = fullBox('mvhd', 0, stamped);
    const mdhd = fullBox('mdhd', 0, stamped);
    const trak = box('trak', box('udta'), box('mdia', mdhd, box('meta')));
    const moov = box('moov', mvhd, trak);
    expect(metadataLeftIn(new Uint8Array([...moov, ...box('uuid', new Uint8Array(16))]))).toEqual([
      'moov/mvhd time',
      'moov/trak/udta',
      'moov/trak/mdia/mdhd time',
      'moov/trak/mdia/meta',
      'uuid',
    ]);
  });

  it('blanks a track user-data box in place: same size, a free box, a zeroed payload', () => {
    const trak = box('trak', box('udta', box('name', utf8(VIDEO_NAME))));
    const file = box('moov', trak);
    const before = file.length;
    expect(neutraliseTrackUserData(file)).toBe(1);
    expect(file.length).toBe(before);
    expect(contains(file, VIDEO_NAME)).toBe(false);
    expect(contains(file, 'free')).toBe(true);
    expect(metadataLeftIn(file)).toEqual([]);
  });

  it('a fresh object per call, so a conversion editing it cannot change the next one', () => {
    expect(strippedOutputTags()).not.toBe(strippedOutputTags());
    expect(strippedOutputTags()).toEqual({ creationTime: null });
  });
});
