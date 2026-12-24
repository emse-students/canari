/**
 * The service environment a TEST hands to a service or a delivery client: the one place the stand-in
 * lives, so no test spells its own. Records what the service asked, so a test can assert it; nothing
 * here touches a page store. A test that is about the page's real stores passes
 * `pageServiceEnvironment` instead.
 *
 * WARNING: its `trackRequest` is a no-op, so reachability assertions through a tracked request
 * (an answered or failed fetch moving `offline`) need `pageServiceEnvironment`, not this.
 */
import type { EnvironmentToast, MlsServiceEnvironment } from './mlsServiceEnvironment';

/** The test environment, with what the service asked of it. */
export interface TestServiceEnvironment extends MlsServiceEnvironment {
  /** Every notice asked for, in order. */
  readonly toasts: EnvironmentToast[];
  /** Every group label refresh asked for, in order. */
  readonly groupTreeChanges: { groupId: string; why: string }[];
  /** Whether `connectivity.isOffline` answers true; a test sets it. */
  offline: boolean;
}

/** A fresh recording environment: online, nothing asked yet. */
export function testServiceEnvironment(): TestServiceEnvironment {
  const toasts: EnvironmentToast[] = [];
  const groupTreeChanges: { groupId: string; why: string }[] = [];
  const env: TestServiceEnvironment = {
    toasts,
    groupTreeChanges,
    offline: false,
    showToast: (toast) => {
      toasts.push(toast);
      return null;
    },
    connectivity: {
      get isOffline() {
        return env.offline;
      },
      trackRequest: () => ({
        answered: () => undefined,
        unproven: () => undefined,
        failed: () => undefined,
        suspended: () => undefined,
      }),
      notifyServerReachable: () => {
        env.offline = false;
      },
      notifyServerUnreachable: () => {
        env.offline = true;
      },
    },
    groupTreeChanged: (groupId, why) => {
      groupTreeChanges.push({ groupId, why });
    },
    accountSuspendedByGateway: () => undefined,
  };
  return env;
}
