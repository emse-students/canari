import { Log } from '$lib/utils/Log';
import { videoSound } from '$lib/stores/videoSound.svelte';

/** The `CustomEvent` a phone shell dispatches on `window`; its `detail` is `{ volume }`, a fraction. */
export const DEVICE_VOLUME_EVENT = 'canari-device-volume';

/**
 * The fraction a shell's event carries, or null for anything else. The detail is untrusted input
 * from a native layer, so only a finite number in [0, 1] is taken (never a string, never a guess).
 */
export function parseDeviceVolume(detail: unknown): number | null {
  if (typeof detail !== 'object' || detail === null) return null;
  const volume = (detail as { volume?: unknown }).volume;
  if (typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0 || volume > 1) {
    return null;
  }
  return volume;
}

/**
 * Listens (once per call) for the phone's media volume and hands it to `videoSound`, which shows a
 * device at volume 0 as a muted speaker WITHOUT touching the reader's stored choice. The native
 * producers are Android's `DeviceVolumeBridge` (volume-changed broadcast) and, owed, iOS's
 * `AVAudioSession.outputVolume`. Where none exists nothing ever arrives and the store keeps `null`.
 * Returns the detach function.
 */
export function attachDeviceVolumeBridge(): () => void {
  if (typeof window === 'undefined') return () => {};
  Log.d('VIDEO', 'device volume bridge attached');
  const listener = (event: Event) => {
    const volume = parseDeviceVolume((event as CustomEvent).detail);
    if (volume === null) {
      console.warn('[VIDEO] a device volume event carried no usable volume - ignored');
      return;
    }
    videoSound.setDeviceVolume(volume);
  };
  window.addEventListener(DEVICE_VOLUME_EVENT, listener);
  return () => {
    window.removeEventListener(DEVICE_VOLUME_EVENT, listener);
    Log.d('VIDEO', 'device volume bridge detached');
  };
}
