import { Log } from './Log';

/** How loud a swallowed failure is: `w` reaches the in-app log (a loss), `d` stays on the console. */
export type SwallowedLevel = 'w' | 'd';

/**
 * The handler of a best-effort promise whose rejection NOBODY ELSE reads: it logs what was lost
 * and where, so a swallowed failure leaves a line instead of nothing (CLAUDE.md, "every swallowed
 * branch logs"). `what` names the work and, where it matters, what happens next ("the next sweep
 * retries"). Use `d` only for a step whose loss changes nothing the user or a later reader sees.
 *
 * A legitimate tail (the same promise is awaited elsewhere) does NOT use this: its comment says
 * where the other reader is.
 */
export function swallowed(
  tag: string,
  what: string,
  level: SwallowedLevel = 'w'
): (error: unknown) => void {
  return (error) => {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    Log[level](tag, `${what} failed - swallowed`, detail.slice(0, 160));
  };
}
