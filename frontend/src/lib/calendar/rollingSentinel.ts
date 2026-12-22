import { Log } from '$lib/utils/Log';

/**
 * WATCHES THE FOOT OF A ROLLING LIST and calls `onNear` when it comes within 400px of the screen -
 * early enough that the next chunk is usually there before the reader gets to the end.
 *
 * Returns the disconnect. THE CALLER RE-ARMS IT after every step (an effect reading
 * `rolling.loadingMore`), because an `IntersectionObserver` reports transitions and appending a
 * chunk below a sentinel that never left the screen is not one: see `CalendarScheduleList`.
 * Shared by the association's schedule list and the phone agenda, which wrote it twice.
 */
export function observeRollingSentinel(el: Element, onNear: () => void): () => void {
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        Log.d('calendar.rolling: the foot is near, asking for the next chunk');
        onNear();
      }
    },
    { rootMargin: '400px' }
  );
  observer.observe(el);
  return () => observer.disconnect();
}
