/**
 * WHAT THE COMPOSER SHOWS WHILE THE NATIVE PICKER'S FILES ARE MADE READY (iOS).
 *
 * Between the moment the member taps "Photos et videos" and the moment the composer holds the file,
 * the system picker copies the original (2m16s for a 3:36 4K60 video, with no Canari UI at all) and
 * Canari then reads it by ranges and, over the upload ceiling, encodes it. A screen that shows
 * nothing for minutes is a frozen app to the member, so this is ONE state, drawn by
 * `NativePickProgress.svelte` wherever a picker can be opened:
 *
 * - `waiting` - the picker is open or handing its copy over; nothing to measure, nothing to cancel.
 * - `preparing` - a video is being encoded from its copy: a fraction, and a cancel.
 */
export type NativePickPhase = 'idle' | 'waiting' | 'preparing';

class NativePickState {
  phase = $state<NativePickPhase>('idle');
  /** Share encoded, 0 to 1, while `preparing`. */
  fraction = $state(0);
  #abort: AbortController | null = null;

  /** A pick starts: the picker is open. */
  begin(): void {
    this.phase = 'waiting';
    this.fraction = 0;
    this.#abort = null;
  }

  /** A video starts being encoded; returns the signal that {@link cancel} aborts and the progress sink. */
  startPreparing(): { signal: AbortSignal; onProgress: (fraction: number) => void } {
    const abort = new AbortController();
    this.#abort = abort;
    this.phase = 'preparing';
    this.fraction = 0;
    return {
      signal: abort.signal,
      onProgress: (fraction) => {
        // A late frame of a cancelled run must not redraw the line after it was taken down.
        if (!abort.signal.aborted) this.fraction = fraction;
      },
    };
  }

  /** The pick is over (done, failed, or cancelled): the line comes down. */
  end(): void {
    this.phase = 'idle';
    this.fraction = 0;
    this.#abort = null;
  }

  /** The member stopped the encoding. */
  cancel(): void {
    console.info('[NativePickState] the member cancelled the preparation');
    this.#abort?.abort();
  }
}

export const nativePick = new NativePickState();
