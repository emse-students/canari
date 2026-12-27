import {
  cachedSessionIdsOfWorkspace,
  forgetWorkspaceGraineState,
  isGraineReady,
  knownChannelIdsOfWorkspace,
  requireGraineRuntime,
} from './runtime';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { getTabLeadership } from '$lib/mls-client/tabLeader';
import { sameScope, scopeLabel, type DistributionScope } from '$lib/mls-client/distributionScope';
import { forgetWorkspaceRepairState } from './repair';
import { forgetGraineChannelMirror } from './graineMirror';
import { forgetsOwed, noteForgetOwed, noteForgetRetryFailed, settleForgetOwed } from './forgetOwed';

/**
 * Erases every trace of one community's Graine material from this device.
 *
 * Called from the ONE seam a community leaves local state through, whichever of the four ways it
 * takes: the member left, an admin removed them, an admin deleted it, or the `workspace.deleted`
 * broadcast arrived for somebody else's deletion. All four mean the same thing here - the seeds
 * open salons this device can no longer even list.
 *
 * Three stores, and none of them can stand in for the others: the durable rows are what the app
 * READS, the native mirror is what a background push reads, and the in-memory maps are what this
 * tab answers from until it is reloaded. A purge that left any one of them would be a purge that
 * looks complete.
 *
 * **Degrades rather than throws.** It runs inside a local purge that has already been decided by
 * the server, so failing it would leave the sidebar and the seeds disagreeing - the worse of the
 * two outcomes. Every branch that gives up says so.
 *
 * **No runtime, or a failed durable delete, makes the purge OWED, not lost** (G-E10): the community
 * id is written to a per-account durable record ({@link noteForgetOwed}) and
 * {@link settleOwedCommunityForgets} runs it when the Graine wiring is next installed.
 *
 * @param workspaceId Community leaving this device.
 * @param owner The signed-in account, for the case where no runtime says who it is: without it a
 *   purge that finds no runtime cannot be kept for anyone and only warns.
 * @returns How many durable sessions were dropped; 0 when there was nothing, or nothing readable.
 */
export async function forgetCommunityGraine(
  workspaceId: string,
  owner?: string | null
): Promise<number> {
  if (!workspaceId) return 0;
  if (!isGraineReady()) {
    if (owner) {
      noteForgetOwed(owner.toLowerCase(), workspaceId);
      console.warn(
        `[GRAINE] community ${workspaceId.slice(0, 8)} purged with no Graine runtime - its purge is owed to the next session wiring`
      );
    } else {
      // Not silent: seeds outliving the community they belong to is exactly what this exists to
      // stop, and with no runtime AND no known account there is nobody to keep the debt for.
      console.warn(
        `[GRAINE] community ${workspaceId.slice(0, 8)} purged with no Graine runtime and no known account - its seeds stay on this device`
      );
    }
    return 0;
  }
  const { userId } = requireGraineRuntime('forgetCommunityGraine');
  if (owner && owner.toLowerCase() !== userId) {
    // The account that decided this purge is not the one wired now (a sign-out or a switch between
    // two awaits): this runtime's store is another account's, so it is not touched, and the debt
    // is kept for the account that owes it.
    noteForgetOwed(owner.toLowerCase(), workspaceId);
    console.warn(
      `[GRAINE] community ${workspaceId.slice(0, 8)} purged for an account that is no longer wired - owed to it`
    );
    return 0;
  }
  let outcome: { dropped: number; complete: boolean };
  try {
    outcome = await purgeWithRuntime(workspaceId);
  } catch (e) {
    // A throw part-way leaves residue exactly like a refused delete: owed, then surfaced as before.
    noteForgetOwed(userId, workspaceId);
    throw e;
  }
  const { dropped, complete } = outcome;
  if (complete) settleForgetOwed(userId, workspaceId);
  else noteForgetOwed(userId, workspaceId);
  return dropped;
}

/** Serialises settles: two overlapping runs would race each other's drop-checkpoints. */
let settling: Promise<number> = Promise.resolve(0);

/**
 * Runs every purge this account still owes, against the authoritative listing the caller just
 * received (the communities list does; boot never waits on the network for this cleanup).
 *
 * **A purge is wrong, not merely late, for a community the account holds again.** So before purging
 * anything the settle reads the authoritative membership (`listHeld`, the answer of the listing the
 * caller just received): a community found HELD has its debt dropped (logged) and is NOT purged;
 * when the listing cannot be read (a transport failure included) nothing is purged, every debt is
 * kept and the deferral is logged ONCE at info level, uncounted - never learn by deleting what a
 * fact could have told. A purge that runs to its end clears its debt; one that does not counts a failed retry
 * (ERROR) and keeps it. A follower tab leaves the debt to the leader. A throw of one community
 * never stops the others, and concurrent calls run one after the other.
 *
 * **It purges only what it NAMED before the question was asked.** `snapshot` is
 * {@link snapshotOwedForgets}, taken before the listing request went out: for each owed community
 * the exact seed session ids and the exact (scope, group id) pairs this device held then. The purge
 * deletes those ids and leaves those groups, never "everything of community X": a seed, scope or
 * group that arrived after the request (a rejoin on another device, an admin re-adding the member)
 * is by construction not in it and survives, and when one is found the debt is kept for the next
 * listing (which drops it if the community is held). A debt with no snapshot entry (written after
 * the request) waits for the next listing.
 *
 * @param listHeld the community ids the server lists for this account.
 * @param snapshot what each owed community held when the listing was requested; null when none
 *   could be taken (then only held debts are dropped).
 * @returns How many debts were settled by a purge.
 */
export function settleOwedCommunityForgets(
  listHeld: () => Promise<readonly string[]>,
  snapshot: OwedSnapshots | null
): Promise<number> {
  settling = settling.then(
    () => settleOnce(listHeld, snapshot),
    () => settleOnce(listHeld, snapshot)
  );
  return settling;
}

/** What one owed community held on this device at one instant: ids, never times. */
export interface OwedSnapshot {
  /** The readable seed sessions. */
  sessionIds: string[];
  /** The channels those sessions belong to (raw ids), for the native mirror. */
  channelIds: string[];
  /** Every session ROW, readable or not: more than `sessionIds` means rows no key opens. */
  rowCount: number;
  /** The distribution groups, each with the group id its scope named then. */
  groups: { scope: DistributionScope; groupId: string }[];
}

/** The snapshots of one account's owed communities, taken before one listing request. */
export interface OwedSnapshots {
  userId: string;
  byCommunity: Map<string, OwedSnapshot>;
}

/**
 * Takes {@link OwedSnapshots}: call it BEFORE issuing the listing request and await it, so that
 * everything in it predates the question and everything after the question is outside it. Local
 * reads only; null when nothing is owed, no runtime is wired, or this is not the leader tab. A
 * community whose rows cannot be read gets no entry (it is not purged this time, and says so).
 */
export async function snapshotOwedForgets(): Promise<OwedSnapshots | null> {
  if (!isGraineReady() || getTabLeadership() !== 'leader') return null;
  const { storage, deviceKey, mlsService, userId } = requireGraineRuntime('snapshotOwedForgets');
  const owed = forgetsOwed(userId);
  if (owed.length === 0) return null;
  const byCommunity = new Map<string, OwedSnapshot>();
  for (const workspaceId of owed) {
    try {
      const rows = await storage.getGraineSessionsForWorkspace(workspaceId, deviceKey());
      const rowCount = await storage.countGraineSessionsForWorkspace(workspaceId);
      const groups: OwedSnapshot['groups'] = [];
      for (const scope of mlsService.distributionScopes()) {
        if (scope.workspaceId !== workspaceId) continue;
        const groupId = mlsService.distributionGroupFor(scope);
        if (groupId !== null) groups.push({ scope, groupId });
      }
      byCommunity.set(workspaceId, {
        sessionIds: rows.map((row) => row.sessionId),
        channelIds: [...new Set(rows.map((row) => row.channelId))],
        rowCount,
        groups,
      });
    } catch (e) {
      console.warn(
        `[GRAINE] owed purge of community ${workspaceId.slice(0, 8)} not snapshotted (kept for the next listing): ${String(e)}`
      );
    }
  }
  return { userId, byCommunity };
}

async function settleOnce(
  listHeld: () => Promise<readonly string[]>,
  snapshot: OwedSnapshots | null
): Promise<number> {
  if (!isGraineReady()) return 0;
  const { userId } = requireGraineRuntime('settleOwedCommunityForgets');
  const owed = forgetsOwed(userId);
  if (owed.length === 0) return 0;
  if (getTabLeadership() !== 'leader') {
    console.info(`[GRAINE] ${owed.length} owed community purge(s) left to the leader tab`);
    return 0;
  }
  let held: Set<string>;
  try {
    held = new Set(await listHeld());
  } catch (e) {
    // NOT a failed purge: nothing ran, so nothing is counted or accused. A rejoined community cannot
    // be ruled out without the listing, so every debt is kept for the next authoritative one.
    const why = isTransportFailure(e) ? 'no answer (transport failure)' : String(e);
    console.info(
      `[GRAINE] ${owed.length} owed community purge(s) deferred to the next listing: ${why}`
    );
    return 0;
  }
  console.info(`[GRAINE] ${owed.length} owed community purge(s) - checking, then running them`);
  let settled = 0;
  for (const workspaceId of owed) {
    if (held.has(workspaceId)) {
      settleForgetOwed(userId, workspaceId, 'held-again');
      continue;
    }
    // A join may have dropped this debt while an earlier purge of this run was in flight.
    if (!forgetsOwed(userId).includes(workspaceId)) continue;
    const named =
      snapshot !== null && snapshot.userId === userId
        ? snapshot.byCommunity.get(workspaceId)
        : undefined;
    if (!named) {
      console.info(
        `[GRAINE] owed purge of community ${workspaceId.slice(0, 8)} has no snapshot from before the listing was asked - kept for the next listing`
      );
      continue;
    }
    try {
      const { complete } = await purgeSnapshot(workspaceId, named);
      if (complete) {
        settleForgetOwed(userId, workspaceId);
        settled++;
      } else {
        noteForgetRetryFailed(userId, workspaceId);
      }
    } catch (e) {
      noteForgetRetryFailed(userId, workspaceId);
      console.error(
        `[GRAINE] owed purge of community ${workspaceId.slice(0, 8)} threw - kept: ${String(e)}`
      );
    }
  }
  return settled;
}

/**
 * The purge itself, with a runtime in place. `complete` is false when the seed rows could not be
 * read or deleted: the in-memory maps and the native mirror are then cleared by community from what
 * this tab knows, but the mirror's other channels cannot be named, so the debt stays.
 */
async function purgeWithRuntime(
  workspaceId: string
): Promise<{ dropped: number; complete: boolean }> {
  const { storage, deviceKey, mlsService, userId } = requireGraineRuntime('forgetCommunityGraine');

  // THE MLS GROUP GOES FIRST, and it is the one thing this function used to leave behind. Seeds,
  // maps and the mirror are what this device HELD; the distribution group is what keeps FEEDING it
  // - a community left with the group still joined goes on receiving every seed sent in it. It was
  // invisible while a reconciliation sweep destroyed the group on the next connection for an
  // unrelated (and wrong) reason; that sweep now correctly keeps it, so this is what has to end it.
  // EVERY SCOPE OF THIS COMMUNITY, not just the community's own group. A private salon has its
  // own since 2026-08-19, and a purge that only left the community's would leave this device in
  // every private salon it could read - still fed, still committing, in a community it has left.
  // Enumerated from the MLS service rather than from the channel list, because the channel list is
  // read out of a store this purge is about to empty.
  const scopes = mlsService
    .distributionScopes()
    .filter((scope) => scope.workspaceId === workspaceId);
  // SEQUENTIALLY, not `Promise.all`: each drop ends in a checkpoint, and the persister merges
  // concurrent flushes rather than ordering them - two communities left at once would race for the
  // snapshot version.
  const leftGroups: string[] = [];
  for (const scope of scopes) {
    const groupId = await mlsService.forgetDistributionGroup(scope);
    if (groupId !== null) leftGroups.push(groupId);
  }
  if (leftGroups.length > 0) {
    console.info(
      `[GRAINE] left ${leftGroups.length} distribution group(s) of community ${workspaceId.slice(0, 8)}: ` +
        leftGroups.map((id) => id.slice(0, 8)).join(', ')
    );
  }

  // Read BEFORE the delete: the session and channel ids are the keys the in-memory maps and the
  // native mirror are indexed by, and after the delete there is nothing left to derive them from.
  let sessionIds: string[] = [];
  let channelIds: string[] = [];
  let complete = true;
  try {
    const held = await storage.getGraineSessionsForWorkspace(workspaceId, deviceKey());
    sessionIds = held.map((session) => session.sessionId);
    channelIds = [...new Set(held.map((session) => session.channelId))];
  } catch (e) {
    // An unreadable store still gets its rows dropped below - the delete is by workspace id, a
    // clear column, and needs no device key. What is lost is the list of what to un-cache: the maps
    // are cleared by community from what this tab knows, but the purge is NOT complete.
    complete = false;
    sessionIds = cachedSessionIdsOfWorkspace(workspaceId);
    channelIds = knownChannelIdsOfWorkspace(workspaceId);
    console.warn(
      `[GRAINE] could not enumerate the seeds of community ${workspaceId.slice(0, 8)} before purging them: ${String(e)}`
    );
  }

  let dropped = 0;
  try {
    dropped = await storage.deleteGraineSessionsForWorkspace(workspaceId);
  } catch (e) {
    complete = false;
    console.warn(
      `[GRAINE] durable purge failed for community ${workspaceId.slice(0, 8)}: ${String(e)}`
    );
  }

  forgetWorkspaceGraineState(workspaceId, sessionIds, channelIds);
  forgetWorkspaceRepairState(workspaceId, sessionIds);
  await Promise.all(channelIds.map((channelId) => forgetGraineChannelMirror(channelId, userId)));

  console.info(
    `[GRAINE] community ${workspaceId.slice(0, 8)} forgotten - ${dropped} seed(s), ${channelIds.length} channel(s) unmirrored`
  );
  return { dropped, complete };
}

/**
 * Purges exactly what `named` lists. `complete` is false (the debt stays) when something is held
 * that the snapshot did not name - a seed row, a scope, or a scope now registered under another
 * group id: those survive, and in that case the in-memory maps and the native mirror (which are by
 * community and cannot be told apart) are left alone too. Also false when rows exist that no key
 * opens and so cannot be named, or the rows cannot be read.
 */
async function purgeSnapshot(
  workspaceId: string,
  named: OwedSnapshot
): Promise<{ complete: boolean }> {
  const { storage, deviceKey, mlsService, userId } = requireGraineRuntime('purgeSnapshot');
  const short = workspaceId.slice(0, 8);
  let newer = false;
  for (const { scope, groupId } of named.groups) {
    const current = mlsService.distributionGroupFor(scope);
    if (current === null) continue;
    if (current !== groupId) {
      newer = true;
      console.warn(
        `[GRAINE] owed purge of community ${short}: scope ${scopeLabel(scope)} now names another group than before the listing - left alone`
      );
      continue;
    }
    await mlsService.forgetDistributionGroupById(groupId, 'distribution group left (owed purge)');
  }
  for (const scope of mlsService.distributionScopes()) {
    if (scope.workspaceId === workspaceId && !named.groups.some((g) => sameScope(g.scope, scope))) {
      newer = true;
      console.warn(
        `[GRAINE] owed purge of community ${short}: scope ${scopeLabel(scope)} appeared after the listing was asked - left alone`
      );
    }
  }
  const nowHeld = await storage.getGraineSessionsForWorkspace(workspaceId, deviceKey());
  const named_ = new Set(named.sessionIds);
  if (nowHeld.some((row) => !named_.has(row.sessionId))) {
    newer = true;
    console.warn(
      `[GRAINE] owed purge of community ${short}: seeds stored after the listing was asked - left alone`
    );
  }
  const dropped = await storage.deleteGraineSessions(named.sessionIds);
  const unnameable = named.rowCount > named.sessionIds.length;
  if (unnameable) {
    console.warn(
      `[GRAINE] owed purge of community ${short}: ${named.rowCount - named.sessionIds.length} seed row(s) no key opens cannot be named - kept`
    );
  }
  if (newer) return { complete: false };
  forgetWorkspaceGraineState(workspaceId, named.sessionIds, named.channelIds);
  forgetWorkspaceRepairState(workspaceId, named.sessionIds);
  await Promise.all(
    named.channelIds.map((channelId) => forgetGraineChannelMirror(channelId, userId))
  );
  console.info(
    `[GRAINE] community ${short} forgotten from its snapshot - ${dropped} seed(s), ${named.channelIds.length} channel(s) unmirrored`
  );
  return { complete: !unnameable };
}
