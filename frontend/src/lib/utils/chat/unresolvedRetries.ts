// ---------------------------------------------------------------------------
// Durable retry counters for the two MLS recovery states that are retried for ever with no exit
// (audit items R-E9 and R-E11, backlog "MLS commits: hand-off gate, settlement, typed refusals and
// the audit items").
//
//   - `peer-unresolved` (R-E9): discovery met a server group it could not draw - a direct
//     conversation whose peer the name and the roster do not give, or a "self" group the tree does not
//     confirm - and skipped it, to ask again at the next sweep.
//   - `seat-unreadable` (R-E11): the server answered the recovery's question about THIS device's seat
//     with a pending row that lacks the facts every deployed server writes, so the pass was skipped.
//
// WHAT ENDS EACH (decided 2026-12-29). `peer-unresolved` ends on the group's roster read twice, with
// a document load between, as this account alone ({@link noteNoPeerAnswer}); the group is then drawn
// as a group. ONLY THAT ROSTER ANSWER COUNTS: the decision said "any status below 500", and the lead
// narrowed it on 2027-01-02, because an expired token or an edge page is a status that says nothing
// about the roster. `seat-unreadable` ends on nothing but the server answering: it
// is a server anomaly, and its counter is the alarm.
//
// WHAT A COUNTER IS HERE, AND WHAT IT IS NOT. It is EVIDENCE that a retry has not ended, kept in
// `localStorage` beside `notReadyRegistry.ts` so it survives a reload and a process kill - a counter
// in memory restarts at zero with every cold start and could never name a group that has been stuck for
// a week. NOTHING TERMINATES ON THE COUNT: a clock or a count is not a proof (CLAUDE.md, idempotence
// comes from durable state, termination from a proof). It is ONLY reported: an accusing line when it
// crosses a rung of a fixed ladder, carrying the count and the state, so a stuck group is found in a
// log read and not by hand a day late.
//
// IT COUNTS ONLY PASSES THE SERVER ANSWERED. A pass that failed on the transport (an offline phone at
// the watchdog's cadence) is not a dead end and is never counted: a column is only evidence for the
// question it was written to answer.
// ---------------------------------------------------------------------------

import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/** The two dead-end-shaped states a pass can end in. */
export type UnresolvedKind = 'peer-unresolved' | 'seat-unreadable';

/**
 * The counts at which the accusing line is said: the tenth pass, then every power of ten. A fixed
 * ladder, so the number of lines a stuck group can ever cost is bounded by the logarithm of its age.
 */
export const UNRESOLVED_REPORT_RUNGS: readonly number[] = [10, 100, 1_000, 10_000, 100_000];

/**
 * This document's identity (a page, a webview, a worker). A second read inside one document may be the
 * same transient answer, so it proves nothing more. It promises no independence in time: two tabs at
 * once, or a reload a second later, are two identities. That is acceptable because the row drawn on
 * the proof stays promotable to a direct conversation.
 */
const SESSION_STAMP = crypto.randomUUID();

/** Where the session of the first answer naming no peer is kept; parsed by the prune like a count. */
function proofKey(userId: string, groupId: string): string {
  return ACCOUNT_KEY.unresolvedPasses(userId, `peer-unresolved-session:${groupId}`);
}

function key(userId: string, groupId: string, kind: UnresolvedKind): string {
  return ACCOUNT_KEY.unresolvedPasses(userId, `${kind}:${groupId}`);
}

/** The count read from storage; a value an older build or a crash left unreadable counts as zero, said once. */
function readCount(k: string): number {
  const raw = localStorage.getItem(k);
  if (raw === null) return 0;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 0) return n;
  console.warn(
    `[RETRIES] ${k.slice(0, 40)}... holds an unreadable count (${raw.slice(0, 20)}) - restarting it at zero`
  );
  return 0;
}

/**
 * Records that one more pass ended with `groupId` in `kind`, and returns the new count (`0` when the
 * storage is unavailable: the pass is then not counted, and says so).
 *
 * At a rung of {@link UNRESOLVED_REPORT_RUNGS} it says, at ERROR, that the retry has not ended. The line
 * names the group by a prefix and the kind, never a user id.
 */
export function noteUnresolvedPass(userId: string, groupId: string, kind: UnresolvedKind): number {
  if (typeof localStorage === 'undefined') return 0;
  const k = key(userId, groupId, kind);
  try {
    const count = readCount(k) + 1;
    localStorage.setItem(k, String(count));
    if (UNRESOLVED_REPORT_RUNGS.includes(count)) {
      console.error(
        `[RETRIES] ${groupId.slice(0, 8)}... has ended ${count} passes in "${kind}" without resolving - a retry with no exit. Nothing ends it by itself: this is a stuck group, not a slow one.`
      );
    }
    return count;
  } catch (e) {
    console.warn(
      `[RETRIES] the "${kind}" pass for ${groupId.slice(0, 8)}... was not counted: ${String(e).slice(0, 120)}`
    );
    return 0;
  }
}

/**
 * Records that the API returned the roster of `groupId` holding this account alone, and says whether
 * that is now PROVEN: another document recorded the same read and nothing cleared it since
 * ({@link clearUnresolvedPasses} does, on any other outcome of a pass).
 *
 * The caller calls this for that answer only, never for a refusal or an unanswered read. False when the storage is
 * unavailable: nothing was proven.
 */
export function noteNoPeerAnswer(userId: string, groupId: string): boolean {
  if (typeof localStorage === 'undefined') return false;
  const k = proofKey(userId, groupId);
  try {
    const first = localStorage.getItem(k);
    if (first === null) {
      localStorage.setItem(k, SESSION_STAMP);
      console.info(
        `[RETRIES] ${groupId.slice(0, 8)}... roster read as this account alone - believed once it reads the same after a document load`
      );
      return false;
    }
    return first !== SESSION_STAMP;
  } catch (e) {
    console.warn(
      `[RETRIES] the no-peer answer of ${groupId.slice(0, 8)}... was not recorded: ${String(e).slice(0, 120)}`
    );
    return false;
  }
}

/** How many passes in a row ended with `groupId` in `kind` (zero when none, or when storage is unavailable). */
export function readUnresolvedPasses(
  userId: string,
  groupId: string,
  kind: UnresolvedKind
): number {
  if (typeof localStorage === 'undefined') return 0;
  try {
    return readCount(key(userId, groupId, kind));
  } catch (e) {
    console.warn(
      `[RETRIES] the "${kind}" count of ${groupId.slice(0, 8)}... was not read: ${String(e).slice(0, 120)}`
    );
    return 0;
  }
}

/**
 * Ends the count of `groupId` in `kind`: the state resolved. Says so, once, when a count of at least
 * one rung was standing - a stuck group that got out is as worth a line as one that stayed.
 */
export function clearUnresolvedPasses(userId: string, groupId: string, kind: UnresolvedKind): void {
  if (typeof localStorage === 'undefined') return;
  const k = key(userId, groupId, kind);
  try {
    if (kind === 'peer-unresolved') localStorage.removeItem(proofKey(userId, groupId));
    const count = readCount(k);
    if (count === 0 && localStorage.getItem(k) === null) return;
    localStorage.removeItem(k);
    if (count >= UNRESOLVED_REPORT_RUNGS[0]!) {
      console.warn(`[RETRIES] ${groupId.slice(0, 8)}... left "${kind}" after ${count} passes`);
    }
  } catch (e) {
    console.warn(
      `[RETRIES] the "${kind}" count of ${groupId.slice(0, 8)}... was not cleared: ${String(e).slice(0, 120)}`
    );
  }
}

/**
 * Drops every count of `userId` for a group that is not in `liveGroupIds`: a group that left the
 * server's list while it was unresolved would otherwise keep its key for the life of the install.
 * Returns how many keys went.
 */
export function pruneUnresolvedPasses(userId: string, liveGroupIds: ReadonlySet<string>): number {
  if (typeof localStorage === 'undefined') return 0;
  const prefix = ACCOUNT_KEY.unresolvedPasses(userId, '');
  const doomed: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k === null || !k.startsWith(prefix)) continue;
      const rest = k.slice(prefix.length);
      const groupId = rest.slice(rest.indexOf(':') + 1);
      if (!liveGroupIds.has(groupId)) doomed.push(k);
    }
    for (const k of doomed) localStorage.removeItem(k);
  } catch (e) {
    console.warn(
      `[RETRIES] pruning the counts of departed groups failed: ${String(e).slice(0, 120)}`
    );
    return 0;
  }
  if (doomed.length > 0) {
    console.info(
      `[RETRIES] ${doomed.length} count(s) of groups no longer on the server's list dropped`
    );
  }
  return doomed.length;
}
