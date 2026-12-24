/**
 * The environment the MLS service has in the BROWSER-WIDE WORKER (`mlsServiceEnvironment.ts` is the
 * interface, `pageServiceEnvironment.ts` the page's answer). The worker has no screen and no page
 * store, so:
 *
 * - a toast (by key, never a rendered sentence: the worker has no locale), a reachability note and a group label refresh are REPORTED: each becomes one
 *   {@link MlsHostEffect} for the tabs to draw (`MlsHostCore.broadcastEffect`);
 * - reachability is the worker's OWN fact, kept from the outcomes of the requests the worker itself
 *   sends (evidence, never `navigator.onLine`): a transport failure marks the server unreachable, an
 *   answer from our API marks it reachable again, and each CHANGE (never each request) is reported.
 *   A deadline expiry counts for nothing here, and the page's smoothed latency and "slow" hint stay
 *   the tabs' own: they measure the member's link from the document the member looks at.
 *
 * Pure TypeScript with no page import, so it loads in a worker scope.
 */
import type { TrackedRequest } from '$lib/stores/connectivity.svelte';
import type { MlsServiceEnvironment } from '../mlsServiceEnvironment';
import type { MlsHostEffect } from './mlsHostProtocol';
import { TransportFailureError, transportFailureEvidence } from '$lib/utils/transportFailure';

/**
 * Builds the worker's environment over `report`, the sink that tells the attached tabs.
 *
 * @param report Hands one effect to every attached tab (`MlsHostCore.broadcastEffect`).
 * @param log The worker's own log line writer.
 */
export function createWorkerServiceEnvironment(
  report: (effect: MlsHostEffect) => void,
  log: (line: string) => void
): MlsServiceEnvironment {
  // Optimistic until a transport failure says otherwise, like the page's store at boot.
  let reachable = true;

  /** Moves the fact and reports it, only when it MOVED: one line per change, never one per request. */
  function setReachable(next: boolean, evidence?: string): void {
    if (reachable === next) return;
    reachable = next;
    log(
      `[MLS-HOST] server ${next ? 'reachable again' : `unreachable: ${evidence ?? 'no evidence'}`}`
    );
    report(
      evidence === undefined
        ? { kind: 'reachability', reachable: next }
        : { kind: 'reachability', reachable: next, evidence }
    );
  }

  const connectivity: MlsServiceEnvironment['connectivity'] = {
    get isOffline() {
      return !reachable;
    },
    trackRequest(): TrackedRequest {
      return {
        answered: () => setReachable(true),
        // Something answered that is not proven to be our API: it says nothing about reachability.
        unproven: () => undefined,
        // ONLY a transport failure is evidence about the link: a deadline expiry is a stall the page
        // counts against its own clock, a cancellation says nothing, and an HTTP status is an answer.
        failed: (error) => {
          if (error instanceof TransportFailureError)
            setReachable(false, transportFailureEvidence(error));
        },
        // Cut by the scope's own suspension: the OS stopped it, no verdict.
        suspended: () => undefined,
      };
    },
    notifyServerReachable: () => setReachable(true),
    notifyServerUnreachable: (evidence) => setReachable(false, evidence),
  };

  return {
    showToast: ({ key, params, type, pinned, action }) => {
      log(`[MLS-HOST] toast ${key} for the tabs (${type}${pinned ? ', pinned' : ''})`);
      report({
        kind: 'toast',
        key,
        ...(params ? { params } : {}),
        type,
        pinned: pinned === true,
        ...(action ? { actionId: action.id } : {}),
      });
      // The pill is the tab's: the worker owns no pill to end.
      return null;
    },
    connectivity,
    groupTreeChanged: (groupId, why) => report({ kind: 'group-tree-changed', groupId, why }),
    accountSuspendedByGateway: () => {
      log('[MLS-HOST] the gateway closed a socket as suspended: telling the tabs');
      report({ kind: 'account-suspended' });
    },
  };
}
