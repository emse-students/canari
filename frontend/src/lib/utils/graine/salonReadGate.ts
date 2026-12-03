import {
  GroupDrainAbandonedError,
  MailboxListingIncompleteError,
  type IMlsService,
} from '$lib/mls-client/IMlsService';
import { getTabLeadership, onLeaderTabChanged } from '$lib/mls-client/tabLeader';
import { isGraineReady, rawChannelId, requireGraineRuntime, scopeForChannel } from './runtime';
import { GraineSessionUnavailableError } from './channelSeal';

/**
 * Why a salon page is decoded WHOLE without waiting for its key group: each one is a state in which
 * the wait could not end, or could not change what the decode finds - never a guess that it is short.
 *
 * - `no-runtime`: no session is wired, so there is no store a seed could land in.
 * - `no-scope`: the salon is not registered to a community (its listing did not name it), so no
 *   key group carries its seeds here.
 * - `key-group-unregistered`: its community's key group is not registered on this device - no
 *   drain of it can run.
 * - `follower`: a web follower tab holds no socket and drains nothing; the leader writes the seeds.
 *   Also what a leader DEMOTED during the wait answers: from then on it drains nothing either.
 * - `closed`: the MLS service ended before the drain did (`GroupDrainAbandonedError`).
 * - `pull-incomplete`: the pull the wait stood on ended WITHOUT listing the whole mailbox (a refused
 *   page, or a page of one row that never arrived: `MailboxListingIncompleteError`). The queue may
 *   still hold a seed, but no event this page can name will say so soon - the next pull may be hours
 *   away on a quiet account - so the page is decoded now. A row still missing its seed is asked for
 *   (`noteMissingSeed`), and that ask waits for the next COMPLETE pull by itself (`repair.ts`), so a
 *   seed that was only queued is never asked of a peer.
 */
type SalonReadUnwaited =
  | 'no-runtime'
  | 'no-scope'
  | 'key-group-unregistered'
  | 'follower'
  | 'closed'
  | 'pull-incomplete';

/** What a salon reader learns about the seeds its page may still be waiting for. */
export type SalonReadGate =
  | { kind: 'drained'; groupId: string; waited: boolean }
  | { kind: 'unwaited'; reason: SalonReadUnwaited };

/**
 * The key group is still being drained: a row whose seed is missing now may find it in the queue.
 * `drained()` is the wait, started only by a reader that HAS such a row - a page whose every seed is
 * held registers no waiter at all.
 */
export interface SalonKeysDraining {
  kind: 'draining';
  groupId: string;
  /** @param who What waits, for the log lines (what {@link salonKeysNow} was told, by default). */
  drained: (who?: string) => Promise<SalonReadGate>;
}

/**
 * Where the seeds of a salon's page stand NOW, read from state, never waited for.
 *
 * WHY A READER ASKS (1.6.11 logs, 2026-11-14). A seed is a durable frame on the key group, so a
 * device coming back holds the seeds its members minted while it was away in its pending queue - and
 * a salon opened on a cold start or a resume decoded its page while that queue was still being
 * listed. Every row of a session whose seed was in the queue read `unreadable - missing seed`, was
 * warned, and was drawn only by the re-read the drain's end announced: a race that healed cleanly,
 * which is still a defect.
 *
 * WHAT THE ANSWER ORDERS, AND WHAT IT DOES NOT. `draining` orders only the rows whose seed is
 * MISSING after the drain: the store is the discriminator, so a row whose seed is held is decoded and
 * drawn at once, whatever the link is doing (charter principle 2, and the slow-link rule that no
 * screen waits for the network to draw). A missing row is neither warned nor asked for until
 * {@link SalonKeysDraining.drained} resolves; after it, a seed still missing is one this device was
 * never sent, and the warning and the request say something true.
 *
 * AN EVENT, NEVER A CLOCK: the drain proof is the one the seed request waits on (`repair.ts`,
 * `whenAskable`), and every way it cannot end is a {@link SalonReadUnwaited} decided from state, here
 * or - for a demotion or a service closing during the wait - by the event that makes it so. Never
 * await `drained()` inside a frame of the key group itself: that frame is the group's current work,
 * so the group cannot drain until it returns.
 *
 * @param channelId Raw uuid or `channel_`-prefixed. Read after `whenSalonEntryDecided`, so a salon
 *   being entered has its scope registered by then.
 * @param who What reads, for the log lines (`page of <salon>` by default). `null` reads SILENTLY:
 *   the live path asks before every open, when nothing is known missing yet, so a line there would
 *   be one per message - it asks again, aloud, only once a seed is found missing.
 */
export function salonKeysNow(
  channelId: string,
  who?: string | null
): SalonReadGate | SalonKeysDraining {
  const channel = rawChannelId(channelId);
  const tag = who === undefined ? `page of ${channel.slice(0, 8)}` : who;
  if (!isGraineReady()) return unwaited(tag, 'no-runtime');
  if (getTabLeadership() === 'follower') return unwaited(tag, 'follower');
  const scope = scopeForChannel(channel);
  if (!scope) return unwaited(tag, 'no-scope');
  const { mlsService } = requireGraineRuntime('cannot order a salon read after its key group');
  const groupId = mlsService.distributionGroupFor(scope);
  if (!groupId) return unwaited(tag, 'key-group-unregistered');
  // READ SILENTLY (`groupDrainedNow`, not `isGroupDrained`): this is asked for every live salon
  // message too, and a `not known drained` line per message is noise - a wait that does happen says
  // so itself, with its outcome.
  if (mlsService.groupDrainedNow(groupId)) return { kind: 'drained', groupId, waited: false };
  return {
    kind: 'draining',
    groupId,
    drained: (whoWaits = tag ?? `page of ${channel.slice(0, 8)}`) =>
      waitForDrain(mlsService, whoWaits, groupId),
  };
}

/**
 * The wait behind {@link SalonKeysDraining.drained}. It settles on the FIRST of four events, each a
 * proof and none a clock: the group drains (`whenGroupDrained`), the service closes
 * (`GroupDrainAbandonedError`), a pull ends without listing the whole mailbox
 * (`MailboxListingIncompleteError`), or this tab is demoted to follower - which closes its socket, so the
 * group would never read drained here again and the wait would hang until the reload the demotion
 * schedules. A demotion BEFORE the wait is read from state, for the same reason.
 */
async function waitForDrain(
  mlsService: IMlsService,
  tag: string,
  groupId: string
): Promise<SalonReadGate> {
  if (getTabLeadership() === 'follower') return unwaited(tag, 'follower');
  console.debug(
    `[CHANNEL] ${tag} waits, for what has no seed yet, until key group ${groupId.slice(0, 8)}... drains`
  );
  let stopWatching: () => void = () => {};
  const demoted = new Promise<'demoted'>((resolve) => {
    stopWatching = onLeaderTabChanged(() => {
      if (getTabLeadership() === 'follower') resolve('demoted');
    });
  });
  try {
    const outcome = await Promise.race([
      mlsService.whenGroupDrained(groupId).then(() => 'drained' as const),
      demoted,
    ]);
    if (outcome === 'demoted') return unwaited(tag, 'follower');
    return { kind: 'drained', groupId, waited: true };
  } catch (e) {
    if (e instanceof GroupDrainAbandonedError) return unwaited(tag, 'closed');
    if (e instanceof MailboxListingIncompleteError) return unwaited(tag, 'pull-incomplete');
    throw e;
  } finally {
    stopWatching();
  }
}

/** Says why `tag` (a page, a live message; `null`: silently) is read without the drain, and answers it. */
function unwaited(tag: string | null, reason: SalonReadUnwaited): SalonReadGate {
  if (tag === null) return { kind: 'unwaited', reason };
  // `follower` and `no-runtime` are routine (a second tab, a test or a signed-out shell); the others
  // mean a row missing its seed now may be unreadable for a reason the drain could not settle.
  if (reason === 'follower' || reason === 'no-runtime') {
    console.debug(`[CHANNEL] ${tag} decoded without its key-group drain - ${reason}`);
  } else {
    console.info(`[CHANNEL] ${tag} decoded without its key-group drain - ${reason}`);
  }
  return { kind: 'unwaited', reason };
}

/**
 * Opens ONE live salon frame, and calls a missing seed missing only once its key group has drained.
 *
 * THE LIVE TWIN OF THE PAGE RULE ABOVE (owner's web log 1.8.3, 2026-11-28). A salon message pushed
 * on the socket was opened the moment it arrived, while the key group's queue was still applying the
 * frame that carried its seed: it read `no seed for session ... (repairable)`, was declared unread-
 * able, its badge decided, and it was drawn only by the re-read the seed's landing announced half a
 * second later. The two paths overlapped because the live verdict was taken with no regard for the
 * queue, though the queue's state was known (`salonKeysNow`). The verdict now follows the drain:
 * a frame whose seed is held opens at once, and a frame whose seed is missing while the key group
 * drains is opened again after the same drain proof the page waits on - an event, never a clock.
 *
 * The key group's state is read BEFORE the open and again after it fails, and either answering
 * `draining` waits: a seed frame that began applying during the open's own await is still the queue
 * holding the seed. A frame whose seed is missing with the key group drained throws at once, as
 * before - its seed is one this device was never sent, and the caller's report is true.
 *
 * Never call it from a frame of the key group itself (see {@link salonKeysNow}): the live socket
 * dispatcher is not one, it runs beside the MLS queue (`void handleChannelEvent`).
 *
 * @param open Opens the frame; throws {@link GraineSessionUnavailableError} for a seed not held.
 * @returns What `open` answers, on the first try or after the drain. Throws what the LAST try threw.
 */
export async function openSalonFrameAfterItsKeys<T>(
  channelId: string,
  messageId: string,
  open: () => Promise<T>
): Promise<T> {
  const who = `live message ${messageId.slice(0, 8)} of ${rawChannelId(channelId).slice(0, 8)}`;
  const before = salonKeysNow(channelId, null);
  try {
    return await open();
  } catch (e) {
    if (!(e instanceof GraineSessionUnavailableError)) throw e;
    const now = salonKeysNow(channelId, who);
    const keys = now.kind === 'draining' ? now : before.kind === 'draining' ? before : null;
    if (!keys) throw e;
    const gate = await keys.drained(who);
    console.debug(
      `[CHANNEL] ${who} opened again after its key group - ${gate.kind === 'drained' ? 'drained' : gate.reason}`
    );
    return open();
  }
}
