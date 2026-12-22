/**
 * Whether an image URL DECODES, asked once per URL by a component (a URL existing is not an image
 * existing). The probe owns its own element, so its answer can only be about the URL it was asked,
 * and a card that reads one picture in several roles (the Open Graph image, the wide hero cover)
 * shares ONE probe instead of fetching it again per role.
 */
import { Log } from '$lib/utils/Log';

/** `pending` until the answer lands (and while there is no URL to ask about). */
export type ImageProbeState = 'pending' | 'ok' | 'broken';

/** Resolves once we know whether `src` decodes as an image. Never rejects. */
export function loadsAsImage(src: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = new Image();
    probe.onload = () => resolve(probe.naturalWidth > 0);
    probe.onerror = () => resolve(false);
    probe.src = src;
  });
}

/**
 * A reactive probe of `src()`. Call it during component initialisation: it registers the effect.
 * A new URL resets the state to `pending`; an answer for a URL that was replaced is dropped.
 */
export function createImageProbe(
  src: () => string,
  tag: string
): { readonly state: ImageProbeState } {
  let state = $state<ImageProbeState>('pending');
  $effect(() => {
    const url = src();
    state = 'pending';
    if (!url) return;
    let cancelled = false;
    void loadsAsImage(url).then((ok) => {
      if (cancelled) return;
      state = ok ? 'ok' : 'broken';
      if (!ok) Log.d(tag, 'image did not decode');
    });
    return () => {
      cancelled = true;
    };
  });
  return {
    get state() {
      return state;
    },
  };
}
