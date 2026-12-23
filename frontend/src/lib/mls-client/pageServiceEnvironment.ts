/**
 * The environment the MLS service has in a PAGE: the real toast, reachability and group-label
 * stores. Installed by `createMlsService` (the one place a service is built), so the service reads
 * exactly what it read when it imported these modules itself. The worker's counterpart is
 * `mlsHost/workerServiceEnvironment.ts`; the interface is `mlsServiceEnvironment.ts`.
 */
import { showToast } from '$lib/stores/toast.svelte';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { noteGroupTreeChanged } from '$lib/utils/chat/groupTreeMembers';
import type { MlsServiceEnvironment } from './mlsServiceEnvironment';

/** The page's environment: each member forwards to the store the service used to import. */
export const pageServiceEnvironment: MlsServiceEnvironment = {
  showToast: (message, type, options) => showToast(message, type, options),
  connectivity,
  groupTreeChanged: (groupId, why) => noteGroupTreeChanged(groupId, why),
};
