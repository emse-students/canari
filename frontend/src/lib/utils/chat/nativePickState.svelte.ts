/**
 * WHAT THE COMPOSER SHOWS WHILE THE NATIVE PICKER'S FILES ARE MADE READY (iOS).
 *
 * Between the moment the member taps "Photos et videos" and the moment the composer holds the file,
 * the system picker copies the original (2m16s for a 3:36 4K60 video, with no Canari UI at all) and
 * Canari then reads it by ranges and, over the upload ceiling, encodes it. A screen that shows
 * nothing for minutes is a frozen app to the member, so this is ONE line, drawn by
 * `NativePickProgress.svelte` wherever a picker can be opened:
 *
 * - `waiting` - the picker is open or handing its copy over; nothing to measure, nothing to cancel.
 * - `preparing` - a video is being encoded from its copy: a fraction, and a cancel.
 *
 * The picker and the share drain can be alive at once (a share lands while a member picks), so each
 * pick owns a {@link NativePickFlow} and the line shows the most recent live one: no flow ends,
 * resets or cancels another's.
 */
export type NativePickPhase = 'idle' | 'waiting' | 'preparing';

/** ONE pick's own state: its caller drives it and ends it. */
export class NativePickFlow {
  phase = $state<NativePickPhase>('waiting');
  /** Share encoded, 0 to 1, while `preparing`. */
  fraction = $state(0);
  #abort: AbortController | null = null;
  readonly #onEnd: (flow: NativePickFlow) => void;

  constructor(onEnd: (flow: NativePickFlow) => void) {
    this.#onEnd = onEnd;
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

  /** The pick is over (done, failed, or cancelled): this flow leaves the line. Idempotent. */
  end(): void {
    this.phase = 'idle';
    this.fraction = 0;
    this.#abort = null;
    this.#onEnd(this);
  }

  /** The member stopped the encoding of THIS flow. */
  cancel(): void {
    console.info('[NativePickState] the member cancelled the preparation');
    this.#abort?.abort();
  }
}

class NativePickState {
  #flows = $state.raw<NativePickFlow[]>([]);

  /** The flow the line draws: the most recent one still alive. */
  get #shown(): NativePickFlow | undefined {
    return this.#flows[this.#flows.length - 1];
  }

  get phase(): NativePickPhase {
    return this.#shown?.phase ?? 'idle';
  }

  get fraction(): number {
    return this.#shown?.fraction ?? 0;
  }

  /** A pick starts: the picker is open. Returns the flow its caller drives and ends. */
  begin(): NativePickFlow {
    const flow = new NativePickFlow((ended) => {
      this.#flows = this.#flows.filter((f) => f !== ended);
    });
    this.#flows = [...this.#flows, flow];
    return flow;
  }

  /** The member's cancel button: stops the flow the line is showing. */
  cancel(): void {
    this.#shown?.cancel();
  }
}

export const nativePick = new NativePickState();
