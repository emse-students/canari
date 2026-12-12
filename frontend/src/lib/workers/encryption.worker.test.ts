// @vitest-environment happy-dom
/**
 * The E2E worker's Opus witness (2026-10-19): a plaintext audio payload that is not an Opus packet
 * is NAMED, with its side, and a receiver payload that decrypts a second time is named as a double
 * encryption. The worker is loaded for real; only the transform streams and the frame class are
 * stand-ins, because no test engine has `RTCRtpScriptTransform`.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readKeyId, writeKeyId } from '../utils/callFrameAad';

type Metadata = { payloadType?: number; mimeType?: string; rtpTimestamp?: number };
const OPUS_METADATA = (): Metadata => ({ payloadType: 111, mimeType: 'audio/opus' });
/** What every frame's `getMetadata` answers; a test swaps it and `afterEach` restores it. */
let metadata: () => Metadata = OPUS_METADATA;

/** Named like the engine's class; the worker takes the kind from the transform's options instead. */
class RTCEncodedAudioFrame {
  constructor(public data: ArrayBuffer) {}
  getMetadata() {
    return metadata();
  }
}

/** The caller's SEND key (bytes 1..32) and the callee's (33..64): one per direction. */
const CALLER_KEY = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const CALLEE_KEY = Uint8Array.from({ length: 32 }, (_, i) => i + 33);
const posted: Array<Record<string, unknown>> = [];
/** The caller's send key, held by the test: what the worker as CALLEE must open. */
let key: CryptoKey;

type Scope = typeof globalThis & {
  onrtctransform: ((e: Event) => void) | null;
  onmessage: ((e: MessageEvent) => Promise<void> | void) | null;
};
const scope = globalThis as Scope;

beforeAll(async () => {
  vi.spyOn(globalThis, 'postMessage').mockImplementation(((msg: Record<string, unknown>) => {
    posted.push(msg);
  }) as typeof globalThis.postMessage);
  await import('./encryption.worker');
  await keyAs('caller');
  expect(posted.some((m) => m.type === 'keyReady')).toBe(true);
  key = await crypto.subtle.importKey('raw', CALLER_KEY, { name: 'AES-GCM' }, false, ['encrypt']);
  // The engine's first AES-GCM call is a cold path too: paid HERE, so no test is the one that pays it.
  await encrypt(new Uint8Array(1));
  // WHY THIS HOOK, AND ITS OWN BUDGET: every test of the file is a few ms (measured 2026-11-23, alone
  // and with sixteen busy loops beside it: none above 0.2 s), so a loaded run's 5 s timeout never
  // belonged to an assertion - it belonged to whichever test came first and paid the worker module's
  // load and the first key. That cost is setup; it gets a budget of its own, and the tests keep the
  // default one.
}, 60_000);

/**
 * Keys the worker as one end of the call (`utils/callKeys.ts`): the caller sends with the caller
 * key and opens with the callee's, the callee the reverse. The SAME worker plays both ends of a
 * round trip by being re-keyed between its sender run and its receiver run.
 */
async function keyAs(role: 'caller' | 'callee') {
  const [send, receive] = role === 'caller' ? [CALLER_KEY, CALLEE_KEY] : [CALLEE_KEY, CALLER_KEY];
  await scope.onmessage!({
    data: { type: 'setKeys', send: send.slice().buffer, receive: receive.slice().buffer },
  } as MessageEvent);
}

afterEach(() => {
  posted.length = 0;
  metadata = OPUS_METADATA;
});

async function encrypt(
  plain: Uint8Array<ArrayBuffer>,
  iv = crypto.getRandomValues(new Uint8Array(12))
): Promise<Uint8Array<ArrayBuffer>> {
  const c = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('canari-call-v2|audio') },
      key,
      plain
    )
  );
  const out = new Uint8Array(12 + c.length);
  out.set(iv);
  out.set(c, 12);
  return out;
}

/** A video frame: the worker reads `video` from this class name, as from the engine's. */
class RTCEncodedVideoFrame extends RTCEncodedAudioFrame {}

/**
 * Runs frames through one transform of the worker and returns what it forwarded. A SENDER runs as
 * the caller and a RECEIVER as the callee (`keyAs`), so what one run sealed the next one opens.
 * The kind is the page's, in the options, as `CallService` passes it: video for a video frame
 * class unless `kind` overrides it (`null` = a transform the page gave no kind). A video transform
 * carries the codec its transceiver is held to - VP8, as `CallService.holdVideoToVp8` holds every
 * one - unless `videoCodec` overrides it (`null` = none held).
 */
async function run(
  side: 'sender' | 'receiver',
  payloads: Uint8Array[],
  epoch?: number,
  Frame: typeof RTCEncodedAudioFrame = RTCEncodedAudioFrame,
  kind: string | null = Frame === RTCEncodedVideoFrame ? 'video' : 'audio',
  role: 'caller' | 'callee' = side === 'sender' ? 'caller' : 'callee',
  videoCodec: string | null = kind === 'video' ? 'video/VP8' : null
): Promise<Uint8Array[]> {
  await keyAs(role);
  const input = new ReadableStream({
    start(c) {
      for (const p of payloads) c.enqueue(new Frame(p.slice().buffer));
      c.close();
    },
  });
  const out: Uint8Array[] = [];
  let done!: () => void;
  const finished = new Promise<void>((r) => (done = r));
  const writable = new WritableStream<RTCEncodedAudioFrame>({
    write(f) {
      out.push(new Uint8Array(f.data));
    },
    close() {
      done();
    },
  });
  scope.onrtctransform!({
    transformer: {
      readable: input,
      writable,
      options: { side, epoch, kind, videoCodec: videoCodec ?? undefined },
    },
  } as unknown as Event);
  await finished;
  return out;
}

/** A 20 ms CELT-only Opus packet (config 31, code 0) - what an encoder emits. */
const opus = () => Uint8Array.from([31 << 3, ...Array.from({ length: 80 }, () => 7)]);
/** Not Opus by rule R3: code 1 needs an even remainder. */
const notOpus = () => Uint8Array.from([(31 << 3) | 1, 1, 2, 3]);

describe('encryption.worker - the Opus witness', () => {
  it('says nothing about a valid Opus packet, either side', async () => {
    const sent = await run('sender', [opus()]);
    await run('receiver', sent);
    expect(posted.filter((m) => m.type === 'opusInvalid' || m.type === 'doubleEncrypted')).toEqual(
      []
    );
  });

  it('says nothing about an empty DTX frame - the encoder sending nothing is not a bad packet', async () => {
    const sent = await run('sender', [new Uint8Array(0)]);
    await run('receiver', sent);
    expect(posted.filter((m) => m.type === 'opusInvalid')).toEqual([]);
  });

  it('names a non-Opus payload on the SENDER, before encrypting, and still sends it', async () => {
    const sent = await run('sender', [notOpus()]);
    expect(sent).toHaveLength(1);
    expect(posted).toContainEqual(
      expect.objectContaining({ type: 'opusInvalid', side: 'sender', length: 4, payloadType: 111 })
    );
  });

  it('names a decrypted payload that is not Opus on the RECEIVER', async () => {
    await run('receiver', [await encrypt(notOpus())]);
    expect(posted).toContainEqual(
      expect.objectContaining({ type: 'opusInvalid', side: 'receiver' })
    );
    expect(posted.some((m) => m.type === 'doubleEncrypted')).toBe(false);
  });

  it('proves a double encryption: the decrypted payload decrypts again', async () => {
    // The inner IV is fixed so the inner ciphertext is certainly not Opus-shaped: TOC code 3 with
    // a frame count of 0 breaks rule R5 (a random IV would read as valid Opus about half the time).
    const innerIv = Uint8Array.from([0xfb, 0x00, ...Array.from({ length: 10 }, () => 9)]);
    await run('receiver', [await encrypt(await encrypt(opus(), innerIv))]);
    expect(posted).toContainEqual(
      expect.objectContaining({ type: 'opusInvalid', side: 'receiver' })
    );
    expect(posted).toContainEqual(expect.objectContaining({ type: 'doubleEncrypted', count: 1 }));
  });

  it('accuses no frame whose metadata does not NAME Opus - a RED frame on an engine without mimeType', async () => {
    // WebKit may omit mimeType; a RED (or CN) frame is not an Opus packet by design.
    metadata = () => ({ payloadType: 63 });
    const sent = await run('sender', [notOpus()]);
    await run('receiver', sent);
    expect(posted.filter((m) => m.type === 'opusInvalid')).toEqual([]);
  });
});

describe('encryption.worker - a getMetadata that throws costs no frame', () => {
  const throwing = () => {
    throw new Error('engine says no');
  };

  it('SENDER: the frame is still encrypted and sent, and the throw is logged', async () => {
    metadata = throwing;
    const plain = opus();
    const sent = await run('sender', [plain]);
    expect(sent).toHaveLength(1);
    // Encrypted: IV + ciphertext + 16-byte tag, so never the plaintext itself.
    expect(sent[0].byteLength).toBe(12 + plain.byteLength + 16);
    metadata = OPUS_METADATA;
    expect(await run('receiver', sent)).toEqual([plain]);
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: 'warn',
        detail: expect.stringContaining('getMetadata threw'),
      })
    );
  });

  it('RECEIVER: the frame is still decrypted and forwarded, and AES is not blamed', async () => {
    const plain = opus();
    const cipher = await encrypt(plain);
    metadata = throwing;
    expect(await run('receiver', [cipher])).toEqual([plain]);
    expect(posted.some((m) => m.type === 'decryptError')).toBe(false);
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: 'warn',
        detail: expect.stringContaining('getMetadata threw'),
      })
    );
  });
});

describe('encryption.worker - the sender diagnostics (WebKit sender noise, 2026-10-19)', () => {
  /** 50 Opus frames with RTP timestamps 960 apart; `repeatAt` re-uses the previous frame's. */
  function timedFrames(repeatAt = -1): Uint8Array[] {
    let i = 0;
    metadata = () => {
      const n = i++;
      return { ...OPUS_METADATA(), rtpTimestamp: 960 * (n === repeatAt ? n - 1 : n) };
    };
    return Array.from({ length: 50 }, () => opus());
  }
  const shapes = () => posted.filter((m) => m.type === 'senderAudioShape');

  it('posts ONE line per transformer, with its per-side count and its first frame codec', async () => {
    await run('sender', [opus(), opus()]);
    const lines = posted.filter((m) => m.type === 'transformer');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      side: 'sender',
      mediaKind: 'audio',
      mimeType: 'audio/opus',
      payloadType: 111,
    });
    posted.length = 0;
    await run('sender', [opus()]);
    const next = posted.find((m) => m.type === 'transformer')!;
    expect((next.count as number) - (lines[0].count as number)).toBe(1);
  });

  it('a clean sender posts its shape once, after 50 frames, with no anomaly', async () => {
    await run('sender', timedFrames());
    expect(shapes()).toEqual([
      expect.objectContaining({
        frames: 50,
        notOpus: 0,
        repeatedTs: 0,
        ownIv: 0,
        lenMin: 81,
        lenMax: 81,
        tocClass: 'config31/code0',
        tocShare: 100,
      }),
    ]);
  });

  it('counts a repeated RTP timestamp per transformer, not across transformers', async () => {
    await run('sender', timedFrames(10));
    expect(shapes()[0]).toMatchObject({ repeatedTs: 1 });
    posted.length = 0;
    // A second transformer seeing the SAME timestamps is not a repeat of its own.
    await run('sender', timedFrames());
    expect(shapes()[0]).toMatchObject({ repeatedTs: 0 });
  });

  it('names a chained double pass by the IV it produced, without decrypting, and still sends', async () => {
    const once = await run('sender', timedFrames());
    posted.length = 0;
    const twice = await run('sender', once);
    expect(twice).toHaveLength(50);
    expect(shapes()[0]).toMatchObject({ ownIv: 50 });
    // The frames left encrypted twice: the receiver's own witness still fires.
    posted.length = 0;
    metadata = OPUS_METADATA;
    await run('receiver', twice); // ~half the inner ciphertexts break R1-R7, which triggers the probe
    expect(posted).toContainEqual(expect.objectContaining({ type: 'doubleEncrypted' }));
  });
});

describe('encryption.worker - the report the call asks for (2026-10-19)', () => {
  /** Asks the worker for its report, as CallService does, and returns the answer. */
  async function report(tag: string): Promise<Record<string, unknown>> {
    await scope.onmessage!({ data: { type: 'report', tag } } as MessageEvent);
    const answer = posted.find((m) => m.type === 'report' && m.tag === tag);
    expect(answer).toBeDefined();
    return answer!;
  }

  it('counts every frame the engine hands each side, and answers with the tag it was asked', async () => {
    const before = await report('before');
    const transformers = before.transformers as Record<string, number>;
    const framesIn = before.framesIn as Record<string, number>;
    const sent = await run('sender', [opus(), opus(), opus()]);
    await run('receiver', sent);
    const after = await report('after');
    expect(after.framesIn).toEqual({
      sender: (framesIn.sender ?? 0) + 3,
      receiver: (framesIn.receiver ?? 0) + 3,
    });
    expect(after.transformers).toEqual({
      sender: (transformers.sender ?? 0) + 1,
      receiver: (transformers.receiver ?? 0) + 1,
    });
  });

  it('counts per epoch and kind, and posts ONE inPath evidence per transformer on its first success', async () => {
    const before = await report('by-before');
    const by = (before.framesInBy ?? {}) as Record<string, number>;
    const sent = await run('sender', [opus(), opus()], 7);
    await run('receiver', sent, 7);
    const after = await report('by-after');
    const byAfter = after.framesInBy as Record<string, number>;
    expect(byAfter['7|sender|audio'] - (by['7|sender|audio'] ?? 0)).toBe(2);
    expect(byAfter['7|receiver|audio'] - (by['7|receiver|audio'] ?? 0)).toBe(2);
    const evidence = posted.filter((m) => m.type === 'inPath' && m.epoch === 7);
    expect(evidence).toEqual([
      expect.objectContaining({ side: 'sender', mediaKind: 'audio' }),
      expect.objectContaining({ side: 'receiver', mediaKind: 'audio' }),
    ]);
  });

  it('posts no inPath evidence for a receiver whose frames never decrypt', async () => {
    await run('receiver', [Uint8Array.from({ length: 40 }, () => 9)], 8);
    expect(posted.filter((m) => m.type === 'inPath' && m.epoch === 8)).toEqual([]);
  });

  it('counts an EMPTY receiver frame without a line, and names a non-empty one shorter than an IV', async () => {
    const before = await report('short-before');
    await run('receiver', [new Uint8Array(0), Uint8Array.from([1, 2, 3, 4, 5])]);
    const after = await report('short-after');
    expect(Number(after.tooShort) - Number(before.tooShort)).toBe(2);
    expect(Number(after.tooShortEmpty) - Number(before.tooShortEmpty)).toBe(1);
    const warns = posted.filter((m) => m.type === 'warn');
    expect(warns).toHaveLength(1);
    expect(String(warns[0].detail)).toContain('receiver audio frame of 5 byte(s) dropped');
  });
});

describe('encryption.worker - video frames (lot 2, 2026-10-20)', () => {
  const VP8 = (): Metadata => ({ payloadType: 96, mimeType: 'video/VP8' });
  /** A VP8 key frame: P bit (byte 0, bit 0) clear, start code 9d 01 2a, then the picture. */
  const keyFrame = () =>
    Uint8Array.from([
      0x10,
      0x02,
      0x00,
      0x9d,
      0x01,
      0x2a,
      0x80,
      0x02,
      0xe0,
      0x01,
      ...Array(60).fill(5),
    ]);
  /** A VP8 interframe: P bit set. */
  const interFrame = () => Uint8Array.from([0x31, 0x01, 0x00, ...Array(40).fill(6)]);
  const video = (side: 'sender' | 'receiver', p: Uint8Array[], epoch?: number) =>
    run(side, p, epoch, RTCEncodedVideoFrame);

  it('leaves the VP8 payload header in clear - 10 bytes on a key frame, 3 on an interframe - and encrypts the rest', async () => {
    metadata = VP8;
    const key = keyFrame();
    const inter = interFrame();
    const [k, i] = await video('sender', [key, inter]);
    expect(k.subarray(0, 10)).toEqual(key.subarray(0, 10));
    expect(k.byteLength).toBe(10 + 12 + (key.byteLength - 10) + 16);
    expect(i.subarray(0, 3)).toEqual(inter.subarray(0, 3));
    expect(i.byteLength).toBe(3 + 12 + (inter.byteLength - 3) + 16);
    // The picture itself never leaves in clear.
    expect(k.subarray(22, 22 + 60)).not.toEqual(key.subarray(10));
    expect(await video('receiver', [k, i])).toEqual([key, inter]);
  });

  it('binds the clear header: a frame whose header was altered on the way never decrypts', async () => {
    metadata = VP8;
    const before = (await (async () => {
      await scope.onmessage!({ data: { type: 'report', tag: 'aad-before' } } as MessageEvent);
      return posted.find((m) => m.tag === 'aad-before')!;
    })()) as { decryptFailuresBy: { video: number } };
    const [k] = await video('sender', [keyFrame()]);
    k[7] ^= 0x01; // the frame width, in the clear header
    expect(await video('receiver', [k])).toEqual([]);
    await scope.onmessage!({ data: { type: 'report', tag: 'aad-after' } } as MessageEvent);
    const after = posted.find((m) => m.tag === 'aad-after') as {
      decryptFailuresBy: { video: number };
    };
    expect(after.decryptFailuresBy.video - before.decryptFailuresBy.video).toBe(1);
  });

  it('binds the header LENGTH: a flipped P bit (3 read as 10, or 10 as 3) never decrypts', async () => {
    metadata = VP8;
    const failures = async (tag: string) => {
      await scope.onmessage!({ data: { type: 'report', tag } } as MessageEvent);
      const r = posted.find((m) => m.tag === tag) as { decryptFailuresBy: { video: number } };
      return r.decryptFailuresBy.video;
    };
    const before = await failures('pbit-before');
    const [k, i] = await video('sender', [keyFrame(), interFrame()]);
    k[0] ^= 0x01; // the key frame now reads as an interframe: 3 clear bytes, the IV split moves
    i[0] ^= 0x01; // and the interframe as a key frame: 10 clear bytes
    expect(await video('receiver', [k, i])).toEqual([]);
    expect((await failures('pbit-after')) - before).toBe(2);
  });

  it('passes an EMPTY video frame through on both sides, and decrypt-fails nothing', async () => {
    metadata = VP8;
    const sent = await video('sender', [new Uint8Array(0)]);
    expect(sent).toEqual([new Uint8Array(0)]);
    expect(await video('receiver', sent)).toEqual([new Uint8Array(0)]);
    expect(posted.some((m) => m.type === 'decryptError' || m.type === 'warn')).toBe(false);
  });

  it('drops a sender video frame shorter than its header - never framed so the receiver splits it elsewhere', async () => {
    metadata = VP8;
    expect(await video('sender', [Uint8Array.from([0x10, 1, 2, 3, 4])])).toEqual([]);
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: 'warn',
        detail: expect.stringContaining('sender video frame of 5 byte(s) dropped'),
      })
    );
  });

  describe('the layout is the TRANSFORM codec, the same on every engine (production, 2026-11-07)', () => {
    /** WebKit's encoded-frame metadata names no codec and no payload type (iOS 1.6.5, `mime=? pt=-1`). */
    const WEBKIT = (): Metadata => ({});
    /** The IV the next sealed frame draws, fixed so two engines' wire bytes can be compared. */
    const FIXED_IV = Uint8Array.from({ length: 12 }, (_, i) => 0x40 + i);
    async function sealed(meta: () => Metadata, payloads: Uint8Array[]) {
      metadata = meta;
      const spy = vi.spyOn(crypto, 'getRandomValues').mockImplementation(((a: Uint8Array) => {
        a.set(FIXED_IV);
        return a;
      }) as typeof crypto.getRandomValues);
      try {
        return await video('sender', payloads);
      } finally {
        spy.mockRestore();
      }
    }

    it('a WebKit frame (no metadata codec) under a VP8 transform seals to the SAME bytes as a Chrome frame', async () => {
      const chrome = await sealed(VP8, [keyFrame(), interFrame()]);
      const webkit = await sealed(WEBKIT, [keyFrame(), interFrame()]);
      expect(webkit).toEqual(chrome);
      expect(webkit[0].subarray(0, 10)).toEqual(keyFrame().subarray(0, 10));
      expect(webkit[1].subarray(0, 3)).toEqual(interFrame().subarray(0, 3));
      expect(posted.some((m) => m.type === 'videoCodecUnexpected')).toBe(false);
    });

    it('opens across engines, both directions: WebKit sends to Chrome, Chrome sends to WebKit', async () => {
      const plain = [keyFrame(), interFrame()];
      metadata = WEBKIT;
      const fromIphone = await video('sender', plain);
      metadata = VP8;
      expect(await video('receiver', fromIphone)).toEqual(plain);
      const fromAndroid = await video('sender', plain);
      metadata = WEBKIT;
      expect(await video('receiver', fromAndroid)).toEqual(plain);
      expect(
        posted.some((m) => m.type === 'decryptError' || m.type === 'videoCodecUnexpected')
      ).toBe(false);
    });

    it('names the transform codec in the first-frame line, beside what the engine named', async () => {
      metadata = WEBKIT;
      await video('sender', [interFrame()]);
      expect(posted).toContainEqual(
        expect.objectContaining({
          type: 'transformer',
          mediaKind: 'video',
          mimeType: '?',
          payloadType: -1,
          transformCodec: 'video/VP8',
        })
      );
    });

    it('FAILS CLOSED on a transform whose codec is not known: whole, counted, on every engine', async () => {
      // The count is the worker's lifetime one (its posts are sampled): read from its report.
      const unexpected = async (tag: string) => {
        await scope.onmessage!({ data: { type: 'report', tag } } as MessageEvent);
        return Number(posted.find((m) => m.tag === tag)!.videoCodecUnexpected);
      };
      const before = await unexpected('nocodec-before');
      for (const meta of [VP8, WEBKIT]) {
        metadata = meta;
        const plain = keyFrame();
        const [sent] = await run(
          'sender',
          [plain],
          undefined,
          RTCEncodedVideoFrame,
          'video',
          'caller',
          null
        );
        // Whole: the same length as a split frame, but the VP8 header did NOT stay in clear.
        expect(sent.byteLength).toBe(12 + plain.byteLength + 16);
        expect(sent.subarray(0, 10)).not.toEqual(plain.subarray(0, 10));
      }
      expect((await unexpected('nocodec-after')) - before).toBe(2);
    });
  });

  it('keeps the audio IV window for audio: video frames in between never flush it', async () => {
    let i = 0;
    metadata = () => ({ ...OPUS_METADATA(), rtpTimestamp: 960 * i++ });
    const once = await run(
      'sender',
      Array.from({ length: 50 }, () => opus())
    );
    metadata = VP8;
    await video(
      'sender',
      Array.from({ length: 100 }, () => interFrame())
    );
    posted.length = 0;
    i = 0;
    metadata = () => ({ ...OPUS_METADATA(), rtpTimestamp: 960 * i++ });
    await run('sender', once);
    expect(posted.find((m) => m.type === 'senderAudioShape')).toMatchObject({ ownIv: 50 });
  });

  it('a video frame of another codec is encrypted WHOLE and named - never sent in clear', async () => {
    metadata = () => ({ payloadType: 102, mimeType: 'video/H264' });
    const plain = Uint8Array.from([0, 0, 0, 1, 0x65, ...Array(30).fill(4)]);
    const [sent] = await video('sender', [plain]);
    // Whole: a split frame has the same length, so the clear prefix is what tells them apart.
    expect(sent.byteLength).toBe(12 + plain.byteLength + 16);
    expect(sent.subarray(0, 10)).not.toEqual(plain.subarray(0, 10));
    await scope.onmessage!({ data: { type: 'report', tag: 'h264' } } as MessageEvent);
    expect(Number(posted.find((m) => m.tag === 'h264')!.videoCodecUnexpected)).toBeGreaterThan(0);
  });

  it('names a video frame too short for its header and an IV, with its kind', async () => {
    metadata = VP8;
    await video('receiver', [Uint8Array.from([0x31, 1, 0, 9, 9])]);
    const warns = posted.filter((m) => m.type === 'warn');
    expect(String(warns[0].detail)).toContain('receiver video frame of 5 byte(s) dropped');
  });
});

describe('encryption.worker - one key per direction, the kind bound to every frame (2026-10-21)', () => {
  /** The IV the next sealed frame draws, fixed so the wire bytes can be compared to a known answer. */
  const KAT_IV = Uint8Array.from({ length: 12 }, (_, i) => 0xa0 + i);
  const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  async function sealedWithKatIv(payloads: Uint8Array[], Frame = RTCEncodedAudioFrame) {
    const spy = vi.spyOn(crypto, 'getRandomValues').mockImplementation(((a: Uint8Array) => {
      a.set(KAT_IV);
      return a;
    }) as typeof crypto.getRandomValues);
    try {
      return await run('sender', payloads, undefined, Frame);
    } finally {
      spy.mockRestore();
    }
  }
  /** The worker's lifetime decrypt failures, read from its report. */
  const failures = async (tag: string) => {
    await scope.onmessage!({ data: { type: 'report', tag } } as MessageEvent);
    return Number(posted.find((m) => m.tag === tag)!.decryptFailures);
  };

  it('seals an audio frame to the known answer: IV || AES-256-GCM(caller key, AAD `canari-call-v2|audio`)', async () => {
    // Computed with node:crypto (createCipheriv aes-256-gcm), outside WebCrypto and this worker.
    metadata = () => ({ payloadType: 63 }); // no Opus check: the payload is not a real packet
    const [sealed] = await sealedWithKatIv([Uint8Array.from([0xf8, 1, 2, 3, 4])]);
    expect(hex(sealed)).toBe('a0a1a2a3a4a5a6a7a8a9aaab41d03f65f99e50fe3f0255996507be6c4d915018ec');
  });

  it('seals a VP8 interframe to the known answer: header || IV || AES-GCM(AAD `canari-call-v2|video` || header)', async () => {
    metadata = () => ({ payloadType: 96, mimeType: 'video/VP8' });
    const [sealed] = await sealedWithKatIv(
      [Uint8Array.from([0x31, 0x01, 0x00, 6, 6, 6, 6])],
      RTCEncodedVideoFrame
    );
    expect(hex(sealed)).toBe(
      '310100a0a1a2a3a4a5a6a7a8a9aaabbfd73b6065bb1a498a706b1ac0542d2c6f5a5666'
    );
  });

  it('opens at the other end what one end sealed', async () => {
    const plain = opus();
    const sealed = await run('sender', [plain]);
    expect(await run('receiver', sealed)).toEqual([plain]);
  });

  it('does NOT open a frame reflected back to the end that sealed it', async () => {
    const before = await failures('reflect-before');
    const sealed = await run('sender', [opus()]);
    // The caller's own receiver opens with the CALLEE key; this frame was sealed with its own.
    const back = await run('receiver', sealed, undefined, RTCEncodedAudioFrame, 'audio', 'caller');
    expect(back).toEqual([]);
    expect((await failures('reflect-after')) - before).toBe(1);
  });

  it('does NOT open an audio frame on a video receiver (the kind is authenticated)', async () => {
    const before = await failures('kind-before');
    const sealed = await run('sender', [opus()]);
    expect(await run('receiver', sealed, undefined, RTCEncodedAudioFrame, 'video')).toEqual([]);
    expect((await failures('kind-after')) - before).toBe(1);
  });

  it("takes the kind from the page's options, never from the frame's class name", async () => {
    const plain = opus();
    const sealed = await run('sender', [plain]);
    // A frame whose class NAME says video, on the audio receiver it was sealed for: it opens.
    expect(await run('receiver', sealed, undefined, RTCEncodedVideoFrame, 'audio')).toEqual([
      plain,
    ]);
  });

  it('forwards nothing, and says so, on a transform the page gave no media kind', async () => {
    expect(await run('sender', [opus()], undefined, RTCEncodedAudioFrame, null)).toEqual([]);
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: 'warn',
        detail: expect.stringContaining('without a media kind'),
      })
    );
  });

  it('refuses two EQUAL keys - they would let a reflected frame open', async () => {
    await scope.onmessage!({
      data: {
        type: 'setKeys',
        send: CALLER_KEY.slice().buffer,
        receive: CALLER_KEY.slice().buffer,
      },
    } as MessageEvent);
    expect(posted).toContainEqual(
      expect.objectContaining({ type: 'keyError', detail: 'the send and receive keys are equal' })
    );
  });

  it('refuses a key of the wrong length, naming which', async () => {
    await scope.onmessage!({
      data: {
        type: 'setKeys',
        send: new Uint8Array(16).buffer,
        receive: CALLEE_KEY.slice().buffer,
      },
    } as MessageEvent);
    expect(posted).toContainEqual(
      expect.objectContaining({ type: 'keyError', detail: 'invalid send key length 16' })
    );
  });

  describe('a receiver that opens nothing (the two ends hold different keys)', () => {
    /**
     * `n` frames sealed by an end holding ANOTHER caller key: what a peer at another MLS epoch sends.
     * ONE real AES-GCM seal, repeated: the receiver fails every copy the same way (the key is wrong
     * whatever the IV), so `n` distinct seals only added `n` thread-pool round trips - the cost that
     * pushed this file past 5 s when the whole suite ran in parallel.
     */
    async function foreignFrames(n: number): Promise<Uint8Array[]> {
      const other = await crypto.subtle.importKey(
        'raw',
        Uint8Array.from({ length: 32 }, () => 0x55),
        { name: 'AES-GCM' },
        false,
        ['encrypt']
      );
      const aad = new TextEncoder().encode('canari-call-v2|audio');
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const c = new Uint8Array(
        await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, other, opus())
      );
      const frame = Uint8Array.from([...iv, ...c]);
      return Array.from({ length: n }, () => frame);
    }
    const undecryptable = () => posted.filter((m) => m.type === 'undecryptable');
    /**
     * The COUNTING rules (once per receiver, at the 100th failure, epoch and kind) do not depend on
     * AES-GCM, only on `decrypt` rejecting. Each real attempt is a libuv thread-pool round trip,
     * 249 of them in the first test, and under a starved pool (the whole suite in parallel) that
     * pushed it past 5 s. So `decrypt` rejects in a microtask here; that a wrong key really fails
     * real AES-GCM is proved by the reflected-frame and kind tests above, which stay unstubbed.
     */
    let decryptSpy: ReturnType<typeof vi.spyOn>;
    /** How many of the next `decrypt` calls stay REAL (a test that needs one frame to open). */
    let realDecrypts = 0;
    beforeEach(() => {
      realDecrypts = 0;
      const real = crypto.subtle.decrypt.bind(crypto.subtle);
      decryptSpy = vi
        .spyOn(crypto.subtle, 'decrypt')
        .mockImplementation(((...args: Parameters<typeof real>) =>
          realDecrypts-- > 0
            ? real(...args)
            : Promise.reject(new DOMException('', 'OperationError'))) as typeof real);
    });
    afterEach(() => decryptSpy.mockRestore());

    it('is reported ONCE per receiver, at its 100th failure, with its epoch and kind', async () => {
      await run('receiver', await foreignFrames(99), 21);
      expect(undecryptable()).toEqual([]);
      await run('receiver', await foreignFrames(150), 22);
      expect(undecryptable()).toEqual([
        { type: 'undecryptable', epoch: 22, mediaKind: 'audio', failures: 100, peer: '' },
      ]);
    });

    it('is never reported by a receiver that opened a frame first', async () => {
      const good = await run('sender', [opus()]);
      realDecrypts = 1; // the good frame opens for real; the 120 foreign ones are rejected
      await run('receiver', [...good, ...(await foreignFrames(120))], 23);
      expect(undecryptable()).toEqual([]);
    });

    it('does not count short frames: they say nothing about the key', async () => {
      await run(
        'receiver',
        Array.from({ length: 120 }, () => Uint8Array.from([1, 2, 3])),
        24
      );
      expect(undecryptable()).toEqual([]);
    });
  });

  it('reports a transform that throws to the page, sampled - never one line per frame', async () => {
    await scope.onmessage!({ data: { type: 'report', tag: 'te-before' } } as MessageEvent);
    const before = Number(posted.find((m) => m.tag === 'te-before')!.transformErrors);
    await keyAs('caller');
    // A frame whose data cannot be read throws inside the transform's try.
    const broken = Object.defineProperty(new RTCEncodedAudioFrame(new ArrayBuffer(0)), 'data', {
      get(): ArrayBuffer {
        throw new Error('frame unreadable');
      },
    });
    const input = new ReadableStream({
      start(c) {
        for (let i = 0; i < 250; i++) c.enqueue(broken);
        c.close();
      },
    });
    let done!: () => void;
    const finished = new Promise<void>((r) => (done = r));
    scope.onrtctransform!({
      transformer: {
        readable: input,
        writable: new WritableStream({ close: () => done() }),
        options: { side: 'sender', kind: 'audio' },
      },
    } as unknown as Event);
    await finished;
    const lines = posted.filter((m) => m.type === 'transformError');
    expect(lines.map((l) => Number(l.count) - before)).toEqual([1, 2, 3, 100, 200]);
    expect(String(lines[0].detail)).toContain('frame unreadable');
  });
});

describe('encryption.worker - one key per sender in a group call (WP-GC1, 2026-11-13)', () => {
  /** Three participants' send keys: alice (this worker), bob, carol. */
  const ALICE = Uint8Array.from({ length: 32 }, (_, i) => i + 101);
  const BOB = Uint8Array.from({ length: 32 }, (_, i) => i + 151);
  const CAROL = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);

  /** The key id of the generation every key of this block is sealed under (`callKeyId(epoch)`). */
  const GROUP_KEY_ID = 7;

  const post = (data: Record<string, unknown>) => scope.onmessage!({ data } as MessageEvent);

  /** Keys the worker as alice, opening bob's and carol's frames. */
  async function keyAsAlice(
    peers: Array<[string, Uint8Array]> = [
      ['bob', BOB],
      ['carol', CAROL],
    ]
  ) {
    await post({
      type: 'setGroupKeys',
      keyId: GROUP_KEY_ID,
      send: ALICE.slice().buffer,
      receive: peers.map(([peer, k]) => ({ peer, key: k.slice().buffer })),
    });
  }

  /** One frame sealed by `sender`, as that participant's own worker would seal it. */
  async function sealedBy(
    sender: Uint8Array<ArrayBuffer>,
    plain: Uint8Array<ArrayBuffer>,
    keyId = GROUP_KEY_ID
  ) {
    const k = await crypto.subtle.importKey('raw', sender, { name: 'AES-GCM' }, false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    writeKeyId(iv, keyId);
    const c = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('canari-call-v2|audio') },
        k,
        plain
      )
    );
    return Uint8Array.from([...iv, ...c]);
  }

  /** Runs frames through one RECEIVER transform that carries `peer`'s frames. */
  async function receive(peer: string | undefined, frames: Uint8Array[]) {
    const input = new ReadableStream({
      start(c) {
        for (const p of frames) c.enqueue(new RTCEncodedAudioFrame(p.slice().buffer));
        c.close();
      },
    });
    const out: Uint8Array[] = [];
    let done!: () => void;
    const finished = new Promise<void>((r) => (done = r));
    scope.onrtctransform!({
      transformer: {
        readable: input,
        writable: new WritableStream<RTCEncodedAudioFrame>({
          write: (f) => void out.push(new Uint8Array(f.data)),
          close: () => done(),
        }),
        options: { side: 'receiver', kind: 'audio', epoch: 77, peer },
      },
    } as unknown as Event);
    await finished;
    return out;
  }

  it('opens each sender with ITS key, and a frame of one sender never opens on another sender transform', async () => {
    await keyAsAlice();
    expect(posted).toContainEqual({ type: 'keyReady', peers: 2 });
    const plain = opus();
    expect(await receive('bob', [await sealedBy(BOB, plain)])).toEqual([plain]);
    expect(await receive('carol', [await sealedBy(CAROL, plain)])).toEqual([plain]);
    // Carol's frame offered on Bob's receiver: Bob's key refuses it.
    expect(await receive('bob', [await sealedBy(CAROL, plain)])).toEqual([]);
  });

  it('reports each sender apart - opened, failed and keyless frames per participant', async () => {
    // Names no other test uses: the worker is loaded once, so its counts span the whole file.
    await keyAsAlice([['frank', BOB]]);
    const plain = opus();
    await receive('frank', [await sealedBy(BOB, plain), await sealedBy(BOB, plain)]);
    await receive('frank', [await sealedBy(CAROL, plain)]);
    await receive('gina', [await sealedBy(CAROL, plain)]);
    await post({ type: 'report', tag: 'per-peer' });
    const report = posted.find((m) => m.type === 'report' && m.tag === 'per-peer');
    const byPeer = report?.byPeer as Record<string, unknown>;
    expect(byPeer.frank).toEqual({
      decrypted: 2,
      failed: 1,
      droppedNoKey: 0,
      unknownKeyId: 0,
      lateRetired: 0,
      neverSwitched: 0,
    });
    expect(byPeer.gina).toEqual({
      decrypted: 0,
      failed: 0,
      droppedNoKey: 1,
      unknownKeyId: 0,
      lateRetired: 0,
      neverSwitched: 0,
    });
  });

  it('drops (and counts) the frames of a participant it holds no key for, until addReceiveKey names it', async () => {
    await keyAsAlice([['bob', BOB]]);
    const plain = opus();
    expect(await receive('dave', [await sealedBy(CAROL, plain)])).toEqual([]);
    expect(posted).toContainEqual(
      expect.objectContaining({ type: 'droppedNoKey', side: 'receiver', peer: 'dave' })
    );
    await post({
      type: 'addReceiveKey',
      keyId: GROUP_KEY_ID,
      peer: 'dave',
      key: CAROL.slice().buffer,
    });
    expect(posted).toContainEqual({ type: 'peerKeyReady', peer: 'dave' });
    expect(await receive('dave', [await sealedBy(CAROL, plain)])).toEqual([plain]);
  });

  it('stops opening a participant once its key is dropped', async () => {
    await keyAsAlice();
    await post({ type: 'dropReceiveKey', peer: 'carol' });
    expect(await receive('carol', [await sealedBy(CAROL, opus())])).toEqual([]);
  });

  it('refuses a receive key equal to the send key, whether set at once or added later', async () => {
    await post({
      type: 'setGroupKeys',
      keyId: GROUP_KEY_ID,
      send: ALICE.slice().buffer,
      receive: [{ peer: 'bob', key: ALICE.slice().buffer }],
    });
    expect(posted).toContainEqual({
      type: 'keyError',
      detail: 'the send and receive keys are equal',
    });
    await keyAsAlice();
    await post({
      type: 'addReceiveKey',
      keyId: GROUP_KEY_ID,
      peer: 'eve',
      key: ALICE.slice().buffer,
    });
    expect(posted).toContainEqual({
      type: 'keyError',
      peer: 'eve',
      detail: 'the send and receive keys are equal',
    });
  });

  it('a refused set leaves the previous keys in place - all or nothing', async () => {
    await keyAsAlice();
    await post({
      type: 'setGroupKeys',
      keyId: GROUP_KEY_ID,
      send: ALICE.slice().buffer,
      receive: [{ peer: 'bob', key: new Uint8Array(8).buffer }],
    });
    expect(posted).toContainEqual({ type: 'keyError', detail: 'invalid receive key length 8' });
    const plain = opus();
    expect(await receive('carol', [await sealedBy(CAROL, plain)])).toEqual([plain]);
  });

  it('the 1:1 setKeys holds ONE receive key, used by a receiver that names no participant', async () => {
    await keyAs('callee');
    const plain = opus();
    const caller = await sealedBy(CALLER_KEY, plain);
    expect(await receive(undefined, [caller])).toEqual([plain]);
    // A group participant name finds no key in a 1:1 worker.
    expect(await receive('bob', [caller])).toEqual([]);
  });

  /** Runs frames through one SENDER transform: what this worker seals under its own send key. */
  async function sealOwn(frames: Uint8Array[]) {
    const input = new ReadableStream({
      start(c) {
        for (const p of frames) c.enqueue(new RTCEncodedAudioFrame(p.slice().buffer));
        c.close();
      },
    });
    const out: Uint8Array[] = [];
    let done!: () => void;
    const finished = new Promise<void>((r) => (done = r));
    scope.onrtctransform!({
      transformer: {
        readable: input,
        writable: new WritableStream<RTCEncodedAudioFrame>({
          write: (f) => void out.push(new Uint8Array(f.data)),
          close: () => done(),
        }),
        options: { side: 'sender', kind: 'audio', epoch: 78, peer: 'alice' },
      },
    } as unknown as Event);
    await finished;
    return out;
  }

  it('refuses its OWN sealed frame reflected back on every receiver - no reflection in a mesh', async () => {
    await keyAsAlice();
    const plain = opus();
    const [own] = await sealOwn([plain]);
    // The frame really is sealed, and under alice's key: it opens with that key outside the worker,
    // so a receiver that opened it would be a reflection defect, not a frame that was never sealed.
    const aliceOpen = await crypto.subtle.importKey('raw', ALICE, { name: 'AES-GCM' }, false, [
      'decrypt',
    ]);
    const opened = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: own.slice(0, 12),
          additionalData: new TextEncoder().encode('canari-call-v2|audio'),
        },
        aliceOpen,
        own.slice(12)
      )
    );
    expect(opened).toEqual(plain);
    // Offered back on each participant's receiver, alice's own name included: nothing opens.
    for (const peer of ['bob', 'carol', 'alice', undefined]) {
      expect(await receive(peer, [own])).toEqual([]);
    }
  });

  it('applies key commands in the ORDER POSTED, even when none is awaited (no interleaving)', async () => {
    // Posted back to back: a set, an add, a drop of that add, a second add - no await between.
    const DAVE = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff);
    const ERIN = Uint8Array.from({ length: 32 }, (_, i) => (i * 11 + 5) & 0xff);
    const all = [
      post({
        type: 'setGroupKeys',
        keyId: GROUP_KEY_ID,
        send: ALICE.slice().buffer,
        receive: [{ peer: 'bob', key: BOB.slice().buffer }],
      }),
      post({ type: 'addReceiveKey', keyId: GROUP_KEY_ID, peer: 'dave', key: DAVE.slice().buffer }),
      post({ type: 'addReceiveKey', keyId: GROUP_KEY_ID, peer: 'erin', key: ERIN.slice().buffer }),
      post({ type: 'dropReceiveKey', peer: 'dave' }),
    ];
    await Promise.all(all);
    const plain = opus();
    // The final map is bob and erin: the set did not wipe the adds, the drop was not undone.
    expect(await receive('bob', [await sealedBy(BOB, plain)])).toEqual([plain]);
    expect(await receive('erin', [await sealedBy(ERIN, plain)])).toEqual([plain]);
    expect(await receive('dave', [await sealedBy(DAVE, plain)])).toEqual([]);
    const order = posted
      .filter((m) => ['keyReady', 'peerKeyReady', 'peerKeyDropped'].includes(String(m.type)))
      .map((m) => `${String(m.type)}:${String(m.peer ?? m.peers)}`);
    expect(order).toEqual([
      'keyReady:1',
      'peerKeyReady:dave',
      'peerKeyReady:erin',
      'peerKeyDropped:dave',
    ]);
  });

  it('keys every participant by its LOWERCASED id, as deriveGroupCallKeys does', async () => {
    await keyAsAlice([['Bob', BOB]]);
    const plain = opus();
    expect(await receive('BOB', [await sealedBy(BOB, plain)])).toEqual([plain]);
    expect(await receive('bob', [await sealedBy(BOB, plain)])).toEqual([plain]);
    await post({
      type: 'addReceiveKey',
      keyId: GROUP_KEY_ID,
      peer: 'CaRoL',
      key: CAROL.slice().buffer,
    });
    expect(posted).toContainEqual({ type: 'peerKeyReady', peer: 'carol' });
    expect(await receive('carol', [await sealedBy(CAROL, plain)])).toEqual([plain]);
    await post({ type: 'dropReceiveKey', peer: 'CAROL' });
    expect(await receive('carol', [await sealedBy(CAROL, plain)])).toEqual([]);
  });

  it('refuses a drop that names no participant, as an add without one is refused', async () => {
    await keyAsAlice();
    await post({ type: 'dropReceiveKey' });
    expect(posted).toContainEqual({
      type: 'keyError',
      peer: undefined,
      detail: 'a receive key drop without a participant',
    });
    // Nothing was dropped.
    const plain = opus();
    expect(await receive('bob', [await sealedBy(BOB, plain)])).toEqual([plain]);
  });

  it('refuses two participants given ONE receive key, at once or added later', async () => {
    await keyAsAlice([
      ['bob', BOB],
      ['carol', BOB],
    ]);
    expect(posted).toContainEqual({
      type: 'keyError',
      detail: 'two participants were given one receive key',
    });
    await keyAsAlice();
    await post({
      type: 'addReceiveKey',
      keyId: GROUP_KEY_ID,
      peer: 'dave',
      key: CAROL.slice().buffer,
    });
    expect(posted).toContainEqual({
      type: 'keyError',
      peer: 'dave',
      detail: 'two participants were given one receive key',
    });
    // Re-keying the SAME participant with its own key is not a duplicate.
    await post({
      type: 'addReceiveKey',
      keyId: GROUP_KEY_ID,
      peer: 'carol',
      key: CAROL.slice().buffer,
    });
    expect(posted).toContainEqual({ type: 'peerKeyReady', peer: 'carol' });
  });
});

describe('encryption.worker - the call key rollover on an epoch move', () => {
  /** Two generations of the keys of a three-member group: epoch 7 and epoch 8 (key ids 7 and 8). */
  const gen = (seed: number) => Uint8Array.from({ length: 32 }, (_, i) => (i * seed + seed) & 0xff);
  const A7 = gen(3);
  const B7 = gen(5);
  const C7 = gen(7);
  const A8 = gen(11);
  const B8 = gen(13);
  const C8 = gen(17);
  const D8 = gen(19);

  const post = (data: Record<string, unknown>) => scope.onmessage!({ data } as MessageEvent);
  const peers = (pairs: Array<[string, Uint8Array]>) =>
    pairs.map(([peer, k]) => ({ peer, key: k.slice().buffer }));

  /** Alice's worker at epoch 7, hearing Bob and Carol. */
  async function keyAtEpoch7() {
    await post({
      type: 'setGroupKeys',
      keyId: 7,
      send: A7.slice().buffer,
      receive: peers([
        ['rbob', B7],
        ['rcarol', C7],
      ]),
    });
  }

  /** The epoch-8 generation: Carol was removed, Dave admitted. */
  async function rollToEpoch8(members: Array<[string, Uint8Array]>) {
    await post({
      type: 'rollGroupKeys',
      keyId: 8,
      send: A8.slice().buffer,
      receive: peers(members),
    });
  }

  async function seal(
    key: Uint8Array<ArrayBuffer>,
    keyId: number | null,
    plain: Uint8Array<ArrayBuffer>
  ) {
    const k = await crypto.subtle.importKey('raw', key, { name: 'AES-GCM' }, false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    if (keyId !== null) writeKeyId(iv, keyId);
    const c = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('canari-call-v2|audio') },
        k,
        plain
      )
    );
    return Uint8Array.from([...iv, ...c]);
  }

  async function through(
    side: 'sender' | 'receiver',
    peer: string | undefined,
    frames: Uint8Array[]
  ): Promise<Uint8Array[]> {
    const input = new ReadableStream({
      start(c) {
        for (const p of frames) c.enqueue(new RTCEncodedAudioFrame(p.slice().buffer));
        c.close();
      },
    });
    const out: Uint8Array[] = [];
    let done!: () => void;
    const finished = new Promise<void>((r) => (done = r));
    scope.onrtctransform!({
      transformer: {
        readable: input,
        writable: new WritableStream<RTCEncodedAudioFrame>({
          write: (f) => void out.push(new Uint8Array(f.data)),
          close: () => done(),
        }),
        options: { side, kind: 'audio', epoch: 90, peer },
      },
    } as unknown as Event);
    await finished;
    return out;
  }

  /** Opens a frame the worker SEALED, as a receiver holding `key` would. */
  async function opens(key: Uint8Array<ArrayBuffer>, sealed: Uint8Array): Promise<boolean> {
    const k = await crypto.subtle.importKey('raw', key, { name: 'AES-GCM' }, false, ['decrypt']);
    try {
      await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: sealed.slice(0, 12),
          additionalData: new TextEncoder().encode('canari-call-v2|audio'),
        },
        k,
        sealed.slice(12)
      );
      return true;
    } catch {
      return false;
    }
  }

  it('seals under the key id of the generation it holds: 7 before the rollover, 8 after, with the new key', async () => {
    await keyAtEpoch7();
    const before = (await through('sender', undefined, [opus()]))[0];
    expect(readKeyId(before)).toBe(7);
    expect(await opens(A7, before)).toBe(true);
    await rollToEpoch8([
      ['rbob', B8],
      ['rdave', D8],
    ]);
    expect(posted).toContainEqual({ type: 'keysRolled', keyId: 8, peers: 2, dropped: ['rcarol'] });
    const after = (await through('sender', undefined, [opus()]))[0];
    expect(readKeyId(after)).toBe(8);
    expect(await opens(A8, after)).toBe(true);
    // The old send key is gone: nothing is sealed under it, so a removed member's key opens nothing new.
    expect(await opens(A7, after)).toBe(false);
  });

  it('opens a sender under the old AND the new key during the switch, by the id each frame names', async () => {
    await keyAtEpoch7();
    await rollToEpoch8([
      ['rbob', B8],
      ['rcarol', C8],
    ]);
    const plain = opus();
    expect(await through('receiver', 'rbob', [await seal(B7, 7, plain)])).toEqual([plain]);
    expect(await through('receiver', 'rbob', [await seal(B8, 8, plain)])).toEqual([plain]);
  });

  it('drops the previous key at the FIRST frame of the new one opening - an event, not a timer', async () => {
    await keyAtEpoch7();
    await rollToEpoch8([['rbob', B8]]);
    const plain = opus();
    // Bob has not switched: his frames still open under the held previous key, however long it takes.
    expect(await through('receiver', 'rbob', [await seal(B7, 7, plain)])).toEqual([plain]);
    expect(await through('receiver', 'rbob', [await seal(B7, 7, plain)])).toEqual([plain]);
    expect(posted.some((m) => m.type === 'previousKeyRetired')).toBe(false);
    // His first frame under the new key retires the old one...
    expect(await through('receiver', 'rbob', [await seal(B8, 8, plain)])).toEqual([plain]);
    expect(posted).toContainEqual({ type: 'previousKeyRetired', peer: 'rbob', keyId: 8 });
    // ...and a straggler of it is refused, counted as late, never as a failure or an unknown id.
    posted.length = 0;
    expect(await through('receiver', 'rbob', [await seal(B7, 7, plain)])).toEqual([]);
    expect(posted.some((m) => m.type === 'unknownKeyId')).toBe(false);
    await post({ type: 'report', tag: 'late' });
    const report = posted.find((m) => m.type === 'report' && m.tag === 'late');
    const counts = (report!.byPeer as Record<string, Record<string, number>>).rbob;
    expect(counts.lateRetired).toBe(1);
    expect(counts.failed).toBe(0);
  });

  it('refuses a frame naming an id it never held, loudly and without trying a key', async () => {
    await keyAtEpoch7();
    await rollToEpoch8([['rbob', B8]]);
    posted.length = 0;
    const plain = opus();
    // Sealed under a REAL key of the group but a future id: this device has not reached that epoch.
    expect(await through('receiver', 'rbob', [await seal(B8, 9, plain)])).toEqual([]);
    expect(posted).toContainEqual(
      expect.objectContaining({ type: 'unknownKeyId', peer: 'rbob', keyId: 9, held: [8, 7] })
    );
    await post({ type: 'report', tag: 'unknown' });
    const report = posted.find((m) => m.type === 'report' && m.tag === 'unknown');
    const counts = (report!.byPeer as Record<string, Record<string, number>>).rbob;
    expect(counts.unknownKeyId).toBe(1);
    // Not an AES failure: no trial decryption ran, so the key-mismatch alarm is not fed.
    expect(counts.failed).toBe(0);
  });

  it('never opens a frame whose key id was flipped: the id is part of the IV, which AES-GCM authenticates', async () => {
    await keyAtEpoch7();
    await rollToEpoch8([['rbob', B8]]);
    const plain = opus();
    const frame = await seal(B8, 8, plain);
    const flipped = Uint8Array.from(frame);
    writeKeyId(flipped, 7); // asks for the previous key instead
    expect(await through('receiver', 'rbob', [flipped])).toEqual([]);
  });

  it('gives a removed member nothing: it is absent from the new set and its frames are dropped', async () => {
    await keyAtEpoch7();
    await rollToEpoch8([['rbob', B8]]);
    posted.length = 0;
    expect(await through('receiver', 'rcarol', [await seal(C7, 7, opus())])).toEqual([]);
    await post({ type: 'report', tag: 'removed' });
    const report = posted.find((m) => m.type === 'report' && m.tag === 'removed');
    const counts = (report!.byPeer as Record<string, Record<string, number>>).rcarol;
    expect(counts.droppedNoKey).toBe(1);
  });

  it('a member admitted at epoch 8 is keyed at 8 and opens the others', async () => {
    // Dave's worker: his leaf starts at epoch 8, so his FIRST keying is the epoch-8 generation.
    await post({
      type: 'setGroupKeys',
      keyId: 8,
      send: D8.slice().buffer,
      receive: peers([
        ['rbob', B8],
        ['ralice', A8],
      ]),
    });
    const plain = opus();
    expect(await through('receiver', 'ralice', [await seal(A8, 8, plain)])).toEqual([plain]);
    // A frame still sealed under the epoch-7 key is not one he can open: it names an id he never held.
    expect(await through('receiver', 'rbob', [await seal(B7, 7, plain)])).toEqual([]);
  });

  it('refuses a rollover to the key id already current, to no id, and for a call keyed 1:1 - the keys stay', async () => {
    await keyAtEpoch7();
    posted.length = 0;
    await post({ type: 'rollGroupKeys', keyId: 7, send: A8.slice().buffer, receive: peers([]) });
    expect(posted).toContainEqual({
      type: 'keyError',
      peer: undefined,
      detail: 'a rollover to the key id already current (7)',
    });
    await post({ type: 'rollGroupKeys', send: A8.slice().buffer, receive: peers([]) });
    expect(posted).toContainEqual(
      expect.objectContaining({ detail: 'a rollover without a valid key id' })
    );
    // Still epoch 7.
    expect(readKeyId((await through('sender', undefined, [opus()]))[0])).toBe(7);
    await keyAs('caller');
    posted.length = 0;
    await post({ type: 'rollGroupKeys', keyId: 8, send: A8.slice().buffer, receive: peers([]) });
    expect(posted).toContainEqual(
      expect.objectContaining({ detail: 'a rollover of a call that holds no group keys' })
    );
  });

  it("echoes the rollId on a rollover's answer and on every refusal it causes, so the page can tell its own", async () => {
    await keyAtEpoch7();
    posted.length = 0;
    await post({
      type: 'rollGroupKeys',
      rollId: 41,
      keyId: 8,
      send: A8.slice().buffer,
      receive: peers([['rbob', B8]]),
    });
    expect(posted).toContainEqual(expect.objectContaining({ type: 'keysRolled', rollId: 41 }));
    posted.length = 0;
    // The same id again, a short key, and a payload that throws: each answers with ITS rollId.
    await post({
      type: 'rollGroupKeys',
      rollId: 42,
      keyId: 8,
      send: A8.slice().buffer,
      receive: [],
    });
    await post({
      type: 'rollGroupKeys',
      rollId: 43,
      keyId: 9,
      send: new ArrayBuffer(16),
      receive: peers([]),
    });
    await post({
      type: 'rollGroupKeys',
      rollId: 44,
      keyId: 9,
      send: A8.slice().buffer,
      receive: [null],
    });
    const errors = posted.filter((m) => m.type === 'keyError');
    expect(errors.map((e) => e.rollId)).toEqual([42, 43, 44]);
    // A keyError of ANOTHER command carries no rollId: the page's rollover ignores it.
    posted.length = 0;
    await post({ type: 'addReceiveKey', keyId: 7, peer: 'rdave', key: new ArrayBuffer(16) });
    const other = posted.find((m) => m.type === 'keyError');
    expect(other).toBeDefined();
    expect(other!.rollId).toBeUndefined();
  });

  it('holdSend withdraws the send key: no frame is sealed, receive keys stay, and a later roll resumes', async () => {
    await keyAtEpoch7();
    const plain = opus();
    expect(await through('sender', undefined, [opus()])).toHaveLength(1);
    await post({ type: 'report', tag: 'before-hold' });
    const droppedBefore = posted.find((m) => m.type === 'report' && m.tag === 'before-hold')!
      .droppedNoKey as number;
    posted.length = 0;
    await post({ type: 'holdSend' });
    expect(posted).toContainEqual(expect.objectContaining({ type: 'sendHeld', keyId: 7 }));
    // Nothing leaves sealed under the epoch-7 key a removed member still holds.
    expect(await through('sender', undefined, [opus(), opus()])).toEqual([]);
    await post({ type: 'report', tag: 'held' });
    const report = posted.find((m) => m.type === 'report' && m.tag === 'held');
    expect((report!.droppedNoKey as number) - droppedBefore).toBe(2);
    // What others still send under the held keys opens.
    expect(await through('receiver', 'rbob', [await seal(B7, 7, plain)])).toEqual([plain]);
    // The retry of the next wake rolls, and sending resumes under the new id.
    await rollToEpoch8([['rbob', B8]]);
    const sent = await through('sender', undefined, [opus()]);
    expect(sent).toHaveLength(1);
    expect(readKeyId(sent[0])).toBe(8);
  });

  it('restoring a withdrawn send key under the SAME id touches no receive key: no switch is faked, no peer abandoned', async () => {
    await keyAtEpoch7();
    await rollToEpoch8([['rbob', B8]]);
    const plain = opus();
    // Bob is still at epoch 7: his previous key is held, unconfirmed.
    await post({ type: 'holdSend' });
    posted.length = 0;
    await rollToEpoch8([['rbob', B8]]);
    expect(posted).toContainEqual({ type: 'keysRolled', keyId: 8, peers: 1, dropped: [] });
    expect(posted.some((m) => m.type === 'peerNeverSwitched')).toBe(false);
    // Sending resumes under the same id.
    const sent = await through('sender', undefined, [opus()]);
    expect(sent).toHaveLength(1);
    expect(readKeyId(sent[0])).toBe(8);
    // Bob's previous key was not replaced by a copy of the current one: epoch-7 frames still open,
    // and a LATER real roll still reports him as a peer that never switched, with the right ids.
    expect(await through('receiver', 'rbob', [await seal(B7, 7, plain)])).toEqual([plain]);
    posted.length = 0;
    await post({
      type: 'rollGroupKeys',
      keyId: 9,
      send: A8.slice().buffer.slice(0),
      receive: peers([['rbob', gen(23)]]),
    });
    expect(posted).toContainEqual(
      expect.objectContaining({ type: 'peerNeverSwitched', peer: 'rbob', abandonedKeyId: 7 })
    );
  });

  it('replaces the secret in place under the SAME id when the page proved by bytes it changed (replace)', async () => {
    await keyAtEpoch7();
    await rollToEpoch8([['rbob', B8]]);
    posted.length = 0;
    const NEW_SEND = gen(41);
    const NEW_BOB = gen(42);
    await post({
      type: 'rollGroupKeys',
      keyId: 8,
      replace: true,
      send: NEW_SEND.slice().buffer,
      receive: peers([['rbob', NEW_BOB]]),
    });
    expect(posted).toContainEqual(expect.objectContaining({ type: 'keysRolled', keyId: 8 }));
    expect(posted.some((m) => m.type === 'keyError')).toBe(false);
    const plain = opus();
    // Sealed under the NEW secret, same id; the old secret opens nothing any more.
    expect(readKeyId((await through('sender', undefined, [opus()]))[0])).toBe(8);
    expect(await through('receiver', 'rbob', [await seal(NEW_BOB, 8, plain)])).toEqual([plain]);
    expect(await through('receiver', 'rbob', [await seal(B8, 8, plain)])).toEqual([]);
    // Without the flag the same set is still a refusal: the ids cannot tell the secrets apart.
    posted.length = 0;
    await post({
      type: 'rollGroupKeys',
      keyId: 8,
      send: gen(43).slice().buffer,
      receive: peers([['rbob', gen(44)]]),
    });
    expect(posted).toContainEqual(expect.objectContaining({ type: 'keyError' }));
  });

  it('refuses a same-id restore whose send key is not the one withdrawn, at error, and stays held', async () => {
    await keyAtEpoch7();
    await rollToEpoch8([['rbob', B8]]);
    await post({ type: 'holdSend' });
    posted.length = 0;
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await post({
        type: 'rollGroupKeys',
        keyId: 8,
        send: gen(31).slice().buffer,
        receive: peers([['rbob', B8]]),
      });
      expect(error).toHaveBeenCalledWith(expect.stringContaining('another send key'));
    } finally {
      error.mockRestore();
    }
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: 'keyError',
        detail: expect.stringContaining('another send key than the one withdrawn'),
      })
    );
    expect(posted.some((m) => m.type === 'keysRolled')).toBe(false);
    // Still held: nothing is sealed.
    expect(await through('sender', undefined, [opus()])).toEqual([]);
    // The right key restores it.
    await rollToEpoch8([['rbob', B8]]);
    expect(await through('sender', undefined, [opus()])).toHaveLength(1);
  });

  it('a second roll before a peer ever switched logs the never-switched peer, apart from stragglers', async () => {
    await keyAtEpoch7();
    await rollToEpoch8([['rbob', B8]]);
    const B9 = gen(23);
    const countsOf = async (tag: string) => {
      await post({ type: 'report', tag });
      const rep = posted.find((m) => m.type === 'report' && m.tag === tag);
      return { ...(rep!.byPeer as Record<string, Record<string, number>>).rbob };
    };
    const before = await countsOf('never-before');
    posted.length = 0;
    // Bob never sent under key 8; the group moves again.
    await post({
      type: 'rollGroupKeys',
      keyId: 9,
      send: A8.slice().buffer.slice(0),
      receive: peers([['rbob', B9]]),
    });
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: 'peerNeverSwitched',
        peer: 'rbob',
        abandonedKeyId: 7,
        heldKeyId: 8,
        newKeyId: 9,
      })
    );
    const plain = opus();
    // His frames still sealed under key 7 are neither stragglers of a switch nor an unknown id.
    expect(await through('receiver', 'rbob', [await seal(B7, 7, plain)])).toEqual([]);
    const after = await countsOf('never-after');
    expect(after.neverSwitched - before.neverSwitched).toBe(1);
    expect(after.lateRetired - before.lateRetired).toBe(0);
    expect(after.unknownKeyId - before.unknownKeyId).toBe(0);
  });

  it('a receiver that only ever saw unknown key ids posts undecryptable once, like a wrong key', async () => {
    await keyAtEpoch7();
    const plain = opus();
    await post({ type: 'report', tag: 'unknown-before' });
    const before = (
      posted.find((m) => m.type === 'report' && m.tag === 'unknown-before')!.byPeer as Record<
        string,
        Record<string, number>
      >
    ).rbob;
    posted.length = 0;
    const frames = [];
    // Another generation entirely (a build with random IVs would do the same): never held here.
    for (let i = 0; i < 100; i++) frames.push(await seal(gen(29), 4242, plain));
    expect(await through('receiver', 'rbob', frames)).toEqual([]);
    const notices = posted.filter((m) => m.type === 'undecryptable');
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ peer: 'rbob', failures: 100 });
    await post({ type: 'report', tag: 'unknown' });
    const report = posted.find((m) => m.type === 'report' && m.tag === 'unknown');
    const counts = (report!.byPeer as Record<string, Record<string, number>>).rbob;
    // Still no AES-GCM failure: the id named no key, none was tried.
    expect(counts.failed).toBe(before.failed);
    expect(counts.unknownKeyId - before.unknownKeyId).toBe(100);
  });

  it('refuses group keys without a key id, and a late receive key of another generation', async () => {
    await post({ type: 'setGroupKeys', send: A7.slice().buffer, receive: peers([['rbob', B7]]) });
    expect(posted).toContainEqual({
      type: 'keyError',
      detail: 'group call keys without a valid key id',
    });
    await keyAtEpoch7();
    posted.length = 0;
    await post({ type: 'addReceiveKey', keyId: 8, peer: 'rdave', key: D8.slice().buffer });
    // TYPED, never a keyError (a prose refusal would fail the leg): the page routes it to the
    // roll waiters. Nothing is stored for the participant.
    expect(posted).toContainEqual({ type: 'staleKeyId', peer: 'rdave', keyId: 8, heldKeyId: 7 });
    expect(posted.some((m) => m.type === 'keyError' || m.type === 'peerKeyReady')).toBe(false);
    expect(await through('receiver', 'rdave', [await seal(D8, 8, opus())])).toEqual([]);
  });

  it('a stale receive key is answered typed after a rollover too, and is never stored', async () => {
    await keyAtEpoch7();
    await rollToEpoch8([['rbob', B8]]);
    posted.length = 0;
    // Derived for epoch 7, posted after the roll to 8 was applied.
    await post({ type: 'addReceiveKey', keyId: 7, peer: 'rdave', key: D8.slice().buffer });
    expect(posted).toContainEqual({ type: 'staleKeyId', peer: 'rdave', keyId: 7, heldKeyId: 8 });
    expect(posted.some((m) => m.type === 'keyError' || m.type === 'peerKeyReady')).toBe(false);
    expect(await through('receiver', 'rdave', [await seal(D8, 8, opus())])).toEqual([]);
  });

  it('takes a receive key while the send key is withdrawn: receiving does not need one', async () => {
    await keyAtEpoch7();
    await post({ type: 'holdSend' });
    posted.length = 0;
    const D7 = gen(29);
    await post({ type: 'addReceiveKey', keyId: 7, peer: 'rdave', key: D7.slice().buffer });
    expect(posted).toContainEqual({ type: 'peerKeyReady', peer: 'rdave' });
    expect(posted.some((m) => m.type === 'keyError')).toBe(false);
    const plain = opus();
    expect(await through('receiver', 'rdave', [await seal(D7, 7, plain)])).toEqual([plain]);
  });

  it('a refused rollover leaves the previous keys in place - all or nothing', async () => {
    await keyAtEpoch7();
    await post({
      type: 'rollGroupKeys',
      keyId: 8,
      send: A8.slice().buffer,
      receive: peers([
        ['rbob', B8],
        ['rcarol', B8],
      ]),
    });
    const plain = opus();
    expect(readKeyId((await through('sender', undefined, [opus()]))[0])).toBe(7);
    expect(await through('receiver', 'rbob', [await seal(B7, 7, plain)])).toEqual([plain]);
  });
});
