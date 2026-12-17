/**
 * GATE 7 OF THE BROWSER-WIDE MLS WORKER (docs/wiki/frontend/mls-shared-worker.md): the real
 * `WebMlsService` and the checkpoint persister must RUN in a worker scope - no `window`, no `document`,
 * no `localStorage`. Proven by bundling fixtures that build them and running those in a
 * `node:worker_threads` thread, as `workerScope.test.ts` does for the bare load.
 *
 * WHAT IS PROVEN, AND WHAT IS A KNOWN GAP (pull request 3 found it, 2026-12-17):
 * - the PERSISTER runs: dirty state is written by one flush, a clean flush writes nothing, and the
 *   page's lifecycle installer (which needs a `document`) installs nothing and throws nothing;
 * - the SERVICE does NOT run yet. `workerScope.test.ts` loaded the worker entry, whose service chunk is
 *   imported lazily, so the service's module graph was never evaluated there. Evaluated here, it dies
 *   at load with `rune_outside_svelte`: the service reaches Svelte rune stores (`*.svelte.ts`) that the
 *   worker pass does not compile, and, through the `$lib/mls-client` barrel, the page's own
 *   pipeline. The reach is pinned below as an inventory, so a new page store joining the service's
 *   graph fails this file, and the failure is pinned BY ITS REASON (`rune_outside_svelte`): the day pull
 *   request 4a cleans the graph that test fails and the skipped gate-7 run takes its place.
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
 * The page modules the service's graph reaches today: pull request 4's work list. Through the
 * `$lib/mls-client` barrel (the pipeline, the connection and the tab leader) and straight from
 * `BaseMlsService` (toast, connectivity, the display-name and pin stores, the token identity).
 */
const EXPECTED_REACH: string[] = [
  'admin/adminQueueCounts.svelte.ts',
  'localCopies/localCopyStore.svelte.ts',
  'mls-client/initializeConnection.ts',
  'mls-client/messagePipeline/setupMessageHandler.ts',
  'mls-client/tabLeader.ts',
  'stores/appVersionCheck.svelte.ts',
  'stores/connectivity.svelte.ts',
  'stores/notificationPreferences.svelte.ts',
  'stores/pinStore.svelte.ts',
  'stores/pollStore.svelte.ts',
  'stores/reactionStore.svelte.ts',
  'stores/settingsStore.svelte.ts',
  'stores/toast.svelte.ts',
  'stores/tokenIdentity.svelte.ts',
  'stores/typingStore.svelte.ts',
  'stores/userState.svelte.ts',
  'utils/chat/controlRefusals.svelte.ts',
  'utils/chat/newPersonAsk.svelte.ts',
  'utils/chat/noHolder.svelte.ts',
  'utils/chat/outboxActivity.svelte.ts',
  'utils/chat/salonTailLedger.svelte.ts',
  'utils/chat/uploadProgress.svelte.ts',
  'utils/users/conversationNicknames.svelte.ts',
];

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

describe('WebMlsService in a real worker scope (gate 7: a KNOWN GAP, pinned)', () => {
  it('reaches exactly these page modules (the work list of pull request 4); a new one fails here', () => {
    expect(bundleError).toBeNull();
    expect(serviceReach).toEqual(EXPECTED_REACH);
  });

  // THE GAP, PINNED BY ITS REASON: the service dies at load because a rune store is evaluated in a
  // pass that does not compile runes. A failure for ANY OTHER reason (a missing global, a new page
  // module) is not this gap and fails here. The day pull request 4a cleans the graph this test FAILS
  // (the run succeeds): flip it to the gate-7 run - the report below is what it must then say.
  it('dies at load with rune_outside_svelte today, and for no other reason', async () => {
    const verdict = await runInWorkerThread<WorkerRunReport>(urlOf('service'));
    expect(verdict.ok).toBe(false);
    expect((verdict as { error: string }).error).toContain('rune_outside_svelte');
  }, 60_000);

  /** What the gate-7 run must report once the graph is clean (pull request 4a): kept so the flip is a rename. */
  it.skip('loads, opens and pauses a socket, and is destroyed, with no window, document or localStorage', async () => {
    const verdict = await runInWorkerThread<WorkerRunReport>(urlOf('service'));
    expect(verdict.ok ? null : verdict.error).toBeNull();
    expect((verdict as { report: WorkerRunReport }).report).toEqual({
      noDocument: true,
      noLocalStorage: true,
      noWindowBeforeAlias: true,
      wsOpenedAfterConnect: true,
      wsClosedAfterPause: true,
      socketsOpened: 1,
    });
  }, 60_000);
});
