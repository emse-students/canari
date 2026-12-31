// Decodes the QR from a rendered PNG, with jsQR. Usage: bun decode.mjs file.png
import { PNG } from 'pngjs@7.0.0'; import jsQR from 'jsqr@1.4.0'; import { readFileSync } from 'fs';
for (const f of process.argv.slice(2)) {
  const p = PNG.sync.read(readFileSync(f));
  const r = jsQR(new Uint8ClampedArray(p.data), p.width, p.height);
  console.log(f, p.width + 'x' + p.height, '->', r ? r.data : 'NOT DECODED');
}
