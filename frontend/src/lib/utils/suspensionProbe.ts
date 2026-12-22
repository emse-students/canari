import { apiFetch } from '$lib/utils/apiFetch';
import { coreUrl } from '$lib/utils/apiUrl';
import { AccountSuspendedError } from '$lib/stores/authErrors';

/**
 * Whether the probe already ran for the current outage: one authenticated read per outage, re-armed
 * by {@link rearmSuspensionProbe} when a gateway socket opens.
 */
let probed = false;

/** Re-arms {@link probeSuspensionOnce}: a socket opened, so the next failure is a new outage. */
export function rearmSuspensionProbe(): void {
  probed = false;
}

/**
 * A REFUSED SOCKET UPGRADE TELLS A NATIVE CLIENT NOTHING BUT "FAILED" (a bare 1006), so the chat
 * ladder would dial a suspended account's refused door until some HTTP request happened to note the
 * suspension. After a gateway failure that is neither a transport failure nor a known-offline link,
 * this makes ONE cheap authenticated read: the request seam (`suspensionRefusal.ts`) notes a
 * `403 ACCOUNT_SUSPENDED` at once, which stops the ladder (`isAccountSuspended`). One read per
 * outage, never per rung; any other outcome is logged and changes nothing.
 */
export async function probeSuspensionOnce(log: (line: string) => void): Promise<void> {
  if (probed) return;
  probed = true;
  log('[WS] gateway refused - one authenticated read to learn whether the account is suspended');
  try {
    const res = await apiFetch(`${coreUrl()}/api/users/me/profile-correction`);
    await res.body?.cancel();
  } catch (e) {
    if (e instanceof AccountSuspendedError) return; // noted by the seam: the ladder stops
    log(`[WS] suspension probe got no verdict: ${String(e)}`);
  }
}
