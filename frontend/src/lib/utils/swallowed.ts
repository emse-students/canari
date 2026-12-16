import { ApiRefusalError } from './apiRefusalError';
import { Log } from './Log';
import { isSessionEnded } from './tokenVerdict';
import { isTransportFailure } from './transportFailure';

/** How loud a swallowed failure is: `w` reaches the in-app log (a loss), `d` stays on the console. */
export type SwallowedLevel = 'w' | 'd';

/**
 * Names a failure the call site EXPECTS (routine, not a loss worth a warning) by its reason, or
 * answers `null` for any other. Decided by TYPE, never by message.
 */
export type ExpectedFailure = (error: unknown) => string | null;

/**
 * The failures a background read of the server meets all the time and that say nothing about a
 * defect: no connection (`isTransportFailure`), a session that ended or is ending
 * (`isSessionEnded`), a 401/403 answer. Each is read from the type or the carried verdict.
 */
export const routineFailure: ExpectedFailure = (error) => {
  if (isTransportFailure(error)) return 'no connection';
  if (isSessionEnded(error)) return 'session ended';
  const status = error instanceof ApiRefusalError ? error.status : null;
  if (status === 401 || status === 403) return `refused ${status}`;
  return null;
};

/**
 * The handler of a best-effort promise whose rejection NOBODY ELSE reads: it logs what was lost
 * and where, so a swallowed failure leaves a line instead of nothing (CLAUDE.md, "every swallowed
 * branch logs"). `what` names the work and, where it matters, what happens next ("the next sweep
 * retries"). Use `d` only for a step whose loss changes nothing the user or a later reader sees.
 *
 * `expected` names the failures this call meets as routine (typically {@link routineFailure}):
 * those are still logged, at debug with their reason, so a warning stays an accusation. Any other
 * failure keeps `level`.
 *
 * A legitimate tail (the same promise is awaited elsewhere) does NOT use this: its comment says
 * where the other reader is.
 */
export function swallowed(
  tag: string,
  what: string,
  level: SwallowedLevel = 'w',
  expected?: ExpectedFailure
): (error: unknown) => void {
  return (error) => {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    const reason = expected?.(error) ?? null;
    if (reason !== null) {
      Log.d(tag, `${what} skipped - expected (${reason})`, detail.slice(0, 160));
      return;
    }
    Log[level](tag, `${what} failed - swallowed`, detail.slice(0, 160));
  };
}
