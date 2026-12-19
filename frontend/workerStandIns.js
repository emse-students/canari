import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
/** @param {string} p */
const posix = (p) => p.replaceAll(String.fromCharCode(92), '/');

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

/** The ONLY worker entry that links the stand-ins: the browser-wide MLS worker. */
export const STAND_IN_ENTRY = 'src/lib/workers/mlsHost.sharedworker.ts';

/** @param {unknown} input rollup's `input` option: a string, an array or a name-to-path record. */
function inputPaths(input) {
  if (typeof input === 'string') return [input];
  if (Array.isArray(input)) return input.map(String);
  return input && typeof input === 'object' ? Object.values(input).map(String) : [];
}

/**
 * Vite plugin: resolves each page module of {@link WORKER_STAND_INS} to its stand-in, whatever
 * spelling the importer used (`$lib/stores/auth`, `./auth`, `../stores/auth`), because it compares
 * what the import RESOLVES to.
 *
 * ONLY FOR THE BROWSER-WIDE MLS WORKER'S BUNDLE ({@link STAND_IN_ENTRY}): it is that worker whose
 * service closure is the page app on purpose. In any other worker pass the plugin does nothing, so a
 * dedicated worker that reaches `stores/auth` still fails `workerScope.test.ts`, as the page runtime
 * must never be linked silently into a worker (the `1.4.1-alpha.2` class of defect).
 *
 * @param {{ entries?: string[] }} [config] the entries that link the stand-ins; the browser-wide MLS
 *   worker alone by default. A test that proves the service runs in a worker scope passes its fixture.
 * @returns {import('vite').Plugin}
 */
export function workerStandIns(config = {}) {
  const entries = config.entries ?? [STAND_IN_ENTRY];
  const lib = path.join(root, 'src/lib');
  const swaps = new Map(
    WORKER_STAND_INS.map(([page, standIn]) => [
      posix(path.join(lib, `${page}.ts`)),
      path.join(lib, `${standIn}.ts`),
    ])
  );
  let active = false;
  return {
    name: 'worker-stand-ins',
    enforce: 'pre',
    options(rollupOptions) {
      active = inputPaths(rollupOptions.input).some((p) =>
        entries.some((e) => posix(p).endsWith(e))
      );
      return null;
    },
    async resolveId(source, importer, options) {
      if (!active || !importer || options?.isEntry) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      const standIn = resolved && swaps.get(posix(resolved.id));
      return standIn ? posix(standIn) : null;
    },
  };
}
