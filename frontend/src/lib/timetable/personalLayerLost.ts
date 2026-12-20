import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/**
 * A durable, content-free mark that this device DROPPED a personal-layer snapshot it was sent (no device
 * key in hand, the self row not yet typed, a copy it could not read). A frame is consumed once, so
 * without the mark nobody would ever ask again; with it, the device announces its own layer at its next
 * flush and the devices holding more answer. A plain `localStorage` flag on purpose: it must be
 * writable exactly when the sealed copy is not. It carries nothing.
 */
export function markPersonalLayerLost(userId: string): void {
  try {
    localStorage.setItem(ACCOUNT_KEY.timetablePersonalLost(userId), '1');
  } catch (e) {
    console.error(`[CAL-PERSONAL] the dropped-snapshot mark could not be kept: ${String(e)}`);
  }
}

/** Whether a snapshot was dropped here and not yet made up for. */
export function personalLayerWasLost(userId: string): boolean {
  try {
    return localStorage.getItem(ACCOUNT_KEY.timetablePersonalLost(userId)) !== null;
  } catch {
    return false;
  }
}

/** Ends the mark once this device's snapshot is on the self thread. */
export function clearPersonalLayerLost(userId: string): void {
  try {
    localStorage.removeItem(ACCOUNT_KEY.timetablePersonalLost(userId));
  } catch (e) {
    console.error(`[CAL-PERSONAL] the dropped-snapshot mark could not be cleared: ${String(e)}`);
  }
}
