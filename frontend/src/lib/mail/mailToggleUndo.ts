import type { ActionTarget } from './zimbraRequests';
import type { MailActionOp, MessageSummary } from './mailTypes';
import { Log } from '$lib/utils/Log';

/**
 * THE UNDO OF A TOGGLE (read / unread, flag / unflag), AS ARITHMETIC (owner, 2026-12-10: every swipe
 * is undoable, whatever it is set to do).
 *
 * A toggle of a CONVERSATION touches every message in it, so the plain inverse op would not restore a
 * thread that was partly unread. The undo therefore works on what was READ before the action: only the
 * messages whose state the action changed are put back, at message level. When those could not be read
 * (offline, a failed read) the undo falls back to the inverse op on the conversations - the toggle's
 * own inverse, approximate for a mixed thread and logged as such.
 */

/** The four toggling ops. */
export type ToggleOp = Extract<MailActionOp, 'read' | 'unread' | 'flag' | 'unflag'>;

/** One op of an undo: `ids` are message ids when `target` is `message`, conversation ids otherwise. */
export interface ToggleUndoStep {
  op: ToggleOp;
  ids: string[];
  target: ActionTarget;
}

/** Whether `op` is one of the toggling ops an undo is built for. */
export function isToggleOp(op: string): op is ToggleOp {
  return op === 'read' || op === 'unread' || op === 'flag' || op === 'unflag';
}

/** The op that undoes `op` on a whole conversation. */
export const TOGGLE_INVERSE: Record<ToggleOp, ToggleOp> = {
  read: 'unread',
  unread: 'read',
  flag: 'unflag',
  unflag: 'flag',
};

/**
 * The steps that put the state back after `op` ran on conversations whose messages were `before`
 * (`null`: not read, so the conversation-level inverse of `ids`). Empty when `op` changed nothing.
 */
export function toggleUndoSteps(
  op: ToggleOp,
  ids: readonly string[],
  before: readonly Pick<MessageSummary, 'id' | 'flags'>[] | null
): ToggleUndoStep[] {
  if (before === null) {
    Log.w('MAIL-UNDO', `${op}: the messages were not read, the undo is the conversation inverse`);
    return [{ op: TOGGLE_INVERSE[op], ids: [...ids], target: 'conversation' }];
  }
  // The messages the action changed: those that did not already hold its result.
  const changed = before.filter((msg) => {
    switch (op) {
      case 'read':
        return msg.flags.unread;
      case 'unread':
        return !msg.flags.unread;
      case 'flag':
        return !msg.flags.flagged;
      case 'unflag':
        return msg.flags.flagged;
    }
  });
  Log.d('MAIL-UNDO', `${op}: ${changed.length} of ${before.length} messages changed`);
  if (changed.length === 0) return [];
  return [{ op: TOGGLE_INVERSE[op], ids: changed.map((msg) => msg.id), target: 'message' }];
}
