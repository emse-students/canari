import type { IMlsService } from '$lib/mls-client/IMlsService';
import type { MlsHostCallOutcome } from './mlsHostConnection';
import {
  HAND_OFF_ENDING_MEMBERS,
  HAND_OFF_MEMBER,
  HAND_OFF_RELEASE_MEMBER,
  crossesPort,
} from './mlsHostService';
import { MLS_HOST_MEMBERS, type MlsHostMemberKind } from './mlsHostInPage';
import type { MlsHostOp } from './mlsHostProtocol';

/** The slice of `MlsHostConnection` the port host uses. */
export interface MlsHostCaller {
  call(op: MlsHostOp, args?: unknown): Promise<MlsHostCallOutcome>;
}

/**
 * A call the worker did not run or did not answer with a value. `refusal` is the typed cause;
 * `errorName` is the name of what the member threw (an error CLASS does not cross a port: a caller
 * that matched `instanceof` on a typed error of the in-process client gets this instead, which is
 * what pull request 4 settles when it wires the callers).
 */
export class MlsHostCallError extends Error {
  constructor(
    readonly member: string,
    readonly refusal: string,
    detail: string,
    readonly errorName?: string
  ) {
    super(`MLS host call ${member} refused (${refusal}): ${detail}`);
    this.name = 'MlsHostCallError';
  }
}

/**
 * A call refused here, at the port, because the hand-off hold failed: nothing was sent. Thrown by
 * every member that could advance a ratchet until the hold is ended (entry
 * `hand-off-hold-failure-stops-the-ratchet`).
 */
export class MlsHostHoldFailedError extends MlsHostCallError {
  constructor(member: string) {
    super(member, 'hold-failed', 'the hand-off hold failed; no reload yet');
    this.name = 'MlsHostHoldFailedError';
  }
}

/** A member that has no answer across the port in this slice (a same-turn method, a callback). */
export class MlsHostNotCrossableError extends Error {
  constructor(readonly member: string) {
    super(`MLS host member ${member} does not cross the port in this slice`);
    this.name = 'MlsHostNotCrossableError';
  }
}

class PortMlsHost {}

/**
 * The PORT-BACKED host: `IMlsService` over a tab's connection to the browser-wide MLS worker, each
 * `async` member one `mls` call. Built by nothing yet (pull request 4 wires it behind the switch).
 *
 * THE HOLD IS ANSWERED AS A FACT, AT THE PORT. `holdForHandOff` is the one call whose failure leaves
 * the page unable to know the state is parked. So a hold that gets ANY refusal here - the worker
 * gone (nothing ran), the tab not open or closed (never sent), or the worker's own `failed` - sets
 * `holdFailed` BEFORE the rejection reaches the caller, and from then on every member except the
 * ones that end the hold is rejected {@link MlsHostHoldFailedError} WITHOUT sending anything. The
 * worker fails closed the same way on its side. It lasts until `releaseHandOff`, a hold that
 * succeeds, or `reloadStateFromDisk` (the return's reload) succeeds. No fallback in the page.
 *
 * `sync` and `handler` members throw {@link MlsHostNotCrossableError}: a port cannot answer in the
 * same turn, and pull requests 3 and 4 settle each (the list is on the design page).
 */
export function createPortMlsHost(
  connection: MlsHostCaller,
  log: (line: string) => void
): IMlsService {
  const host = new PortMlsHost() as Record<string, unknown>;
  let holdFailed = false;

  const send = async (member: string, args: unknown[]): Promise<unknown> => {
    let outcome: MlsHostCallOutcome;
    try {
      outcome = await connection.call('mls', { member, args });
    } catch (error) {
      // `postMessage` threw (an argument that does not clone): the call never left.
      log(`[MLS-HOST] ERROR port call ${member} could not be sent: ${String(error)}`);
      outcome = {
        ok: false,
        refusal: 'not-crossable',
        detail: String(error),
        errorName: (error as Error)?.name,
      };
    }
    if (outcome.ok) {
      if (HAND_OFF_ENDING_MEMBERS.has(member)) holdFailed = false;
      return outcome.value;
    }
    if (member === HAND_OFF_MEMBER) {
      holdFailed = true;
      log(`[MLS-HOST] ERROR the hand-off hold was refused (${outcome.refusal}): failing closed`);
    }
    throw new MlsHostCallError(member, outcome.refusal, outcome.detail, outcome.errorName);
  };

  for (const [name, kind] of Object.entries(MLS_HOST_MEMBERS) as [string, MlsHostMemberKind][]) {
    if (name === HAND_OFF_RELEASE_MEMBER) {
      host[name] = (why: string): void => {
        holdFailed = false;
        log(`[MLS-HOST] port release of the hand-off hold: ${why}`);
        // One-way, as it is in process: the caller does not wait. A refusal is logged, never lost.
        void send(name, [why]).catch((error: unknown) =>
          log(`[MLS-HOST] ERROR the hand-off release was not run: ${String(error)}`)
        );
      };
      continue;
    }
    if (kind === 'handler') {
      Object.defineProperty(host, name, {
        get: () => undefined,
        set: () => {
          throw new MlsHostNotCrossableError(name);
        },
        enumerable: true,
      });
      continue;
    }
    if (!crossesPort(name)) {
      host[name] = () => {
        throw new MlsHostNotCrossableError(name);
      };
      continue;
    }
    host[name] = (...args: unknown[]): Promise<unknown> => {
      if (holdFailed && !HAND_OFF_ENDING_MEMBERS.has(name)) {
        log(`[MLS-HOST] ERROR port call ${name} refused: the hand-off hold failed`);
        return Promise.reject(new MlsHostHoldFailedError(name));
      }
      return send(name, args);
    };
  }
  log(`[MLS-HOST] port host built: ${Object.keys(MLS_HOST_MEMBERS).length} members`);
  return host as unknown as IMlsService;
}
