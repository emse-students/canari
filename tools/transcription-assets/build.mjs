// bun tools/transcription-assets/build.mjs --out <dir> [--hf-mirror <dir>] [--manifest <file>]
//
// Writes the on-device transcription kit into <dir>/<version>/, ready to be served from the app's
// own origin at /transcription/<version>/. Every file is checked against the manifest's size and
// SHA-256 BEFORE it is written: a file that differs fails the build.
//
//   model files   downloaded from Hugging Face at the manifest's pinned commit (a BUILD-time
//                 request from the CI runner; no user's browser ever calls that host)
//   TinyASR wasm  downloaded from the engine repository at the manifest's pinned commit (github)
//   ort wasm      (rollback manifest only) copied from the onnxruntime-web the lockfile installed
//
// A file already in <dir> that matches the manifest is KEPT (the CI restores the directory from a
// cache keyed by the manifest, so a release downloads nothing and needs no node_modules).
//
// THE TREE IS DETERMINISTIC: every file and directory gets the fixed epoch and mode of lib.mjs, so
// the Docker layer built from it has the same digest on every release (it was 266 MB, now about 68 MB: a layer that
// changed would be pushed and pulled again each time). `kit.test.mjs` asserts it.
//
// --hf-mirror <dir> reads the model files from a local folder laid out as <dir>/<repo>/<file>
// instead of the network (a rerun without a download).
import { chmod, mkdir, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fetchPinned,
  githubRawUrl,
  huggingFaceUrl,
  KIT_DIR_MODE,
  KIT_EPOCH_SECONDS,
  KIT_FILE_MODE,
  verifyAgainstManifest,
} from './lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');

function argument(name) {
  const at = process.argv.indexOf(name);
  return at === -1 ? null : (process.argv[at + 1] ?? null);
}

const out = argument('--out');
if (!out) {
  console.error(
    'usage: bun tools/transcription-assets/build.mjs --out <dir> [--hf-mirror <dir>] [--manifest <file>]'
  );
  process.exit(2);
}
const mirror = argument('--hf-mirror');
const manifestPath =
  argument('--manifest') ?? join(root, 'frontend/src/lib/transcription/assets.manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const kitDir = join(out, manifest.version);

async function bytesOf(entry) {
  const { source } = entry;
  if (source.kind === 'huggingface') {
    if (mirror) return new Uint8Array(await readFile(join(mirror, source.repo, source.file)));
    const url = huggingFaceUrl(source);
    console.log('fetch', url);
    return fetchPinned(url, entry);
  }
  if (source.kind === 'github') {
    if (mirror) return new Uint8Array(await readFile(join(mirror, source.repo, source.file)));
    const url = githubRawUrl(source);
    console.log('fetch', url);
    return fetchPinned(url, entry);
  }
  if (source.kind === 'repo') {
    return new Uint8Array(await readFile(join(root, source.file)));
  }
  if (source.kind === 'npm-package') {
    return new Uint8Array(
      await readFile(join(root, 'frontend/node_modules', source.pkg, source.file))
    );
  }
  throw new Error(`${entry.path}: unknown source kind "${source.kind}"`);
}

/** The bytes already in the kit directory when they are the manifest's, else `null`. */
async function keptBytes(entry) {
  try {
    const bytes = new Uint8Array(await readFile(join(kitDir, entry.path)));
    verifyAgainstManifest(entry, bytes);
    return bytes;
  } catch (err) {
    if (err.code !== 'ENOENT') console.log('stale', entry.path, '-', err.message);
    return null;
  }
}

/** Every file and directory under `dir`, `dir` itself last of its own subtree. */
async function walk(dir, visit) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, item.name);
    if (item.isDirectory()) await walk(full, visit);
    await visit(full, item.isDirectory());
  }
}

// The attribution notice and licence text are served in the kit but are NOT downloaded assets: they live beside
// `files` so the client never fetches it. Same pin (size and SHA-256), built into the same tree.
// Decided 2027-01-01 by the lead during the owner's absence (Apache-2.0 attribution as a NOTICE).
const built = manifest.notices ? [...manifest.files, ...manifest.notices] : manifest.files;
let total = 0;
for (const entry of built) {
  const kept = await keptBytes(entry);
  const bytes = kept ?? (await bytesOf(entry));
  if (!kept) verifyAgainstManifest(entry, bytes);
  const target = join(kitDir, entry.path);
  if (!kept) {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  total += bytes.length;
  console.log(kept ? 'kept' : 'ok  ', entry.path, bytes.length);
}

// Normalise last, once every write is done (a write moves its directory's mtime).
await walk(kitDir, async (path, isDirectory) => {
  await chmod(path, isDirectory ? KIT_DIR_MODE : KIT_FILE_MODE);
  await utimes(path, KIT_EPOCH_SECONDS, KIT_EPOCH_SECONDS);
});
await chmod(kitDir, KIT_DIR_MODE);
await utimes(kitDir, KIT_EPOCH_SECONDS, KIT_EPOCH_SECONDS);
console.log(`kit ${manifest.version}: ${built.length} files, ${total} bytes -> ${kitDir}`);
