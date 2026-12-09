/**
 * What the browser-wide MLS worker links in place of `$lib/utils/openExternal` (`workerStandIns.js`).
 *
 * The real module is the page's link handling, which reaches SvelteKit's navigation. The worker's
 * graph imports it for ONE name, `isTauriRuntime` (the MLS platform split, the local database, the
 * outbox), which is defined dependency-free in `tauriRuntime.ts` and re-exported by the page module.
 * It answers `false` in a worker, because a worker is never the Tauri webview (the real module reads `window`, which a worker scope lacks; the worker aliases `window` to itself, `workerWindowAlias.ts`, so the page detectors see a page - see the gates in mls-shared-worker.md).
 */
export { isTauriRuntime } from '$lib/utils/tauriRuntime';
