import { m } from '$lib/paraglide/messages';

/**
 * A long play time in words a person reads ("12 h 05", "42 min", "30 s"), through Paraglide: the stopwatch format of
 * `formatDurationMs` is for one game, this one is for the sum of many. Minutes are floored, never rounded up.
 */
export function formatPlayTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (hours > 0) {
    return m.minesweeper_duration_hm({
      hours: String(hours),
      minutes: String(minutes).padStart(2, '0'),
    });
  }
  if (minutes > 0) return m.minesweeper_duration_min({ minutes: String(minutes) });
  return m.minesweeper_duration_sec({ seconds: String(totalSeconds) });
}
