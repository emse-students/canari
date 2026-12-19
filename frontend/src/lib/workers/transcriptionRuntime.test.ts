import { describe, expect, it } from 'vitest';
import {
  ORT_WEBGPU_SPECIFIER,
  ortWasmEntry,
  transcriptionRuntime,
} from '../../../transcriptionRuntime.js';
import { existsSync } from 'node:fs';

type Resolve = (source: string, importer: string | undefined) => unknown;
const resolve = transcriptionRuntime().resolveId as unknown as Resolve;
const lib = '/app/node_modules/@huggingface/transformers/dist/transformers.web.js';

describe('the transcription runtime redirect is scoped to the one import that needs it', () => {
  it("sends the speech library's webgpu import to the CPU, external-wasm build", () => {
    const entry = resolve(ORT_WEBGPU_SPECIFIER, lib);
    expect(entry).toBe(ortWasmEntry(import.meta.url));
    expect(String(entry)).toMatch(/ort\.wasm\.min\.mjs$/);
    expect(existsSync(String(entry))).toBe(true);
  });

  it('leaves the same import from any other importer alone', () => {
    expect(resolve(ORT_WEBGPU_SPECIFIER, '/app/src/lib/other.ts')).toBeNull();
    expect(resolve(ORT_WEBGPU_SPECIFIER, undefined)).toBeNull();
  });

  it('leaves every other import of the speech library alone', () => {
    expect(resolve('onnxruntime-web', lib)).toBeNull();
    expect(resolve('onnxruntime-common', lib)).toBeNull();
    expect(resolve('./local.js', lib)).toBeNull();
  });
});
