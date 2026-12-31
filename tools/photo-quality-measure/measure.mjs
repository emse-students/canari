/**
 * Measures what a post photo weighs at several size/quality settings, through the REAL preparation
 * path: the app's own `compressImage` (frontend/src/lib/media.ts), bundled and run in a headless
 * Chrome, on the SAME synthetic 4032x3024 input the wiki's measurement used
 * (docs/wiki/frontend/modules/posts.md, "What a post sends, measured"). Nothing here changes what the
 * app ships: it only reads `IMAGE_COMPRESS_PRESETS.post` for the row named `shipped`.
 *
 *   bun tools/photo-quality-measure/measure.mjs <out-dir>
 *
 * Prints the bytes of each setting and saves each prepared image into <out-dir> (plus the input),
 * for a side-by-side look. The input is deterministic (a seeded pattern), never a person's photo.
 * Needs Chrome (the machine's, see tools/headless-chrome/chrome.mjs).
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { closeChrome, launchChrome, serveDirectory } from '../headless-chrome/chrome.mjs';

/** Peak-to-peak grain of the synthetic input, tuned so the 2048 px q0.92 row weighs what the wiki measured (436 KB; here 419 KB, an input of 3.36 MB). */
const NOISE = Number(process.env.NOISE ?? 9);
const outDir = process.argv[2];
if (!outDir) {
  console.error('usage: bun tools/photo-quality-measure/measure.mjs <out-dir>');
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const here = import.meta.dir;
const lib = resolve(here, '../../frontend/src/lib');
const work = join(tmpdir(), `photo-quality-measure-${process.pid}`);
const www = join(work, 'www');
mkdirSync(www, { recursive: true });
console.log(`[measure] bundling compressImage from ${lib}`);

/** What a stub answers to any use: callable, indexable, inert. Photos never reach these code paths. */
const INERT =
  'new Proxy(function () {}, { get: () => INERT_, apply: () => undefined, construct: () => ({}) })';
const STUB = new Map();
/** A module of its own per importer, exporting exactly the names that importer asks for. */
function stubFor(path, importer) {
  const key = `${path}#${STUB.size}`;
  const names = new Set();
  let def = false;
  try {
    const src = readFileSync(importer, 'utf8');
    const esc = path.replace(/[.*+?^$()|[\]\\/]/g, '\\$&');
    for (const m of src.matchAll(new RegExp(`import\\s+([^;]*?)\\s+from\\s+['"]${esc}['"]`, 'g'))) {
      const clause = m[1].replace(/^type\s+/, '');
      const named = /\{([^}]*)\}/.exec(clause);
      if (named) {
        for (const part of named[1].split(',')) {
          const n = part
            .trim()
            .replace(/^type\s+/, '')
            .split(/\s+as\s+/)[0]
            .trim();
          if (n) names.add(n);
        }
      }
      if (/^[A-Za-z_$]/.test(clause.replace(/\{[^}]*\}/, '').trim())) def = true;
    }
  } catch (error) {
    console.log(`[measure] cannot read ${importer}: ${String(error)}`);
    // An importer that cannot be read exports nothing: the bundle will say which name is missing.
  }
  STUB.set(key, { names, def });
  return key;
}
const stubResolve = (a) => ({ path: stubFor(a.path, a.importer), namespace: 'stub' });

/** `$lib/...` to the source tree; what a photo never runs (SvelteKit virtuals, Vite-only imports,
 * generated git-ignored files) to an inert stub. */
const alias = {
  name: 'alias',
  setup(build) {
    build.onResolve(
      { filter: /\?(worker|url|raw)|\/wasm\/|\.worklet|\/canari(\.js)?$|^\$(app|env)\// },
      stubResolve
    );
    build.onResolve({ filter: /^\$lib\// }, (a) => {
      const base = join(lib, a.path.slice(5));
      const hit = ['', '.ts', '.svelte.ts', '/index.ts', '.js']
        .map((x) => base + x)
        .find((p) => existsSync(p) && statSync(p).isFile());
      return { path: hit ?? base };
    });
    build.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => {
      const { names, def } = STUB.get(a.path);
      const lines = ['const INERT_ = ' + INERT.replace('INERT_', 'undefined') + ';'];
      for (const n of names) lines.push(`export const ${n} = INERT_;`);
      if (def || names.size === 0) lines.push('export default INERT_;');
      return { contents: lines.join('\n'), loader: 'js' };
    });
  },
};
// `.svelte.ts` modules the graph reaches use runes, which only the Svelte compiler defines; none of
// them runs on the photo path, so inert globals stand in (evaluated first, in its own module).
writeFileSync(
  join(work, 'runes.js'),
  `const id = (v) => v;
const state = Object.assign(id, { raw: id, snapshot: id });
Object.assign(globalThis, {
  $state: state,
  $derived: Object.assign(id, { by: (f) => f() }),
  $effect: Object.assign(() => {}, { pre: () => {}, root: () => () => {} }),
  $props: () => ({}),
  $bindable: id,
  $inspect: () => ({ with: () => {} }),
});`
);
writeFileSync(
  join(work, 'entry.ts'),
  `import './runes.js';
import { compressImage, IMAGE_COMPRESS_PRESETS } from ${JSON.stringify(join(lib, 'media.ts'))};
(window as any).compressImage = compressImage;
(window as any).shippedPreset = IMAGE_COMPRESS_PRESETS.post;
document.title = 'ready';
`
);
const built = await Bun.build({
  entrypoints: [join(work, 'entry.ts')],
  outdir: www,
  target: 'browser',
  plugins: [alias],
});
if (!built.success) {
  for (const l of built.logs) console.error(String(l));
  rmSync(work, { recursive: true, force: true });
  throw new Error('[measure] the bundle failed');
}
writeFileSync(
  join(www, 'index.html'),
  '<!doctype html><meta charset="utf-8"><title>loading</title><script type="module" src="/entry.js"></script>'
);

const server = serveDirectory(www);
const live = new Set();
let side;
try {
  side = await launchChrome({
    name: 'photo-quality-measure',
    profile: join(work, 'profile'),
    url: `http://127.0.0.1:${server.port}/`,
    readyTitle: 'ready',
    live,
    answerMs: 300_000,
    readyMs: 60_000,
    failOnPageError: true,
  });
  // The input: 4032x3024, smooth gradients + seeded edges + seeded noise, as a JPEG whose size is
  // that of a 12 MP phone photo (the wiki's 3.78 MB), found by bisecting the JPEG quality.
  const input = await side.cdp.eval(`(async () => {
    const NOISE = ${NOISE};
    const W = 4032, H = 3024;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    let s = 123456789;
    const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    const grad = g.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, '#2a5d8f'); grad.addColorStop(0.5, '#d9a35b'); grad.addColorStop(1, '#3b2a4a');
    g.fillStyle = grad; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 600; i++) {
      g.fillStyle = 'hsla(' + Math.floor(rnd() * 360) + ',60%,' + Math.floor(20 + rnd() * 60) + '%,0.6)';
      const x = rnd() * W, y = rnd() * H, r = 20 + rnd() * 260;
      g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
    }
    const img = g.getImageData(0, 0, W, H), d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const n = (rnd() - 0.5) * NOISE;
      d[i] += n; d[i + 1] += n; d[i + 2] += n;
    }
    g.putImageData(img, 0, 0);
    const enc = (q) => new Promise((r) => c.toBlob(r, 'image/jpeg', q));
    let lo = 0.5, hi = 0.99, best = await enc(0.9);
    for (let k = 0; k < 6; k++) {
      const q = (lo + hi) / 2, b = await enc(q);
      if (b.size > 3.78e6) hi = q; else { lo = q; best = b; }
    }
    window.__input = new File([best], 'IMG_synthetic.jpg', { type: 'image/jpeg' });
    return { bytes: best.size, width: W, height: H };
  })()`);
  console.log(`[measure] input: ${input.width}x${input.height} JPEG, ${input.bytes} bytes`);
  const settings = [
    { name: 'a-2048-q0.92', maxDim: 2048, q: 0.92, note: 'the wiki baseline (2048 px, 0.92)' },
    { name: 'b-2048-q0.85', maxDim: 2048, q: 0.85, note: '2048 px, quality 0.85' },
    { name: 'c-1600-q0.92', maxDim: 1600, q: 0.92, note: '1600 px, quality 0.92' },
    { name: 'shipped', maxDim: null, q: null, note: 'IMAGE_COMPRESS_PRESETS.post as shipped' },
  ];
  const rows = [];
  for (const s of settings) {
    const r = await side.cdp.eval(`(async () => {
      const p = window.shippedPreset;
      const dim = ${s.maxDim ?? 'null'} ?? p.maxWidth, q = ${s.q ?? 'null'} ?? p.quality;
      const out = await window.compressImage(window.__input, dim, dim, q);
      const bytes = new Uint8Array(await out.file.arrayBuffer());
      let bin = ''; for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return { dim, q, type: out.file.type, width: out.width, height: out.height, size: bytes.length, b64: btoa(bin) };
    })()`);
    const ext = r.type === 'image/webp' ? 'webp' : r.type === 'image/jpeg' ? 'jpg' : 'png';
    const file = join(outDir, `${s.name}.${ext}`);
    writeFileSync(file, Buffer.from(r.b64, 'base64'));
    rows.push({ ...s, ...r, file });
  }
  const inFile = await side.cdp.eval(`(async () => {
    const b = new Uint8Array(await window.__input.arrayBuffer());
    let bin = ''; for (let i = 0; i < b.length; i += 32768) bin += String.fromCharCode(...b.subarray(i, i + 32768));
    return btoa(bin);
  })()`);
  writeFileSync(join(outDir, 'input-4032x3024.jpg'), Buffer.from(inFile, 'base64'));
  console.log('\nsetting          px     q     type        frame       bytes   file');
  for (const r of rows) {
    console.log(
      `${r.name.padEnd(16)} ${String(r.dim).padEnd(6)} ${String(r.q).padEnd(5)} ${r.type.padEnd(11)} ${r.width}x${r.height}  ${String(r.size).padStart(8)}  ${r.file}`
    );
  }
} finally {
  if (side) await closeChrome(side, { live });
  server.stop(true);
  rmSync(work, { recursive: true, force: true });
}
