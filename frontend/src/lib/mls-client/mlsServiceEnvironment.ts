/**
 * WHAT THE MLS SERVICE ASKS OF THE DOCUMENT IT RUNS IN (docs/wiki/frontend/mls-shared-worker.md,
 * pull request 4a).
 *
 * `BaseMlsService` and `MlsDeliveryApi` used to import the page's own modules to say a thing to the
 * member (a toast), to read and feed the reachability store (`connectivity`) and to refresh a
 * group's drawn label (`groupTreeMembers`). Those modules are Svelte rune stores, which a worker
 * cannot evaluate - so the service could not run in the browser-wide worker. Each reach is now one
 * member of THIS interface, a thing the service ASKS rather than a module it IMPORTS:
 *
 * - the page installs {@link pageServiceEnvironment} (the real stores), at the one place a service is
 *   built (`createMlsService`), so the leader-tab path is what it was, byte for byte;
 * - the worker installs a worker environment (`mlsHost/workerServiceEnvironment.ts`) that keeps its
 *   own reachability fact and REPORTS each effect to the attached tabs over the ports.
 *
 * Pure TypeScript with no store import, so it loads anywhere. Never a fallback: a service that asks
 * before an environment was installed is a defect, answered neutrally and accused at error once per
 * member, so it is found by its first line rather than by a silent no-op.
 */
import type { NetworkStack } from '$lib/utils/transportFailure';
import type { TrackedRequest, TrackRequestOptions } from '$lib/stores/connectivity.svelte';
import { Log } from '$lib/utils/Log';

/** The kind of a toast, as the page's toast store spells it. */
export type EnvironmentToastType = 'error' | 'info';

/** What a toast may carry: a pinned notice and ONE action, whose `run` never crosses a port. */
export interface EnvironmentToastOptions {
  pinned?: boolean;
  action?: { label: string; run: () => void };
}

/** The reachability the service reads (`isOffline`) and feeds (the two notes). */
export interface EnvironmentConnectivity {
  /** Counts one request and settles it from its outcome (`trackedFetchCore.ts`). */
  trackRequest(opts?: TrackRequestOptions): TrackedRequest;
  /** True when the device is believed unable to reach the server (evidence, never `navigator.onLine`). */
  readonly isOffline: boolean;
  /** A call that left the device was answered: the server was reached. */
  notifyServerReachable(stack?: NetworkStack): void;
  /** A call that left the device failed in transport: `evidence` says how. */
  notifyServerUnreachable(evidence: string, stack?: NetworkStack): void;
}

/** Everything the service asks of its document. */
export interface MlsServiceEnvironment {
  /** Tells the member something (the page: a toast; the worker: an event for the tabs to draw). */
  showToast(
    message: string,
    type: EnvironmentToastType,
    options?: EnvironmentToastOptions
  ): number | null;
  /** The reachability fact and its two notes. */
  readonly connectivity: EnvironmentConnectivity;
  /** A commit this device merged changed `groupId`'s tree: the drawn member label may be stale. */
  groupTreeChanged(groupId: string, why: string): void;
}

let installed: MlsServiceEnvironment | null = null;

/**
 * Installs the environment of this document. Called once by whoever builds the service
 * (`createMlsService` for the page, the worker entry for the worker); a second call replaces the
 * first, which tests rely on.
 */
export function installMlsServiceEnvironment(environment: MlsServiceEnvironment | null): void {
  Log.d('MLS-ENV', environment ? 'environment installed' : 'environment removed');
  installed = environment;
}

/** Each unbound member accuses itself once, so a defect is one line and not a flood. */
const accused = new Set<string>();

function accuse(member: string): void {
  if (accused.has(member)) return;
  accused.add(member);
  console.error(
    `[MLS-ENV] ERROR the service asked for ${member} before any environment was installed - ` +
      `answered neutrally; whoever builds the service must install one (createMlsService, or the worker entry)`
  );
}

/** What an uninstalled environment answers: nothing happens, and the first ask of each member is accused. */
const UNBOUND: MlsServiceEnvironment = {
  showToast: () => {
    accuse('showToast');
    return null;
  },
  connectivity: {
    get isOffline() {
      accuse('connectivity.isOffline');
      return false;
    },
    trackRequest: () => {
      accuse('connectivity.trackRequest');
      return {
        answered: () => undefined,
        unproven: () => undefined,
        failed: () => undefined,
        suspended: () => undefined,
      };
    },
    notifyServerReachable: () => accuse('connectivity.notifyServerReachable'),
    notifyServerUnreachable: () => accuse('connectivity.notifyServerUnreachable'),
  },
  groupTreeChanged: () => accuse('groupTreeChanged'),
};

/** The environment of this document, or the accusing neutral one when none was installed. */
export function mlsServiceEnvironment(): MlsServiceEnvironment {
  return installed ?? UNBOUND;
}

/** @internal Test seam: forgets the installed environment and the accusations already made. */
export function resetMlsServiceEnvironmentForTests(): void {
  installed = null;
  accused.clear();
}
