// bun tools/transcription-assets/build.mjs --out <dir> [--hf-mirror <dir>]
//
// Writes the on-device transcription kit into <dir>/<version>/, ready to be served from the app's
// own origin at /transcription/<version>/. Every file is checked against the manifest's size and
// SHA-256 BEFORE it is written: a file that differs fails the build.
//
//   model files   downloaded from Hugging Face at the manifest's pinned commit (a BUILD-time
//                 request from the CI runner; no user's browser ever calls that host)
//   runtime wasm  copied from the exact onnxruntime-web the lockfile installed in frontend/node_modules
//
// --hf-mirror <dir> reads the model files from a local folder laid out as <dir>/<repo>/<file>
// instead of the network (a rerun without a download).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { huggingFaceUrl, verifyAgainstManifest } from './lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const manifestPath = join(root, 'frontend/src/lib/transcription/assets.manifest.json');

function argument(name) {
  const at = process.argv.indexOf(name);
  return at === -1 ? null : (process.argv[at + 1] ?? null);
}

const out = argument('--out');
if (!out) {
  console.error('usage: bun tools/transcription-assets/build.mjs --out <dir> [--hf-mirror <dir>]');
  process.exit(2);
}
const mirror = argument('--hf-mirror');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));

async function bytesOf(entry) {
  const { source } = entry;
  if (source.kind === 'huggingface') {
    if (mirror) return new Uint8Array(await readFile(join(mirror, source.repo, source.file)));
    const url = huggingFaceUrl(source);
    console.log('fetch', url);
    // A build-time download from a third party: three attempts, each failure logged, then the build fails.
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return new Uint8Array(await response.arrayBuffer());
      } catch (err) {
        console.error(`${entry.path}: attempt ${attempt} of 3 failed: ${err.message}`);
        if (attempt >= 3) throw new Error(`${entry.path}: ${err.message} from ${url}`);
        await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
      }
    }
  }
  if (source.kind === 'npm-package') {
    return new Uint8Array(
      await readFile(join(root, 'frontend/node_modules', source.pkg, source.file))
    );
  }
  throw new Error(`${entry.path}: unknown source kind "${source.kind}"`);
}

let total = 0;
for (const entry of manifest.files) {
  const bytes = await bytesOf(entry);
  verifyAgainstManifest(entry, bytes);
  const target = join(out, manifest.version, entry.path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
  total += bytes.length;
  console.log('ok  ', entry.path, bytes.length);
}
console.log(
  `kit ${manifest.version}: ${manifest.files.length} files, ${total} bytes -> ${join(out, manifest.version)}`
);
