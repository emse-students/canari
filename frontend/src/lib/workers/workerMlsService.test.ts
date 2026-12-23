/**
 * GATE 7 OF THE BROWSER-WIDE MLS WORKER (docs/wiki/frontend/mls-shared-worker.md): the real
 * `WebMlsService` and the checkpoint persister must RUN in a worker scope - no `window`, no `document`,
 * no `localStorage`. Proven by bundling fixtures that build them and running those in a
 * `node:worker_threads` thread, as `workerScope.test.ts` does for the bare load.
 *
 * WHAT IS PROVEN (the service part closed by pull request 4a, 2026-12-23; pull request 3 had pinned it
 * as a known gap, `rune_outside_svelte`):
 * - the PERSISTER runs: dirty state is written by one flush, a clean flush writes nothing, and the
 *   page's lifecycle installer (which needs a `document`) installs nothing and throws nothing;
 * - the SERVICE runs. `workerScope.test.ts` loads the worker entry, whose service chunk is imported
 *   lazily, so the service's module graph is evaluated HERE: built, connected, paused, destroyed, in
 *   a thread with no window, document or localStorage. Its reach into the page is an inventory
 *   ({@link EXPECTED_REACH}) read off the bundle's own module graph, so a Svelte rune store or a
 *   page pipeline module joining the service's graph fails this file by name.
 *
 * The same stand-in plugin as the worker's links the fixtures (`workerStandIns({ entries })`).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

import { build, type Plugin } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { workerStandIns } from '../../../workerStandIns.js';
import type { PersisterRunReport } from './fixtures/persisterInWorker.fixture';
import type { WorkerRunReport } from './fixtures/mlsServiceInWorker.fixture';

/**
 * The page modules the service's graph may reach: ONE, and it is not a store. `tabLeader.ts` is the
 * election's reader (`getTabLeadership`, `leaderLockReleasedForUnload`): plain TypeScript that
 * loads in a worker scope and answers `undecided` there (the worker's own locks are the election,
 * `MlsHostCore`). Every Svelte rune store (`*.svelte.ts`) and the page's pipeline (`setupMessageHandler`,
 * `initializeConnection`) is OUT since pull request 4a: the toast, the reachability and the group
 * label are asked of the service environment (`mlsServiceEnvironment.ts`), the barrel is not
 * imported, the seen-ciphertext ledger and the no-holder parsers are modules of their own.
 */
const EXPECTED_REACH: string[] = ['mls-client/tabLeader.ts'];

const FRONTEND = resolvePath(import.meta.dirname, '../../..');
const SERVICE_FIXTURE = 'src/lib/workers/fixtures/mlsServiceInWorker.fixture.ts';
const PERSISTER_FIXTURE = 'src/lib/workers/fixtures/persisterInWorker.fixture.ts';

/** The page runtime (SvelteKit's virtual modules) must never reach a worker: named, with its importer. */
function noPageRuntime(): Plugin {
  return {
    name: 'no-page-runtime-in-a-worker',
    enforce: 'pre',
    resolveId(source, importer) {
      if (/^(\$app\/|\$env\/|__sveltekit\/)/.test(source)) {
        throw new Error(
          `the MLS service reached the SvelteKit page runtime: ${importer ?? '?'} imports ${source}`
        );
      }
      return null;
    },
  };
}

/**
 * The page modules the service's graph reaches: every Svelte rune module (`*.svelte.ts`, which a
 * worker pass does not compile) and the three page-orchestration modules the `$lib/mls-client` barrel
 * drags in. Read off the bundle's own module graph from the service fixture, so it is what the
 * worker's service chunk would evaluate, never a list kept by hand.
 */
let serviceReach: string[] = [];
function reachOfService(): Plugin {
  return {
    name: 'reach-of-the-service',
    generateBundle() {
      const entry = [...this.getModuleIds()].find((id) =>
        id.endsWith('mlsServiceInWorker.fixture.ts')
      );
      const seen = new Set<string>(entry ? [entry] : []);
      const queue = entry ? [entry] : [];
      while (queue.length > 0) {
        const info = this.getModuleInfo(queue.shift() as string);
        for (const next of [
          ...(info?.importedIds ?? []),
          ...(info?.dynamicallyImportedIds ?? []),
        ]) {
          if (!seen.has(next)) {
            seen.add(next);
            queue.push(next);
          }
        }
      }
      const lib = `${FRONTEND.replaceAll('\\', '/')}/src/lib/`;
      serviceReach = [...seen]
        .map((id) => id.replaceAll('\\', '/'))
        .filter(
          (id) =>
            id.endsWith('.svelte.ts') ||
            /mls-client\/(messagePipeline\/setupMessageHandler|initializeConnection|tabLeader)\.ts$/.test(
              id
            )
        )
        .map((id) => id.replace(lib, ''))
        .sort();
    },
  };
}

type Verdict<T> = { ok: true; report: T } | { ok: false; error: string };

/** Runs `run()` of a bundled fixture in a thread with `self`, a counting `WebSocket` and nothing a page adds. */
function runInWorkerThread<T>(url: string): Promise<Verdict<T>> {
  const bootstrap = `
    const { parentPort, workerData } = require('node:worker_threads');
    globalThis.self = globalThis;
    // A worker scope has a WorkerLocation (self.location); a node thread has none. A URL has the same members the service reads.
    globalThis.location = new URL('https://canari.test/_app/immutable/workers/mls.js');
    globalThis.__socketsOpened = 0;
    globalThis.WebSocket = class {
      static OPEN = 1;
      readyState = 1;
      constructor() {
        globalThis.__socketsOpened++;
        queueMicrotask(() => this.onopen && this.onopen());
      }
      send() {}
      close() { this.readyState = 3; }
    };
    import(workerData.url)
      .then((mod) => mod.run())
      .then(
        (report) => parentPort.postMessage({ ok: true, report }),
        (error) => parentPort.postMessage({ ok: false, error: String(error && error.stack || error) })
      );
  `;
  return new Promise((settle) => {
    const thread = new Worker(bootstrap, { eval: true, workerData: { url } });
    thread.once('message', (verdict: Verdict<T>) => {
      void thread.terminate();
      settle(verdict);
    });
    thread.once('error', (error: Error) =>
      settle({ ok: false, error: String(error.stack ?? error) })
    );
    thread.once('exit', (code) =>
      settle({ ok: false, error: `the thread exited (${code}) before reporting` })
    );
  });
}

let outDir = '';
let bundleError: string | null = null;
const urlOf = (name: string) => pathToFileURL(join(outDir, `${name}.mjs`)).href;

beforeAll(async () => {
  outDir = mkdtempSync(join(tmpdir(), 'canari-worker-mls-service-'));
  try {
    await build({
      configFile: false,
      root: FRONTEND,
      logLevel: 'silent',
      plugins: [
        workerStandIns({ entries: [SERVICE_FIXTURE, PERSISTER_FIXTURE] }),
        noPageRuntime(),
        reachOfService(),
      ],
      resolve: { alias: { $lib: join(FRONTEND, 'src/lib') } },
      build: {
        outDir,
        emptyOutDir: true,
        minify: false,
        target: 'esnext',
        modulePreload: false,
        copyPublicDir: false,
        rollupOptions: {
          input: {
            service: join(FRONTEND, SERVICE_FIXTURE),
            persister: join(FRONTEND, PERSISTER_FIXTURE),
          },
          preserveEntrySignatures: 'strict',
          output: {
            format: 'es',
            entryFileNames: '[name].mjs',
            chunkFileNames: '[name]-[hash].mjs',
          },
        },
      },
    });
  } catch (error) {
    bundleError = String(error);
    console.warn('[workerMlsService] the fixtures did not bundle', error);
  }
}, 240_000);

afterAll(() => {
  if (outDir) rmSync(outDir, { recursive: true, force: true });
});

describe('the checkpoint persister in a real worker scope', () => {
  it('writes one checkpoint for dirty state and none for clean, with no document and a lifecycle installer that installs nothing', async () => {
    expect(bundleError).toBeNull();
    const verdict = await runInWorkerThread<PersisterRunReport>(urlOf('persister'));
    expect(verdict.ok ? null : verdict.error).toBeNull();
    expect((verdict as { report: PersisterRunReport }).report).toEqual({
      noDocument: true,
      checkpointsWhenClean: 0,
      checkpointsWhenDirty: 1,
    });
  }, 60_000);
});

describe('WebMlsService in a real worker scope (gate 7)', () => {
  it('reaches no rune store and none of the page pipeline; a page module joining its graph fails here', () => {
    expect(bundleError).toBeNull();
    expect(serviceReach).toEqual(EXPECTED_REACH);
  });

  it('loads, opens and pauses a socket, and is destroyed, with no window, document or localStorage', async () => {
    const verdict = await runInWorkerThread<WorkerRunReport>(urlOf('service'));
    expect(verdict.ok ? null : verdict.error).toBeNull();
    expect((verdict as { report: WorkerRunReport }).report).toEqual({
      noDocument: true,
      noLocalStorage: true,
      noWindowBeforeAlias: true,
      wsOpenedAfterConnect: true,
      wsClosedAfterPause: true,
      socketsOpened: 1,
      // The service's notice reached the worker's environment as a KEY and a typed action id: the
      // worker has no locale, so nothing it reports is a rendered sentence.
      effects: [
        {
          kind: 'toast',
          key: 'mls_page_ended_other_tab_writing',
          type: 'error',
          pinned: true,
          actionId: 'reload',
        },
      ],
    });
  }, 60_000);
});
