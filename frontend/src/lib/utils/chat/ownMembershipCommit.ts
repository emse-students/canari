/**
 * Marks the span in which THIS client owes a group a membership commit that is not accepted yet, so
 * a call signal is never sealed behind it.
 *
 * ## The defect this deletes
 *
 * `epochSendBarrier` orders a send against a commit from the moment the commit holds the MLS mutex.
 * An invitation spends seconds BEFORE that (device reads, KeyPackages, the premise checks), and in
 * those seconds the member list already shows the invitee as joining. A call dialled by the same
 * client in that window sealed its `group_call` invite at the OLD epoch: the invitee was not a
 * member there, so the frame was never theirs to open (dev, 2026-12-10: 8 rings of 16 dialled right
 * after the dialog closed, 14 of 14 once the commit was published).
 *
 * ## Why a hold and not a delay
 *
 * The call waits for an EVENT - the invitation's end, however it ends - never for a clock. The hold
 * is raised by the gesture and lowered in a `finally`, so it cannot outlive the invitation.
 *
 * Only a call setup waits on it ({@link untilOwnMembershipCommitSettled}): an ordinary message
 * sealed at the old epoch is correct (the newcomer reads nothing from before their admission), and a
 * hangup must never wait for anything.
 */

/** Holds per group, counted: two invitations into one group may overlap. */
const holds = new Map<string, Set<Promise<void>>>();

/** The resolver of every open hold, so a test reset can wake the waiters parked on them. */
const releases = new Set<() => void>();

/**
 * Raises a hold on `groupId` for one membership gesture and returns the function that lowers it
 * (idempotent). The caller lowers it in a `finally`.
 */
export function holdOwnMembershipCommit(groupId: string): () => void {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  releases.add(release);
  const set = holds.get(groupId) ?? new Set<Promise<void>>();
  holds.set(groupId, set);
  set.add(hold);
  console.debug(
    `[MEMBERSHIP_HOLD] ${groupId.slice(0, 8)}... raised (${set.size} open) - a call signal waits for it`
  );
  return () => {
    if (!set.delete(hold)) return;
    if (set.size === 0 && holds.get(groupId) === set) holds.delete(groupId);
    releases.delete(release);
    console.debug(`[MEMBERSHIP_HOLD] ${groupId.slice(0, 8)}... lowered (${set.size} still open)`);
    release();
  };
}

/**
 * Resolves once no membership commit of this client is owed to `groupId`. Resolves at once when
 * none is. A hold raised while waiting is waited for too: the invitation that replaced it is the
 * same kind of commit.
 */
export async function untilOwnMembershipCommitSettled(groupId: string): Promise<void> {
  let waitedSince: number | null = null;
  for (;;) {
    const set = holds.get(groupId);
    if (!set || set.size === 0) break;
    if (waitedSince === null) {
      waitedSince = performance.now();
      console.info(
        `[MEMBERSHIP_HOLD] ${groupId.slice(0, 8)}... a call waits for this client's own membership commit before sealing its signal`
      );
    }
    await Promise.all(set);
  }
  if (waitedSince !== null) {
    console.info(
      `[MEMBERSHIP_HOLD] ${groupId.slice(0, 8)}... the call waited ${Math.round(performance.now() - waitedSince)} ms for the membership commit`
    );
  }
}

/** Drops every hold. Tests only. */
export function resetOwnMembershipCommitForTest(): void {
  holds.clear();
  // A waiter parked on a hold must not outlive the test that raised it: every pending hold resolves.
  for (const release of releases) release();
  releases.clear();
}
