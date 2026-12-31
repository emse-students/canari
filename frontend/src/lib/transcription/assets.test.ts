import { describe, expect, it, vi } from 'vitest';
import {
  assetOfPath,
  assetsForLanguage,
  engineOfManifest,
  kitBytesForLanguage,
  TRANSCRIPTION_LARGEST_DOWNLOAD_BYTES,
  packPathOfLanguage,
  TRANSCRIPTION_ENGINE,
  TRANSCRIPTION_PACKS,
  TRANSCRIPTION_PUNCTUATION_PATH,
  TRANSCRIPTION_VAD_PATH,
  TRANSCRIPTION_WASM,
  assetPathOfUrl,
  assetUrl,
  TRANSCRIPTION_ASSETS,
  TRANSCRIPTION_KIT_BASE,
  TRANSCRIPTION_MODEL_ID,
  TRANSCRIPTION_TOTAL_BYTES,
} from './assets';

describe('the kit manifest', () => {
  it('pins every file by size and a SHA-256, once each', () => {
    const paths = new Set<string>();
    for (const file of TRANSCRIPTION_ASSETS) {
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(file.bytes).toBeGreaterThan(0);
      expect(paths.has(file.path)).toBe(false);
      paths.add(file.path);
    }
  });

  it('holds every file the TinyASR engine reads: a pack per language, both wasm builds, VAD, punctuation', () => {
    expect(TRANSCRIPTION_ENGINE).toBe('tinyasr');
    for (const language of ['fr', 'en']) {
      expect(assetOfPath(packPathOfLanguage(language) ?? ''), language).toBeDefined();
    }
    for (const path of [
      TRANSCRIPTION_WASM.simd,
      TRANSCRIPTION_WASM.relaxed,
      TRANSCRIPTION_VAD_PATH,
      TRANSCRIPTION_PUNCTUATION_PATH,
    ]) {
      expect(assetOfPath(path), path).toBeDefined();
    }
  });

  it('serves French from the fr-de pack and English from en-es-it-pt, and no other language', () => {
    expect(TRANSCRIPTION_PACKS.fr).toMatch(/fr-de\.tzf\.gz$/);
    expect(TRANSCRIPTION_PACKS.en).toMatch(/en-es-it-pt\.tzf\.gz$/);
    expect(packPathOfLanguage('de')).toBeNull();
  });

  it('names the exact sum of its files, which is what the consent says', () => {
    expect(TRANSCRIPTION_TOTAL_BYTES).toBe(TRANSCRIPTION_ASSETS.reduce((n, f) => n + f.bytes, 0));
  });
});

describe('what a language needs', () => {
  it('leaves out the packs of the other languages, so French is about 36 MB and not 69', () => {
    const fr = assetsForLanguage(TRANSCRIPTION_ASSETS, 'fr').map((f) => f.path);
    expect(fr).toContain(TRANSCRIPTION_PACKS.fr);
    expect(fr).not.toContain(TRANSCRIPTION_PACKS.en);
    const en = assetsForLanguage(TRANSCRIPTION_ASSETS, 'en').map((f) => f.path);
    expect(en).toContain(TRANSCRIPTION_PACKS.en);
    expect(en).not.toContain(TRANSCRIPTION_PACKS.fr);
    for (const shared of [
      TRANSCRIPTION_VAD_PATH,
      TRANSCRIPTION_PUNCTUATION_PATH,
      TRANSCRIPTION_WASM.simd,
      TRANSCRIPTION_WASM.relaxed,
    ]) {
      expect(fr).toContain(shared);
      expect(en).toContain(shared);
    }
    expect(kitBytesForLanguage('fr')).toBeGreaterThan(35_000_000);
    expect(kitBytesForLanguage('fr')).toBeLessThan(40_000_000);
    expect(TRANSCRIPTION_LARGEST_DOWNLOAD_BYTES).toBe(
      Math.max(...Object.keys(TRANSCRIPTION_PACKS).map(kitBytesForLanguage))
    );
    expect(kitBytesForLanguage('en')).toBeLessThan(TRANSCRIPTION_TOTAL_BYTES - 30_000_000);
  });
});

describe('the engine a manifest declares', () => {
  it('accepts the two engines and refuses any other: no silent default model', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(engineOfManifest('tinyasr')).toBe('tinyasr');
    expect(engineOfManifest('whisper')).toBe('whisper');
    expect(() => engineOfManifest('vosk')).toThrow(/unknown transcription engine/);
    vi.restoreAllMocks();
  });
});

describe('kit URLs', () => {
  const origin = 'https://app.example';

  it('is a path of this origin, versioned', () => {
    expect(TRANSCRIPTION_KIT_BASE).toMatch(/^\/transcription\/v\d+\/$/);
    expect(assetUrl('a/b.json')).toBe(`${TRANSCRIPTION_KIT_BASE}a/b.json`);
  });

  it('maps a URL of the kit back to its path, and refuses every other one', () => {
    const path = `${TRANSCRIPTION_MODEL_ID}/config.json`;
    expect(assetPathOfUrl(`${origin}${assetUrl(path)}`, origin)).toBe(path);
    expect(assetPathOfUrl(assetUrl(path), origin)).toBe(path);
    expect(assetPathOfUrl(`https://huggingface.co${assetUrl(path)}`, origin)).toBeNull();
    expect(assetPathOfUrl(`${origin}/other/${path}`, origin)).toBeNull();
    expect(assetPathOfUrl('http://[bad', origin)).toBeNull();
  });
});
