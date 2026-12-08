import { resolveUpdateTarget } from '$lib/utils/appVersion';
import { openExternal } from '$lib/utils/openExternal';

/**
 * Opens the resolved update target (Play Store or matching APK on Android, App Store on
 * iOS, release page on desktop Tauri), or reloads the web app so the browser fetches the
 * deployed bundle.
 *
 * Its OWN module, on purpose: `openExternal` reaches `appVersionCheck.svelte` (through
 * `checkLinkSafety` -> `apiFetch` -> `auth`), which hydrates from the cache AT IMPORT and reads
 * `appVersion.ts`'s mode lists. Keeping this edge out of `appVersion.ts` keeps that file's static
 * closure free of the store (`appVersion.importClosure.test.ts`), with no dynamic import to
 * warn about at build.
 */
export async function openLatestAppUpdate(serverVersion: string | null): Promise<void> {
  console.debug(`[VERSION] opening the update target for server version ${serverVersion}`);
  const target = await resolveUpdateTarget(serverVersion);
  if (target.kind === 'reload') {
    window.location.reload();
    return;
  }
  await openExternal(target.url);
}
