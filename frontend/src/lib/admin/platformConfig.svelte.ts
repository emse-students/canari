/**
 * THE PLATFORM CONFIG, LOADED ONCE FOR THE HUB AND EVERY SECTION UNDER IT. The hub reads its one-line
 * states from it, a section seeds its form from it, and a save replaces it with what the server
 * answered - so the snapshot a later diff runs against is always the server's last word.
 */
import { apiFetch } from '$lib/utils/apiFetch';
import { coreUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';
import { isGlobalAdmin } from '$lib/stores/user';
import { refreshAppVersionCheck } from '$lib/stores/appVersionCheck.svelte';
import { PLATFORM_ERROR_CODES, readPlatformRefusal } from '$lib/admin/platformRefusal';
import type { PlatformConfig } from '$lib/admin/platformConfig';

export const platformConfigState = $state<{
  config: PlatformConfig | null;
  loading: boolean;
  failed: boolean;
  /** Bumped at each load or save: what reads the journal or the retention state asks again. */
  revision: number;
}>({ config: null, loading: false, failed: false, revision: 0 });

/** Asks the server for the config; a failure keeps what was held and is logged. */
export async function loadPlatformConfig(): Promise<void> {
  if (!isGlobalAdmin()) {
    // The page's own guard is sending this reader away: asking would only be a refused request.
    Log.d('admin.platform.loadConfig skipped: not a platform administrator');
    return;
  }
  Log.d('admin.platform.loadConfig');
  platformConfigState.loading = true;
  platformConfigState.failed = false;
  try {
    const res = await apiFetch(`${coreUrl()}/api/users/admin/platform`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    platformConfigState.config = (await res.json()) as PlatformConfig;
    platformConfigState.revision += 1;
  } catch (e) {
    Log.d('admin.platform.loadConfig failed', e);
    platformConfigState.failed = true;
  } finally {
    platformConfigState.loading = false;
  }
}

export type PlatformSaveOutcome = 'saved' | 'release_incomplete' | 'failed' | 'nothing';

/**
 * Sends the fields given and nothing else. `release_incomplete` means the PROVIDER IS SAVED and only
 * the release of withheld products behind it failed: saying "could not save" would be false, and the
 * snapshot must become what the server holds, or the next diff runs against a provider no longer there.
 */
export async function savePlatformFields(
  fields: Partial<PlatformConfig>
): Promise<PlatformSaveOutcome> {
  if (Object.keys(fields).length === 0) {
    Log.d('admin.platform.save: nothing changed');
    return 'nothing';
  }
  if (!platformConfigState.config) {
    // NOTHING WAS LOADED, SO NOTHING CAN BE DIFFED: refused rather than sent.
    Log.d('admin.platform.save refused: no config was loaded to compare against');
    return 'failed';
  }
  Log.d(`admin.platform.save fields=${Object.keys(fields)}`);
  try {
    const res = await apiFetch(`${coreUrl()}/api/users/admin/platform`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fields),
    });
    if (!res.ok) {
      const refusal = await readPlatformRefusal<PlatformConfig>(res);
      if (refusal.code === PLATFORM_ERROR_CODES.WITHHELD_RELEASE_INCOMPLETE && refusal.config) {
        Log.d('admin.platform.save: provider saved, withheld-product release incomplete');
        platformConfigState.config = refusal.config;
        platformConfigState.revision += 1;
        void refreshAppVersionCheck();
        return 'release_incomplete';
      }
      throw new Error(`HTTP ${res.status} code=${refusal.code ?? 'none'}`);
    }
    platformConfigState.config = (await res.json()) as PlatformConfig;
    platformConfigState.revision += 1;
    void refreshAppVersionCheck();
    return 'saved';
  } catch (e) {
    Log.d('admin.platform.save failed', e);
    return 'failed';
  }
}
