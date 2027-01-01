import { mkdirSync, writeFileSync } from 'node:fs';
const w = process.argv.indexOf('--work');
if (w === -1) throw new Error('usage: bun server.mjs --work <dir made by prepare.mjs>');
const D = process.argv[w + 1];
mkdirSync(D + '/results', { recursive: true });
const H = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
// --tinyasr <dir>: the TinyASR web build and packs (*.wasm, models/*.gz), served at /tinyasr/
const t = process.argv.indexOf('--tinyasr');
const maps = {
  ...(t === -1 ? {} : { '/tinyasr/': process.argv[t + 1] + '/' }),
  '/lib/': import.meta.dir + '/../../frontend/node_modules/@huggingface/transformers/dist/',
  '/ort/': import.meta.dir + '/../../frontend/node_modules/onnxruntime-web/dist/',
  '/models/': D + '/models/',
  '/data/': D + '/',
};
Bun.serve({
  port: 8765,
  hostname: '127.0.0.1',
  async fetch(req) {
    const u = new URL(req.url);
    if (req.method === 'POST' && u.pathname === '/results') {
      writeFileSync(D + '/results/' + u.searchParams.get('name') + '.json', await req.text());
      return new Response('ok', { headers: H });
    }
    if (u.pathname === '/')
      return new Response(Bun.file(import.meta.dir + '/bench.html'), {
        headers: { ...H, 'content-type': 'text/html' },
      });
    if (u.pathname === '/tinyasr.html')
      return new Response(Bun.file(import.meta.dir + '/bench-tinyasr.html'), {
        headers: { ...H, 'content-type': 'text/html' },
      });
    for (const [p, dir] of Object.entries(maps))
      if (u.pathname.startsWith(p)) {
        const f = Bun.file(dir + decodeURIComponent(u.pathname.slice(p.length)));
        if (await f.exists()) return new Response(f, { headers: H });
      }
    return new Response('nf', { status: 404, headers: H });
  },
});
console.log('up');
