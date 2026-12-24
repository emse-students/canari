/**
 * WHAT THE MLS SERVICE ASKS OF THE DOCUMENT IT RUNS IN (docs/wiki/frontend/mls-shared-worker-service-environment.md,
 * pull request 4a).
 *
 * `BaseMlsService` and `MlsDeliveryApi` used to import the page's own modules to say a thing to the
 * member (a toast), to read and feed the reachability store (`connectivity`) and to refresh a
 * group's drawn label (`groupTreeMembers`). Those modules are Svelte rune stores, which a worker
 * cannot evaluate - so the service could not run in the browser-wide worker. Each reach is now one
 * member of THIS interface, a thing the service ASKS rather than a module it IMPORTS.
 *
 * THE ENVIRONMENT IS A CONSTRUCTOR DEPENDENCY, never a global: `createMlsService` hands the service
 * {@link pageServiceEnvironment} (`pageServiceEnvironment.ts`, the real stores, so the leader-tab
 * path is what it was), the worker hands it its own (`mlsHost/workerServiceEnvironment.ts`, which
 * keeps its own reachability fact and REPORTS each effect to the attached tabs). A service cannot
 * exist without one, so there is no install order, no unbound state to accuse, and two accounts'
 * services never share a slot.
 *
 * Pure TypeScript with no store import, so it loads anywhere.
 */
import type { NetworkStack } from '$lib/utils/transportFailure';
import type { TrackedRequest, TrackRequestOptions } from '$lib/stores/connectivity.svelte';

/**
 * The notices the service may ask for, by KEY: the worker has no locale, so it never renders a
 * sentence - the document that draws it does, from its own language. One key per notice; a new one
 * is added here and to the page's renderer (`pageServiceEnvironment.ts`), which is checked by the
 * compiler.
 */
export type EnvironmentToastKey = 'mls_page_ended_other_tab_writing';

/** The values a notice's sentence interpolates (none today); never a rendered string. */
export type EnvironmentToastParams = Record<string, string | number>;

/** What a notice offers to DO, as a typed id the drawing document maps to its own button and label. */
export type EnvironmentToastActionId = 'reload';

/** The kind of a toast, as the page's toast store spells it. */
type EnvironmentToastType = 'error' | 'info';

/** One notice the service asks the member to be told. */
export interface EnvironmentToast {
  key: EnvironmentToastKey;
  params?: EnvironmentToastParams;
  type: EnvironmentToastType;
  pinned?: boolean;
  /** At most one action; `run` is the page's own handler and never crosses a port (the id does). */
  action?: { id: EnvironmentToastActionId; run: () => void };
}

/** The reachability the service reads (`isOffline`) and feeds (the two notes). */
interface EnvironmentConnectivity {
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
  showToast(toast: EnvironmentToast): number | null;
  /** The reachability fact and its two notes. */
  readonly connectivity: EnvironmentConnectivity;
  /** A commit this device merged changed `groupId`'s tree: the drawn member label may be stale. */
  groupTreeChanged(groupId: string, why: string): void;
  /**
   * The gateway closed a socket with the suspension code: the account is suspended. The page asks
   * the server for the dated, reasoned 403 the overlay draws from; the worker tells its tabs, which
   * do the same (the probe reaches the request seam, rune stores a worker cannot load).
   */
  accountSuspendedByGateway(): void;
}
