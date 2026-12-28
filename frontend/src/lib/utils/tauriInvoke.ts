import { Log } from '$lib/utils/Log';

/**
 * The Tauri `invoke`, WITHOUT importing `@tauri-apps/api`: it is exactly what that package's
 * `invoke` does (`window.__TAURI_INTERNALS__.invoke(cmd, args)`).
 *
 * WHY: modules that the SERVER bundle reaches (`hooks.server.ts` -> `wasmPreload` -> `wasmPrefetch`
 * -> `browserStorage` -> `outboxBlob` -> `hex`) land in shared chunks, and a static
 * `@tauri-apps/api` import in one of them makes the SSR image (no node_modules) unable to start
 * (main CI, 2026-12-27). A dynamic import is not the answer here: `dynamicImportsSplit.test.ts`
 * pins `@tauri-apps/api/core` static because 60-odd modules import it, and the build would warn.
 * `ssrNoTauriImport.test.ts` holds the static graph of the server entry free of Tauri imports.
 * Callers have already checked `isTauriRuntime()`.
 */
export async function invokeNative<T = unknown>(
  command: string,
  args?: Record<string, unknown>
): Promise<T> {
  Log.d('tauriInvoke', `invoke ${command}`);
  const internals = typeof window === 'undefined' ? undefined : window.__TAURI_INTERNALS__;
  if (!internals?.invoke) {
    Log.w('tauriInvoke', `invoke ${command} outside a Tauri runtime`);
    throw new Error(`Tauri runtime is not available for ${command}`);
  }
  return internals.invoke(command, args ?? {}) as Promise<T>;
}
