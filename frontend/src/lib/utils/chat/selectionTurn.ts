/**
 * A SELECTION THAT ENDS A FLOW NEVER OVERRIDES A NEWER GESTURE OF THE READER, OR A NEWER LANDING.
 *
 * Some selections end a flow that awaits first: a group or a DM created (through the leader when
 * this tab follows, which can wait out a whole leader reload), "Mes notes", a community created and
 * its first salon opened, a salon created. The reader may pick another conversation, or tap a
 * notification, while it runs; the flow's selection then replaced the newer pick - the same defect
 * as the selection carried across a reload (`selectionAcrossReload.ts`, 1.8.3 web log of
 * 2026-11-28).
 *
 * THE FACT IS A COUNTER OF THE READER'S GESTURES, NEVER A CLOCK. It advances on a gesture only -
 * a tap, a press that starts a flow (`readerGesture.ts`), a published landing (`notifNav`) - and
 * NEVER on a selection that merely completes something: a flow's own closing selection, a landing
 * reaching its row, a restore after a reload. A restore is not a pick, so it can never make a flow
 * the reader started give up. A flow captures a {@link SelectionTurn} at its gesture and selects
 * through it; if a newer gesture advanced the counter, its selection is skipped (logged at debug,
 * naming its cause).
 */
import { Log } from '$lib/utils/Log';
import type { SelectionCause } from './selectionCause';

let gestures = 0;

/**
 * What advanced the turn: the reader's own press (`gesture`), or a landing another surface
 * published (`landing`: a notification, an OS link, a share). Both end a flow's pending selection,
 * but they are different facts, so the skipped selection's line names which one it met.
 */
export type TurnCause = 'gesture' | 'landing';

let lastCause: TurnCause = 'gesture';

/**
 * Says the turn moved on. Called by `noteReaderGesture` (`gesture`) and `notifNav.navigate`
 * (`landing`) - never by a selection that completes an earlier one.
 */
export function advanceSelectionTurn(cause: TurnCause): void {
  gestures += 1;
  lastCause = cause;
}

/** A flow's right to select, captured at its gesture. */
export interface SelectionTurn {
  /**
   * Runs `select` unless the reader made a newer gesture since the capture. Returns whether it ran.
   */
  select(key: string, from: SelectionCause, select: () => void): boolean;
}

/** Captures the current turn. A gesture captures it through `noteReaderGesture`, at the press. */
export function captureSelectionTurn(): SelectionTurn {
  const seen = gestures;
  return {
    select(key, from, select) {
      if (gestures !== seen) {
        Log.d(
          'SELECT',
          `${key.slice(0, 8)}... not selected (from=${from}) - a newer ${lastCause} came while the flow ran`
        );
        return false;
      }
      select();
      return true;
    },
  };
}
