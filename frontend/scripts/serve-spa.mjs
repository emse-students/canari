import { existsSync, statSync } from 'node:fs';
import { join, normalize } from 'node:path';

/**
 * Serves a static SvelteKit build on a loopback port (0 = a free one), answering any path that is
 * not a file with `index.html` (the app's own `fallback`), as the production server does. Shared by
 * `bun run demo` and the screenshot shooter (`tools/demo-screenshots`).
 *
 * @param {string} dir The build directory.
 * @param {number} [port] The port, 0 for any free one.
 */
export function serveSpa(dir, port = 0) {
  return Bun.serve({
    port,
    hostname: '127.0.0.1',
    fetch(req) {
      const rel = normalize(decodeURIComponent(new URL(req.url).pathname)).replace(/^([/\\])+/, '');
      // Nothing above the build directory is ever served.
      const file = rel.startsWith('..') ? '' : join(dir, rel);
      if (file && existsSync(file) && statSync(file).isFile()) return new Response(Bun.file(file));
      return new Response(Bun.file(join(dir, 'index.html')), {
        headers: { 'content-type': 'text/html' },
      });
    },
  });
}
