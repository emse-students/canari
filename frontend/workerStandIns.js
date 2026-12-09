import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
/** @param {string} p */
const posix = (p) => p.split(path.sep).join('/');

/**
 * The modules a WORKER bundle links in place of a page module it cannot load, as `[page module,
 * stand-in]` pairs of `src/lib`-relative paths without extension. Applied by `worker.plugins`
 * (`vite.config.js`) and by `workerScope.test.ts`, so the app's workers and the test that proves they
 * load in a worker scope see ONE mapping. A page's own bundle never sees it.
 */
export const WORKER_STAND_INS = [
  ['stores/auth', 'workers/standIns/auth'],
  ['utils/openExternal', 'workers/standIns/openExternal'],
];

/**
 * Vite plugin: resolves each page module of {@link WORKER_STAND_INS} to its stand-in, whatever
 * spelling the importer used (`$lib/stores/auth`, `./auth`, `../stores/auth`), because it compares
 * what the import RESOLVES to.
 *
 * @returns {import('vite').Plugin}
 */
export function workerStandIns() {
  const lib = path.join(root, 'src/lib');
  const swaps = new Map(
    WORKER_STAND_INS.map(([page, standIn]) => [
      posix(path.join(lib, `${page}.ts`)),
      path.join(lib, `${standIn}.ts`),
    ])
  );
  return {
    name: 'worker-stand-ins',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || options?.isEntry) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      const standIn = resolved && swaps.get(posix(resolved.id));
      return standIn ? posix(standIn) : null;
    },
  };
}
