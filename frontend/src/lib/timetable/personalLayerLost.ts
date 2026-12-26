import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { guardedStorageRead } from '$lib/utils/browserStorage';

/**
 * A durable, content-free mark that this device DROPPED a personal-layer snapshot it was sent (no device
 * key in hand, the self row not yet typed, a copy it could not read). A frame is consumed once, so
 * without the mark nobody would ever ask again; with it, the device announces its own layer at its next
 * flush and the devices holding more answer. A plain `localStorage` flag on purpose: it must be
 * writable exactly when the sealed copy is not. It carries nothing.
 */
export function markPersonalLayerLost(userId: string): void {
  try {
    // Every mark is a NEW value (a counter, no clock), so a clear can name the mark it saw.
    const n = Number(localStorage.getItem(ACCOUNT_KEY.timetablePersonalLost(userId))) || 0;
    localStorage.setItem(ACCOUNT_KEY.timetablePersonalLost(userId), String(n + 1));
  } catch (e) {
    console.error(`[CAL-PERSONAL] the dropped-snapshot mark could not be kept: ${String(e)}`);
  }
}

/** Whether a snapshot was dropped here and not yet made up for. */
export function personalLayerWasLost(userId: string): boolean {
  return guardedStorageRead(
    'CAL-PERSONAL',
    'reading the dropped-snapshot mark',
    'taken as not lost; the device does not announce its layer',
    () => localStorage.getItem(ACCOUNT_KEY.timetablePersonalLost(userId)) !== null,
    false
  );
}

/** The value of the current mark (changes with every mark), or `null` when there is none. */
export function personalLayerLostToken(userId: string): string | null {
  return guardedStorageRead<string | null>(
    'CAL-PERSONAL',
    'reading the dropped-snapshot token',
    'taken as no mark',
    () => localStorage.getItem(ACCOUNT_KEY.timetablePersonalLost(userId)),
    null
  );
}

/**
 * Ends the mark once this device's snapshot is on the self thread. With `seen` (the token read when the
 * snapshot was planned) it ends only THAT mark: one set after the snapshot was encoded stays owed.
 */
export function clearPersonalLayerLost(userId: string, seen?: string | null): void {
  try {
    if (seen !== undefined && personalLayerLostToken(userId) !== seen) return;
    localStorage.removeItem(ACCOUNT_KEY.timetablePersonalLost(userId));
  } catch (e) {
    console.error(`[CAL-PERSONAL] the dropped-snapshot mark could not be cleared: ${String(e)}`);
  }
}
