/**
 * Some generated WASM glue paths still reference `window` unconditionally
 * (see `frontend/src/lib/wasm/mls_wasm.js`). A worker scope has no `window`, so it is aliased to
 * `globalThis` to keep those paths functional. Shared by the three MLS page workers and by the
 * browser-wide MLS worker, which runs their handlers inline (docs/wiki/frontend/mls-shared-worker.md).
 * Idempotent: a scope that already has a `window` keeps it.
 */
export function aliasWindowToGlobal(): void {
  const scope = globalThis as unknown as { window?: unknown };
  if (typeof scope.window === 'undefined') {
    scope.window = scope;
  }
}
