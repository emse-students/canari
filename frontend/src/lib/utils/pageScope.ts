/**
 * Whether this code runs in a PAGE: a scope with a `window` AND a `document`.
 *
 * WHY NOT `typeof window`: the browser-wide MLS worker aliases `window` to its own global so the
 * generated WASM glue works (`mls-client/workerWindowAlias.ts`), so in that scope `typeof window`
 * says "page" while there is no document, no `pagehide`, no `sessionStorage` and no `location.reload`.
 * Every detector of a branch that only makes sense in a document asks here instead
 * (docs/wiki/frontend/mls-shared-worker.md, gate 1). A worker scope never has a `document`, and the
 * alias never invents one.
 */
export function inPageDocument(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}
