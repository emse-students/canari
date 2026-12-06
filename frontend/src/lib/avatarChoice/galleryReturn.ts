import { Log } from '$lib/utils/Log';

/**
 * RUNS `onReturn` ONCE, THE NEXT TIME THE MEMBER COMES BACK TO THIS PAGE (owner, 2026-12-06): after
 * "Choisir sur MiGallery" the picker opens in another tab, window or the system browser, and what
 * the member did there is learned when they return - an EVENT (the page becomes visible again, or
 * takes the focus back), never a timer. Armed by the click that opened the gallery; returns a
 * function that disarms it (a second click re-arms rather than stacking).
 */
let disarm: (() => void) | null = null;

export function watchReturnFromGallery(onReturn: () => void): () => void {
  disarm?.();
  const fire = () => {
    // `visibilitychange` fires when the page HIDES too: only the way back counts.
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    Log.d('GalleryReturn', 'the member is back from MiGallery');
    stop();
    onReturn();
  };
  const stop = () => {
    document.removeEventListener('visibilitychange', fire);
    window.removeEventListener('focus', fire);
    if (disarm === stop) disarm = null;
  };
  document.addEventListener('visibilitychange', fire);
  window.addEventListener('focus', fire);
  disarm = stop;
  return stop;
}
