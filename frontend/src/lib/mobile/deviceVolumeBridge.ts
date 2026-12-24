import { Log } from '$lib/utils/Log';
import { isAndroidTauriRuntime, isIosTauriRuntime } from '$lib/utils/appVersion';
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

/** `window.canariAudio.mediaVolume()`, registered by `MainActivity` (a fraction, or -1 unreadable). */
interface MediaVolumeBridge {
  mediaVolume?(): number;
}

/** The iOS shell's `WKScriptMessageHandler` name; posting to it makes the shell push one event. */
const IOS_PULL_HANDLER = 'canariDeviceVolume';

/**
 * iOS has no synchronous bridge, so the pull is a message: the shell answers by dispatching one
 * `canari-device-volume` event with the current `AVAudioSession.outputVolume`, which the listener
 * (attached BEFORE the post) takes. Returns whether the message was posted, not whether a value
 * came back (that arrives as an event).
 */
function requestIosDeviceVolume(): boolean {
  const handler = (
    window as Window & {
      webkit?: { messageHandlers?: Record<string, { postMessage?(body: unknown): void }> };
    }
  ).webkit?.messageHandlers?.[IOS_PULL_HANDLER];
  if (typeof handler?.postMessage !== 'function') {
    console.warn(
      `[VIDEO] webkit.messageHandlers.${IOS_PULL_HANDLER} is absent - the device volume is not read`
    );
    return false;
  }
  try {
    handler.postMessage('pull');
    return true;
  } catch (err) {
    console.warn('[VIDEO] asking the iOS shell for the media volume failed', err);
    return false;
  }
}

/**
 * THE PULL: asks the shell for the current volume. Order never matters - a page that attaches after
 * the shell's first push (a cold start, a reload) still learns the value, and the shell's events
 * only carry changes. On Android the answer is synchronous; on iOS it is posted and comes back as an
 * event. Elsewhere there is nothing to ask. Returns whether a value was taken (Android) or the
 * request was posted (iOS).
 */
export function pullDeviceVolume(): boolean {
  if (isIosTauriRuntime()) return requestIosDeviceVolume();
  if (!isAndroidTauriRuntime()) return false;
  const bridge = (window as Window & { canariAudio?: MediaVolumeBridge }).canariAudio;
  if (typeof bridge?.mediaVolume !== 'function') {
    console.warn(
      '[VIDEO] window.canariAudio.mediaVolume is absent - the device volume is not read'
    );
    return false;
  }
  try {
    const volume = bridge.mediaVolume();
    if (typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0 || volume > 1) {
      console.warn(
        `[VIDEO] the shell could not read the media volume (answered ${String(volume)})`
      );
      return false;
    }
    videoSound.setDeviceVolume(volume);
    return true;
  } catch (err) {
    console.warn('[VIDEO] reading the media volume failed', err);
    return false;
  }
}

/**
 * Pulls the current phone media volume, then listens for its changes, and hands it to `videoSound`, which shows a
 * device at volume 0 as a muted speaker WITHOUT touching the reader's stored choice. The native
 * producers are Android's `DeviceVolumeBridge` (volume-changed broadcast) and iOS's
 * `AVAudioSession.outputVolume` KVO (`canari_ios.mm`). Where none exists nothing ever arrives and the store keeps `null`.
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
  pullDeviceVolume();
  return () => {
    window.removeEventListener(DEVICE_VOLUME_EVENT, listener);
    Log.d('VIDEO', 'device volume bridge detached');
  };
}
