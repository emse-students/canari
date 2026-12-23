/**
 * THE LYDIA CREDENTIALS, AS THE PAIEMENTS SUB-HUB READS THEM (one line of state on the
 * "Identifiants" row). Loaded when the sub-hub opens; a failure keeps what was held and is logged.
 */
import { Log } from '$lib/utils/Log';
import { isGlobalAdmin } from '$lib/stores/user';
import { fetchLydiaCredentials, type LydiaCredentialsOverview } from '$lib/admin/lydiaCredentials';

export const lydiaCredentialsState = $state<{ overview: LydiaCredentialsOverview | null }>({
  overview: null,
});

/** Asks core for the overview, for the hub line only (the screen itself loads its own). */
export async function loadLydiaCredentialsState(): Promise<void> {
  if (!isGlobalAdmin()) {
    Log.d('admin.lydiaCred state load skipped: not a platform administrator');
    return;
  }
  Log.d('admin.lydiaCred state load');
  try {
    lydiaCredentialsState.overview = await fetchLydiaCredentials();
  } catch (e) {
    Log.w('admin.lydiaCred', 'the hub line could not be loaded', e);
  }
}
