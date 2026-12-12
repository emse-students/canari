import { resolveMlsPublicUrls } from '$lib/mls-client/mlsDeliveryHttp';
import { apiFetch } from '$lib/utils/apiFetch';
import { showToast } from '$lib/stores/toast.svelte';
import { m } from '$lib/paraglide/messages';
import { Log } from '$lib/utils/Log';

/** Whether another device of the same user is currently in a call. */
export interface SiblingCallStatus {
  active: boolean;
  deviceId?: string;
  callId?: string;
  groupId?: string;
}

let lastWarnedSiblingDevice: string | null = null;

/**
 * Fetches whether a sibling device of the same account is in an active call.
 */
export async function fetchSiblingCallStatus(deviceId: string): Promise<SiblingCallStatus> {
  const { historyUrl } = resolveMlsPublicUrls();
  const url = new URL('/api/calls/sibling-status', historyUrl);
  url.searchParams.set('deviceId', deviceId);

  const res = await apiFetch(url.toString(), { method: 'GET', credentials: 'include' });
  if (!res.ok) {
    Log.w('callPresence', `sibling-status answered ${res.status} - read as no sibling in a call`);
    return { active: false };
  }
  return (await res.json()) as SiblingCallStatus;
}

/**
 * How often the device in a call re-sends its presence. The server believes one write for
 * `USER_CALL_PRESENCE_LEASE_SEC` (90 s), so three beats fit in a lease: a device that dies stops
 * beating and its claim lapses on its own. The heartbeat is the proof of life, written by the
 * device it measures.
 */
export const CALL_PRESENCE_HEARTBEAT_MS = 30_000;

type PresenceParams = { deviceId: string; active: boolean; callId?: string; groupId?: string };

let heartbeat: ReturnType<typeof setInterval> | null = null;

function stopPresenceHeartbeat(): void {
  if (heartbeat === null) return;
  clearInterval(heartbeat);
  heartbeat = null;
  Log.d('callPresence', 'presence heartbeat stopped');
}

async function postPresence(params: PresenceParams): Promise<void> {
  Log.d('callPresence', `presence write active=${params.active} call=${params.callId ?? '?'}`);
  const { historyUrl } = resolveMlsPublicUrls();
  const url = new URL('/api/calls/presence', historyUrl);
  const res = await apiFetch(url.toString(), {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  // A refused presence write is the origin of a STALE "another device is in a call" notice: the
  // server keeps the last presence until its lease ends, so a clear that never landed is accused here.
  if (!res.ok) {
    console.warn(`[callPresence] presence (active=${params.active}) refused: HTTP ${res.status}`);
  }
}

/**
 * Updates Redis-backed call presence for this device (best-effort). An active write also starts a
 * heartbeat re-sending it every `CALL_PRESENCE_HEARTBEAT_MS` until the clear (or a newer claim
 * replaces it): the server's lease is short, so only a live device keeps it.
 */
export async function publishCallPresence(params: PresenceParams): Promise<void> {
  stopPresenceHeartbeat();
  if (params.active) {
    heartbeat = setInterval(() => {
      postPresence(params).catch((e: unknown) => {
        console.warn('[callPresence] presence heartbeat failed - the next beat retries', e);
      });
    }, CALL_PRESENCE_HEARTBEAT_MS);
    Log.d('callPresence', 'presence heartbeat started');
  }
  await postPresence(params);
}

/**
 * Shows a toast when another device is already in a call.
 * Dedupes by sibling device id until the remote call ends.
 */
export async function warnIfSiblingDeviceInCall(deviceId: string): Promise<boolean> {
  Log.d('callPresence', 'checking whether a sibling device is in a call');
  if (!deviceId?.trim()) return false;

  try {
    const status = await fetchSiblingCallStatus(deviceId);
    if (!status.active) {
      lastWarnedSiblingDevice = null;
      return false;
    }

    const siblingKey = status.deviceId ?? 'unknown';
    if (lastWarnedSiblingDevice === siblingKey) return true;

    lastWarnedSiblingDevice = siblingKey;
    showToast(m.call_sibling_device_busy(), 'info');
    return true;
  } catch (e) {
    console.warn('[callPresence] the sibling-device check failed - no notice shown', e);
    return false;
  }
}

/** Clears the dedupe guard (e.g. on logout). */
export function resetSiblingCallWarning(): void {
  lastWarnedSiblingDevice = null;
}
