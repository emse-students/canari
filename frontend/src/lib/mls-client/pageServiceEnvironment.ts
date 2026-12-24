/**
 * The environment the MLS service has in a PAGE: the real toast, reachability and group-label
 * stores. Handed to the service by `createMlsService` (the one place a service is built), so the
 * service reads exactly what it read when it imported these modules itself. The worker's
 * counterpart is `mlsHost/workerServiceEnvironment.ts`; the interface is `mlsServiceEnvironment.ts`.
 */
import { m } from '$lib/paraglide/messages';
import { showToast } from '$lib/stores/toast.svelte';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { noteGroupTreeChanged } from '$lib/utils/chat/groupTreeMembers';
import type {
  EnvironmentToastActionId,
  EnvironmentToastKey,
  EnvironmentToastParams,
  MlsServiceEnvironment,
} from './mlsServiceEnvironment';

/** The sentence of each notice, in the page's own language; exhaustive by its type. */
const SENTENCES: Record<EnvironmentToastKey, (params: EnvironmentToastParams) => string> = {
  mls_page_ended_other_tab_writing: () => m.mls_page_ended_other_tab_writing(),
};

/** The button label of each action id, in the page's own language. */
const ACTION_LABELS: Record<EnvironmentToastActionId, () => string> = {
  reload: () => m.common_reload_button(),
};

/** The page's environment: each member forwards to the store the service used to import. */
export const pageServiceEnvironment: MlsServiceEnvironment = {
  showToast: ({ key, params, type, pinned, action }) =>
    showToast(SENTENCES[key](params ?? {}), type, {
      ...(pinned ? { pinned } : {}),
      ...(action ? { action: { label: ACTION_LABELS[action.id](), run: action.run } } : {}),
    }),
  connectivity,
  groupTreeChanged: (groupId, why) => noteGroupTreeChanged(groupId, why),
  // Imported lazily: the probe reaches the request seam, which only a page may load.
  accountSuspendedByGateway: () => {
    void import('$lib/utils/suspensionProbe').then((p) =>
      p.probeSuspensionOnce((line) => console.log(line))
    );
  },
};
