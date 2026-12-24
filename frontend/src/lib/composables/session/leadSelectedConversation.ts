import type { IMlsService } from '$lib/mls-client/IMlsService';
import { mlsReadyClient } from './mlsReadiness';

/**
 * THE CONVERSATION THE MEMBER OPENED LEADS THE DRAIN (chat catch-up, 2026-12-24).
 *
 * After hours in the background a return drained 875 frames one at a time, round-robin across
 * groups, and the conversation the member had just tapped waited for the whole mailbox (about 38 s)
 * because the UI shows a drain's rows only when its window closes. The scheduler already knows how
 * to serve ONE group's frames ahead of the others ({@link IMlsService.leadGroup}, first used by a
 * call answered on the ring); this is the second caller: the selected conversation's group.
 *
 * Returns the release (idempotent, a no-op when nothing was led). Never throws: a refusal is logged
 * and the drain simply stays round-robin, which is what it was before.
 *
 * @param groupId the selected conversation's MLS group, or null/empty when none is selected or it
 *   is not an MLS group (a salon page has none)
 * @param mls reads the client MLS is READY on, or null while none is (nothing to lead yet). The
 *   default is the session's readiness record ({@link mlsReadyClient}): it never CREATES a client,
 *   which `ensureMls()` called from an effect does (the teardown bug `sessionAuth.ts` records). The
 *   page reruns the lead when `isLoggedIn` - the one writer of that record - flips, so a cold start
 *   from a notification leads the group as soon as the client exists.
 */
export function leadSelectedConversation(
  groupId: string | null | undefined,
  mls: () => Pick<IMlsService, 'leadGroup'> | null = () =>
    mlsReadyClient() as Pick<IMlsService, 'leadGroup'> | null
): () => void {
  if (!groupId) return () => {};
  try {
    const client = mls();
    if (!client) {
      console.log(
        `[QUEUE] no MLS client yet - the opened group ${groupId.slice(0, 8)} does not lead the drain`
      );
      return () => {};
    }
    console.log(`[QUEUE] the opened conversation ${groupId.slice(0, 8)} leads the drain`);
    return client.leadGroup(groupId);
  } catch (e) {
    console.error(
      `[QUEUE] leading the opened group ${groupId.slice(0, 8)} failed - the drain stays round-robin:`,
      e
    );
    return () => {};
  }
}
