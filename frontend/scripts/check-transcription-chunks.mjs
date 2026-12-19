#!/usr/bin/env bun
/**
 * Asserts what a build's OUTPUT says about on-device voice transcription, so the switch cannot lie.
 *
 * `VOICE_TRANSCRIPTION_COMPILED` (`src/lib/features.ts`) is a constant: while it is `false`, the
 * lazy block, its worker and the speech runtime must be ABSENT from the build - the app ships
 * nothing for a feature nobody can reach. When it is `true`, the worker chunk must be there, and a
 * 27 MB ONNX WebAssembly must NEVER be (it is a hosted kit file, `tools/transcription-assets`, not
 * part of any bundle: it would land in every native app).
 *
 * Usage: `bun scripts/check-transcription-chunks.mjs [dir]` (default `build`). Exits non-zero with
 * what it found. A native build has no `client` directory of its own: the check runs on `dir` as given.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** String literals that survive minification and belong to the transcription code or its library. */
export const TELLS = ['automatic-speech-recognition', '[transcription]'];

/**
 * @param {string} dir Directory to walk.
 * @returns {string[]} Every file under it, absolute.
 */
function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/**
 * @param {string} features Text of `features.ts`.
 * @returns {boolean} The value of `VOICE_TRANSCRIPTION_COMPILED`.
 */
export function compiledIn(features) {
  const match = /export const VOICE_TRANSCRIPTION_COMPILED = (true|false);/.exec(features);
  if (!match) throw new Error('VOICE_TRANSCRIPTION_COMPILED is not declared as a boolean constant');
  return match[1] === 'true';
}

/**
 * @param {string} dir The build directory.
 * @param {boolean} compiled Whether the switch is on.
 * @returns {string[]} Problems, empty when the output is what the switch says.
 */
export function problemsOf(dir, compiled) {
  const files = walk(dir);
  const rel = (/** @type {string} */ f) => relative(dir, f).split('\\').join('/');
  const worker = files.filter((f) => /voiceTranscribe\.worker/.test(f));
  const ortWasm = files.filter((f) => /ort-wasm.*\.wasm$/.test(f));
  const problems = ortWasm.map(
    (f) => `${rel(f)}: the ONNX WebAssembly is bundled (it is a hosted kit file)`
  );
  const tellFiles = files.filter(
    (f) => /\.(js|mjs)$/.test(f) && TELLS.some((t) => readFileSync(f, 'utf8').includes(t))
  );
  if (compiled) {
    if (worker.length === 0)
      problems.push('the switch is on but the transcription worker chunk is missing');
  } else {
    for (const f of worker) problems.push(`${rel(f)}: a worker chunk of a switched-off feature`);
    for (const f of tellFiles)
      problems.push(`${rel(f)}: carries transcription code while the switch is off`);
  }
  return problems;
}

if (import.meta.main) {
  const dir = process.argv[2] ?? join(ROOT, 'build');
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    console.error(`check-transcription-chunks: no build at ${dir}`);
    process.exit(2);
  }
  const compiled = compiledIn(readFileSync(join(ROOT, 'src/lib/features.ts'), 'utf8'));
  const problems = problemsOf(dir, compiled);
  if (problems.length > 0) {
    console.error(
      `check-transcription-chunks: switch ${compiled ? 'ON' : 'OFF'}, ${problems.length} problem(s):`
    );
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`check-transcription-chunks: switch ${compiled ? 'ON' : 'OFF'}, the build agrees`);
}
