import { createRequire } from 'node:module';
import path from 'node:path';

/** The import `@huggingface/transformers` makes that this plugin redirects. */
export const ORT_WEBGPU_SPECIFIER = 'onnxruntime-web/webgpu';

/**
 * Where the CPU build of `onnxruntime-web`, in its EXTERNAL-wasm form, lives: a loader that is handed
 * its WebAssembly (the consent-gated, hash-checked kit file) instead of fetching one.
 *
 * @param {string} fromFile a file of this package, to resolve `onnxruntime-web` from
 */
export function ortWasmEntry(fromFile) {
  // package.json is not an export of the package: resolve a public subpath, which lives in dist/.
  const cjs = createRequire(fromFile).resolve('onnxruntime-web/wasm');
  return path.join(path.dirname(cjs), 'ort.wasm.min.mjs');
}

/**
 * Vite plugin, for the TRANSCRIPTION WORKER's bundle: `@huggingface/transformers` imports
 * `onnxruntime-web/webgpu`, whose default build embeds `new URL("ort-wasm-...wasm", import.meta.url)`
 * - Vite would emit a 27 MB WebAssembly file into the build, native apps included. The shipped model
 * is quantised and runs on the CPU build only, so THAT ONE IMPORT, made from that ONE package, is
 * pointed at the external-wasm CPU build. Nothing else resolves differently (no global alias, no
 * global resolve condition): `transcriptionRuntime.test.ts` covers the scoping.
 *
 * @param {string} [fromFile] where to resolve `onnxruntime-web` from (tests pass their own)
 * @returns {import('vite').Plugin}
 */
export function transcriptionRuntime(fromFile = import.meta.url) {
  const entry = ortWasmEntry(fromFile);
  return {
    name: 'transcription-runtime',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source !== ORT_WEBGPU_SPECIFIER || !importer) return null;
      const fromTransformers = /[\\/]node_modules[\\/]@huggingface[\\/]transformers[\\/]/.test(
        importer
      );
      return fromTransformers ? entry : null;
    },
  };
}
