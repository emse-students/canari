import { describe, expect, it } from 'vitest';
import {
  assetOfPath,
  assetPathOfUrl,
  assetUrl,
  TRANSCRIPTION_ASSETS,
  TRANSCRIPTION_KIT_BASE,
  TRANSCRIPTION_MODEL_ID,
  TRANSCRIPTION_TOTAL_BYTES,
} from './assets';
import { KIT_RUNTIME_WASM } from './whisperEngine';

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

  it('holds the runtime file the engine hands to the library, and the model both halves', () => {
    expect(assetOfPath(KIT_RUNTIME_WASM)).toBeDefined();
    const dir = TRANSCRIPTION_MODEL_ID;
    for (const needed of [
      'config.json',
      'generation_config.json',
      'preprocessor_config.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'onnx/encoder_model_quantized.onnx',
      'onnx/decoder_model_merged_quantized.onnx',
    ]) {
      expect(assetOfPath(`${dir}/${needed}`), needed).toBeDefined();
    }
  });

  it('names the exact sum of its files, which is what the consent says', () => {
    expect(TRANSCRIPTION_TOTAL_BYTES).toBe(TRANSCRIPTION_ASSETS.reduce((n, f) => n + f.bytes, 0));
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
