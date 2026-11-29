/**
 * A SELECTION MADE AFTER AN AWAIT NEVER OVERRIDES ONE THE READER MADE MEANWHILE.
 *
 * Some selections end a flow that awaits first: a group or a DM created (through the leader when
 * this tab follows, which can wait out a whole leader reload), a community created and its first
 * salon opened. The reader may pick another conversation, or tap a notification, while it runs;
 * the flow's selection then replaced the newer pick - the same defect as the selection carried
 * across a reload (`selectionAcrossReload.ts`, 1.8.3 web log of 2026-11-28).
 *
 * THE FACT IS A COUNTER, NEVER A CLOCK: every selection and every published landing (`notifNav`)
 * advances {@link noteSelectionTurn}. A flow captures a {@link SelectionTurn} at its gesture and
 * selects through it: if the counter moved since, somebody picked meanwhile, and the flow's
 * selection is skipped (logged at debug, naming its cause). The flow's own selection moves the
 * counter too, so the turn takes the new value after selecting and a flow that selects twice keeps
 * its right.
 */
import { Log } from '$lib/utils/Log';
import type { SelectionCause } from './selectionCause';

let generation = 0;

/** Says a selection or a landing just happened. Called by `beginSelection` and `notifNav.navigate`. */
export function noteSelectionTurn(): void {
  generation += 1;
}

/** A flow's right to select, captured at its gesture. */
export interface SelectionTurn {
  /**
   * Runs `select` unless a selection or a landing happened since the capture (or since this turn's
   * own last selection). Returns whether it ran.
   */
  select(key: string, from: SelectionCause, select: () => void): boolean;
}

/** Captures the current turn: call it at the gesture, BEFORE the flow's first await. */
export function captureSelectionTurn(): SelectionTurn {
  let seen = generation;
  return {
    select(key, from, select) {
      if (generation !== seen) {
        Log.d(
          'SELECT',
          `${key.slice(0, 8)}... not selected (from=${from}) - another conversation was picked while the flow ran`
        );
        return false;
      }
      select();
      seen = generation;
      return true;
    },
  };
}
