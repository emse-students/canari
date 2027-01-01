import { describe, expect, it, vi } from 'vitest';
import { TRANSCRIPTION_KIT_BASE, TRANSCRIPTION_PACKS, type TranscriptionAsset } from './assets';
import {
  downloadKit,
  kitStatus,
  readKitFile,
  sha256Hex,
  TranscriptionKitError,
  type KitEnvironment,
} from './assetStore';

const ORIGIN = 'https://app.example';
const enc = (s: string) => new TextEncoder().encode(s) as Uint8Array<ArrayBuffer>;

/** A Cache that keeps responses in a Map, keyed by absolute URL. */
function fakeCache() {
  const store = new Map<string, Uint8Array<ArrayBuffer>>();
  const cache = {
    match: async (key: string) => (store.has(key) ? new Response(store.get(key)!) : undefined),
    put: async (key: string, response: Response) => {
      store.set(key, new Uint8Array(await response.arrayBuffer()));
    },
    keys: async () => [...store.keys()].map((key) => new Request(key)),
    delete: async (request: Request) => store.delete(request.url),
  } as unknown as Cache;
  return { cache, store };
}

async function assetOf(path: string, content: string): Promise<TranscriptionAsset> {
  const bytes = enc(content);
  return { path, bytes: bytes.length, sha256: await sha256Hex(bytes) };
}

function setup(
  assets: TranscriptionAsset[],
  files: Record<string, string | number>,
  overrides: Partial<KitEnvironment> = {}
) {
  const { cache, store } = fakeCache();
  const fetched: string[] = [];
  const env: KitEnvironment = {
    openCache: async () => cache,
    fetchFile: async (url) => {
      fetched.push(url);
      const path = url.replace(/^\/transcription\/v\d+\//, '');
      const body = files[path];
      if (typeof body === 'number') return new Response('', { status: body });
      if (body === undefined) return new Response('', { status: 404 });
      return new Response(enc(body));
    },
    digest: sha256Hex,
    freeBytes: async () => null,
    origin: ORIGIN,
    assets,
    ...overrides,
  };
  return { env, store, fetched };
}

describe('downloadKit', () => {
  it('stores each file only after its size and hash match, and reports progress to the total', async () => {
    const a = await assetOf('m/a.json', 'alpha-content');
    const b = await assetOf('m/b.onnx', 'beta-content-longer');
    const { env, store } = setup([a, b], {
      'm/a.json': 'alpha-content',
      'm/b.onnx': 'beta-content-longer',
    });
    const seen: number[] = [];
    await downloadKit({ onProgress: (p) => seen.push(p.loadedBytes) }, env);
    expect(store.size).toBe(2);
    expect(seen[0]).toBe(0);
    expect(seen[seen.length - 1]).toBe(a.bytes + b.bytes);
    expect((await kitStatus(env)).ready).toBe(true);
  });

  it('purges the files of an older kit version and keeps the current ones', async () => {
    const a = await assetOf('m/a.json', 'alpha-content');
    const { env, store } = setup([a], { 'm/a.json': 'alpha-content' });
    const old = `${ORIGIN}/transcription/v0/m/old.onnx`;
    store.set(old, enc('stale'));
    await downloadKit({}, env);
    expect(store.has(old)).toBe(false);
    expect(store.size).toBe(1);
    await downloadKit({}, env);
    expect(store.size).toBe(1);
  });

  it('asks for the kit with no credentials, no cache and no referrer', async () => {
    const { cache } = fakeCache();
    const fetchSpy = vi.fn(async () => new Response('', { status: 404 }));
    vi.stubGlobal('caches', { open: async () => cache });
    vi.stubGlobal('fetch', fetchSpy);
    try {
      await expect(downloadKit({})).rejects.toBeInstanceOf(TranscriptionKitError);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const init = (fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init).toMatchObject({
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  });

  it('refuses bytes that are not the pinned ones and stores nothing of them', async () => {
    const a = await assetOf('m/a.json', 'alpha-content');
    // Same length, different bytes: only the hash can tell.
    const { env, store } = setup([a], { 'm/a.json': 'alpha-CONTENT' });
    await expect(downloadKit({}, env)).rejects.toMatchObject({ fault: 'integrity' });
    expect(store.size).toBe(0);
  });

  it('refuses a body of the wrong length', async () => {
    const a = await assetOf('m/a.json', 'alpha-content');
    const { env, store } = setup([a], { 'm/a.json': 'alpha' });
    await expect(downloadKit({}, env)).rejects.toMatchObject({ fault: 'integrity' });
    expect(store.size).toBe(0);
  });

  it('says not-found when the host does not serve the kit, and unreachable on a drop', async () => {
    const a = await assetOf('m/a.json', 'alpha-content');
    const missing = setup([a], {});
    await expect(downloadKit({}, missing.env)).rejects.toMatchObject({ fault: 'not-found' });
    const down = setup([a], { 'm/a.json': 503 });
    await expect(downloadKit({}, down.env)).rejects.toMatchObject({ fault: 'unreachable' });
    const offline = setup(
      [a],
      {},
      {
        fetchFile: async () => {
          throw new TypeError('network');
        },
      }
    );
    await expect(downloadKit({}, offline.env)).rejects.toMatchObject({ fault: 'unreachable' });
  });

  it('keeps the files already verified: a second call fetches only the rest', async () => {
    const a = await assetOf('m/a.json', 'alpha-content');
    const b = await assetOf('m/b.onnx', 'beta-content-longer');
    const first = setup([a, b], { 'm/a.json': 'alpha-content' });
    await expect(downloadKit({}, first.env)).rejects.toMatchObject({ fault: 'not-found' });
    expect(first.store.size).toBe(1);
    const second = setup(
      [a, b],
      { 'm/a.json': 'alpha-content', 'm/b.onnx': 'beta-content-longer' },
      {
        openCache: first.env.openCache,
      }
    );
    await downloadKit({}, second.env);
    expect(second.fetched).toEqual([`${TRANSCRIPTION_KIT_BASE}m/b.onnx`]);
  });

  it('does nothing when the kit is complete', async () => {
    const a = await assetOf('m/a.json', 'alpha-content');
    const { env, fetched } = setup([a], { 'm/a.json': 'alpha-content' });
    await downloadKit({}, env);
    await downloadKit({}, env);
    expect(fetched).toHaveLength(1);
  });

  it('refuses up front when the device has no room for what is missing', async () => {
    const a = await assetOf('m/a.json', 'alpha-content');
    const { env, fetched } = setup(
      [a],
      { 'm/a.json': 'alpha-content' },
      { freeBytes: async () => 3 }
    );
    await expect(downloadKit({}, env)).rejects.toMatchObject({ fault: 'storage' });
    expect(fetched).toHaveLength(0);
  });

  it('turns a refused cache write into storage, not a silent loss', async () => {
    const a = await assetOf('m/a.json', 'alpha-content');
    const { env } = setup(
      [a],
      { 'm/a.json': 'alpha-content' },
      {
        openCache: async () =>
          ({
            match: async () => undefined,
            put: async () => {
              throw new DOMException('quota', 'QuotaExceededError');
            },
          }) as unknown as Cache,
      }
    );
    await expect(downloadKit({}, env)).rejects.toMatchObject({ fault: 'storage' });
  });

  it('ends as aborted, not as a failure, when the caller cancels', async () => {
    const a = await assetOf('m/a.json', 'alpha-content');
    const controller = new AbortController();
    const { env, store } = setup(
      [a],
      { 'm/a.json': 'alpha-content' },
      {
        fetchFile: async () => {
          controller.abort();
          throw new DOMException('aborted', 'AbortError');
        },
      }
    );
    const error = await downloadKit({ signal: controller.signal }, env).catch((e) => e);
    expect(error).toBeInstanceOf(TranscriptionKitError);
    expect(error.fault).toBe('aborted');
    expect(store.size).toBe(0);
  });
});

describe('an older kit version', () => {
  it('is purged by the status itself, so it is not kept for a user who never downloads again', async () => {
    const a = await assetOf('m/a.json', 'alpha-content');
    const { env, store } = setup([a], {});
    const old = [
      `${ORIGIN}/transcription/v2/whisper-small/onnx/encoder_model_quantized.onnx`,
      `${ORIGIN}/transcription/v2/ort/ort-wasm-simd-threaded.wasm`,
    ];
    for (const key of old) store.set(key, enc('stale-266-MB'));
    const status = await kitStatus(env);
    for (const key of old) expect(store.has(key)).toBe(false);
    expect(status.storedBytes).toBe(0);
    expect(status.ready).toBe(false);
  });
});

describe('a kit scoped to a language', () => {
  const fr = TRANSCRIPTION_PACKS.fr;
  const en = TRANSCRIPTION_PACKS.en;

  it('requires and fetches only that language pack and the shared files, then only the other pack later', async () => {
    const shared = await assetOf('tinyasr/silero_vad.onnx.gz', 'vad-bytes');
    const packFr = await assetOf(fr, 'french-pack');
    const packEn = await assetOf(en, 'english-pack-longer');
    const files = {
      'tinyasr/silero_vad.onnx.gz': 'vad-bytes',
      [fr]: 'french-pack',
      [en]: 'english-pack-longer',
    };
    const first = setup([shared, packFr, packEn], files);
    first.env.language = 'fr';
    const before = await kitStatus(first.env);
    expect(before.ready).toBe(false);
    expect(before.missing.map((f) => f.path)).toEqual([shared.path, fr]);
    await downloadKit({}, first.env);
    expect(first.fetched).toEqual([
      `${TRANSCRIPTION_KIT_BASE}${shared.path}`,
      `${TRANSCRIPTION_KIT_BASE}${fr}`,
    ]);
    const after = await kitStatus(first.env);
    expect(after.ready).toBe(true);
    expect(after.storedBytes).toBe(shared.bytes + packFr.bytes);

    // The same device, English: not ready, only the English pack is missing.
    const second = setup([shared, packFr, packEn], files, { openCache: first.env.openCache });
    second.env.language = 'en';
    const need = await kitStatus(second.env);
    expect(need.ready).toBe(false);
    expect(need.missing.map((f) => f.path)).toEqual([en]);
    expect(need.missingBytes).toBe(packEn.bytes);
    await downloadKit({}, second.env);
    expect(second.fetched).toEqual([`${TRANSCRIPTION_KIT_BASE}${en}`]);
    // Both packs are kept (the purge only drops files of an older kit), and the status counts both.
    expect(first.store.has(new URL(`${TRANSCRIPTION_KIT_BASE}${fr}`, ORIGIN).href)).toBe(true);
    expect((await kitStatus(second.env)).storedBytes).toBe(
      shared.bytes + packFr.bytes + packEn.bytes
    );
  });
});

describe('readKitFile', () => {
  it('serves only files the manifest owns, from the cache, with no request', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { env } = setup([], {});
    // A path outside the manifest is refused before the cache is even opened.
    expect(await readKitFile('whisper-small/elsewhere.bin', env)).toBeNull();
    warn.mockRestore();
  });
});
