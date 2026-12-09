/**
 * What the browser-wide MLS worker links in place of `$lib/utils/openExternal` (`workerStandIns.js`).
 *
 * The real module is the page's link handling, which reaches SvelteKit's navigation. The worker's
 * graph imports it for ONE name, `isTauriRuntime` (the MLS platform split, the local database, the
 * outbox), which is defined dependency-free in `tauriRuntime.ts` and re-exported by the page module.
 * In a worker there is no `window`, so it answers `false`: a worker is never the Tauri webview.
 */
export { isTauriRuntime } from '$lib/utils/tauriRuntime';
