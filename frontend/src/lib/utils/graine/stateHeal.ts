/**
 * THE MIRRORED HEAL (sealed-names, the step between E2 and E3): seals the community state that
 * ALREADY exists, so a community nobody renames still has a record when the server stops serving the
 * plaintext (E3) and stops holding it (E4).
 *
 * Why it is its own step (protocol section 6): the writer of E1b seals only what a holder changes on
 * purpose (`authored`). Sealing "whatever plaintext the server serves" makes the holder SIGN a name
 * the server could have changed, so the record is labelled `mirrored` and an `authored` record
 * always outranks it (the server refuses a mirrored one over it). IT IS AUTOMATIC (owner, 2026-12-23:
 * nothing for an administrator to understand or tap): {@link autoHealCommunityState} runs it ONCE per
 * community per signed-in account per app session, from the listing of a community the viewer
 * MANAGES, logged at every step; never from a timer.
 *
 * Rules, each pinned by `stateHeal.test.ts`:
 *  - LEADER TAB ONLY: a seal mints and distributes with the leader's MLS state, and parallel tabs
 *    would multiply the queue rows of every seed (about 100 KB per record on a 199-seat group).
 *  - SEQUENTIAL: one record at a time, the next only after the previous ended.
 *  - ONLY WHAT THE LIST ANSWER REPORTS MISSING OR BEHIND: a scope with no record, or whose record
 *    is behind the plaintext revision (an old client renamed after it). A record current against the
 *    plaintext is never touched, so a community gets exactly one per scope, however often the step is run.
 *  - EACH RECORD IS SEALED AGAINST THE REVISION THE PLAINTEXT HAD WHEN IT WAS READ: the plaintext
 *    read is bracketed by two reads of the revisions, and a scope whose revision moved between them
 *    (or that got a record meanwhile) is skipped, so a name is never sealed under a revision that
 *    names another text. The server re-checks at the confirm (`sealed_state_plain_moved`).
 *  - ONE FLIGHT per community on this device.
 *
 * Protocol: `docs/wiki/protocols/sealed-names-slice-e1-protocol.md` section 6, and the heal page
 * `sealed-names-mirrored-heal.md`.
 */

import { mlsGestureHost } from '$lib/mls-client/mlsGestureHost';
import {
  channelService,
  type StateRecordsAnswer,
  type WorkspaceDetailDto,
} from '$lib/services/ChannelService';
import { isGraineReady, requireGraineRuntime } from './runtime';
import {
  openedFromAnswer,
  signedRevisionOf,
  emptyScopeIsHonest,
  tombstoneCounterOf,
  type OpenedCommunityState,
} from './stateReader';
import { notedStateNote } from './stateSeedNotes';
import { pendingStateIntents } from './stateIntentJournal';
import { stateChannelIdOf, type NameStateScope } from './stateScope';
import {
  setStateIntentEndedListener,
  writeStateRecord,
  type StateWriteOutcome,
  type StateWriteRequest,
} from './stateWriter';

/** What the heal needs from outside; the default wiring is {@link defaultStateHealDeps}. */
export interface StateHealDeps {
  api: {
    getStateRecords(workspaceId: string): Promise<StateRecordsAnswer>;
    getWorkspaceDetailById(workspaceId: string): Promise<WorkspaceDetailDto>;
  };
  write: (request: StateWriteRequest) => Promise<StateWriteOutcome>;
  /**
   * The records this device OPENED (signature checked): "behind the plaintext" is decided from the
   * `basedOnPlainRev` they SIGNED, never from the unsigned column the server serves. Opened out of
   * the SAME answer the heal decides on (no second fetch).
   */
  readOpened: (
    workspaceId: string,
    answer: StateRecordsAnswer
  ) => Promise<OpenedCommunityState | null>;
  /** The counter this account noted for the scope when it opened a record (0 when none): an omitted row is then an accusation. */
  notedCounter: (userId: string, workspaceId: string, scope: NameStateScope) => number;
  isLeader: () => boolean;
  /** The signed-in account, or null when none: read again before each write (an account switch ends the run). */
  currentUser: () => string | null;
}

function defaultStateHealDeps(): StateHealDeps {
  return {
    api: channelService,
    write: (request) => writeStateRecord(request),
    readOpened: (workspaceId, answer) => openedFromAnswer(workspaceId, answer),
    notedCounter: (userId, workspaceId, scope) =>
      notedStateNote(userId, workspaceId, stateChannelIdOf(scope))?.counter ?? 0,
    isLeader: () => mlsGestureHost().runsHere(),
    currentUser: () => (isGraineReady() ? requireGraineRuntime('read the account').userId : null),
  };
}

/** The result of one run of the heal, for the screen and the log. */
export interface StateHealReport {
  /** Scopes the list answer reported without a record when the run started. */
  missing: number;
  /** Records written (`confirmed`, or a lost response that turned out to be this write's own). */
  sealed: number;
  /** Scopes left for a later run (a revision moved, a record appeared meanwhile, a refusal). */
  skipped: number;
  /** Why the run stopped before the end, or null when it walked every missing scope. */
  stoppedBecause: 'not-leader' | 'writer-off' | 'key-group-unavailable' | 'retry-later' | null;
}

const EMPTY_REPORT: StateHealReport = {
  missing: 0,
  sealed: 0,
  skipped: 0,
  stoppedBecause: null,
};

const recordOf = (answer: StateRecordsAnswer, scope: NameStateScope) =>
  answer.records.find((r) =>
    scope.kind === 'salon'
      ? r.kind === 'salon' && r.channelId?.toLowerCase() === scope.channelId
      : r.kind === scope.kind
  );

/**
 * Whether the heal may seal a scope: it has NO record, or its record is BEHIND the plaintext: the
 * `basedOnPlainRev` the record SIGNED (read from the opened body, never from the unsigned column the
 * server serves, which a server could lower to trigger a re-seal) is under the scope's current
 * revision (an old client or a stale tab renamed the plaintext after it; owner, 2026-12-30). A record
 * current against the plaintext is never touched, and a record this device did not open (so whose
 * signed revision it cannot compare) is left alone. The server decides again in its insert and at
 * the confirm.
 */
function needsHeal(
  answer: StateRecordsAnswer,
  opened: OpenedCommunityState | null,
  scope: NameStateScope
): boolean {
  if (!recordOf(answer, scope)) return true;
  const rev = revisionOf(answer, scope);
  const signed = signedRevisionOf(opened, scope);
  return rev !== null && signed !== null && signed < rev;
}

/**
 * The scopes the heal may seal, in a fixed order (the community, the roles, then each salon by id):
 * those the list answer reports WITHOUT a record, or with a record behind the plaintext, and nothing
 * else. Pure.
 */
export function healCandidateScopes(
  workspaceId: string,
  answer: StateRecordsAnswer,
  opened: OpenedCommunityState | null,
  notedCounter: (scope: NameStateScope) => number = () => 0,
  userId = ''
): NameStateScope[] {
  const id = workspaceId.toLowerCase();
  const scopes: NameStateScope[] = [
    { kind: 'community', workspaceId: id },
    { kind: 'roles', workspaceId: id },
    ...Object.keys(answer.plainRevs?.salons ?? {})
      .map((c) => c.toLowerCase())
      .sort()
      .map((channelId): NameStateScope => ({ kind: 'salon', channelId })),
  ];
  return scopes.filter((scope) => {
    if (!needsHeal(answer, opened, scope)) return false;
    if (
      !recordOf(answer, scope) &&
      !emptyScopeIsHonest(tombstoneCounterOf(answer, scope), notedCounter(scope))
    ) {
      // NOTHING IS SERVED, NOT EVEN A TOMBSTONE, FOR A SCOPE THIS DEVICE ONCE OPENED: sealing the
      // plaintext now would put the server's chosen word over a record it hides. Skipped, accused
      // once per session and scope. A served tombstone not below the noted counter is an honestly erased scope and heals; one below it is a provable lie.
      accuseOmittedRow(userId, id, scope);
      return false;
    }
    return true;
  });
}

const accused = new Set<string>();

/** Accuses an omitted row once per app session and scope (a listing repeats it, the log must not). */
function accuseOmittedRow(userId: string, workspaceId: string, scope: NameStateScope): void {
  const key = `${userId}|${workspaceId}|${stateChannelIdOf(scope)}`;
  if (accused.has(key)) return;
  accused.add(key);
  console.error(
    `[STATE_HEAL] ACCUSATION: ${stateChannelIdOf(scope).slice(0, 24)} of ${workspaceId.slice(0, 8)}: no record is served but this device opened one before, left alone`
  );
}

/** The plaintext revision the answer reports for a scope, or null when it reports none. */
function revisionOf(answer: StateRecordsAnswer, scope: NameStateScope): number | null {
  const revs = answer.plainRevs;
  if (!revs) return null;
  const value =
    scope.kind === 'community'
      ? revs.community
      : scope.kind === 'roles'
        ? revs.roles
        : Object.entries(revs.salons ?? {}).find(
            ([id]) => id.toLowerCase() === scope.channelId
          )?.[1];
  return typeof value === 'number' ? value : null;
}

/** The content the server serves for a scope, from ONE detail read, or null when it serves none. */
function plaintextOf(
  detail: WorkspaceDetailDto,
  scope: NameStateScope
): StateWriteRequest['content'] | null {
  if (scope.kind === 'community') {
    const { name, slug } = detail.workspace ?? ({} as Partial<WorkspaceDetailDto['workspace']>);
    return typeof name === 'string' && typeof slug === 'string'
      ? { kind: 'community', name, slug }
      : null;
  }
  if (scope.kind === 'roles') {
    // The labels the community CHOSE: a role with no label of its own is the localized default and
    // has nothing to seal (the same selection as the label write's answer, `labels`).
    const labels: Record<string, string> = {};
    for (const role of detail.roles ?? []) {
      if (role.displayLabel) labels[role.id] = role.displayLabel;
    }
    return { kind: 'roles', labels };
  }
  const salon = (detail.channels ?? []).find(
    (c) => (c.id ?? c._id ?? '').toLowerCase() === scope.channelId
  );
  return salon && typeof salon.name === 'string' ? { kind: 'salon', name: salon.name } : null;
}

const flights = new Map<string, Promise<StateHealReport>>();

/**
 * Seals, as `mirrored`, every scope of the community the list answer reports without a record or behind the plaintext.
 * SINGLE-FLIGHT per community (a second call joins the running one). Resolves with what happened,
 * never rejects: every branch is logged.
 */
export function healCommunityState(
  workspaceId: string,
  deps: StateHealDeps = defaultStateHealDeps()
): Promise<StateHealReport> {
  const key = workspaceId.toLowerCase();
  const running = flights.get(key);
  if (running) {
    console.info(`[STATE_HEAL] ${key.slice(0, 8)}: a heal is already running here, joined`);
    return running;
  }
  const run = healOnce(key, deps)
    .catch((e): StateHealReport => {
      console.error(`[STATE_HEAL] ${key.slice(0, 8)}: the heal failed: ${String(e)}`);
      return { ...EMPTY_REPORT, stoppedBecause: 'retry-later' };
    })
    .finally(() => {
      if (flights.get(key) === run) flights.delete(key);
    });
  flights.set(key, run);
  return run;
}

async function healOnce(workspaceId: string, deps: StateHealDeps): Promise<StateHealReport> {
  console.info(`[STATE_HEAL] ${workspaceId.slice(0, 8)}: heal started`);
  if (!deps.isLeader()) {
    console.info('[STATE_HEAL] this tab is not the leader: nothing is sealed from here');
    return { ...EMPTY_REPORT, stoppedBecause: 'not-leader' };
  }
  // THE ACCOUNT IS CAPTURED ONCE: every write below resolves the writer's runtime on its own, so a
  // switch of account in the middle of the run would otherwise sign the next scope as the OTHER user.
  const user = deps.currentUser();
  if (user === null) {
    console.info('[STATE_HEAL] no signed-in account: nothing is sealed');
    return { ...EMPTY_REPORT, stoppedBecause: 'retry-later' };
  }
  const before = await deps.api.getStateRecords(workspaceId);
  if (!before.writerEnabled) {
    console.info('[STATE_HEAL] the server writer switch is off: nothing is sealed');
    return { ...EMPTY_REPORT, stoppedBecause: 'writer-off' };
  }
  const opened = await deps.readOpened(workspaceId, before);
  const missing = healCandidateScopes(
    workspaceId,
    before,
    opened,
    (scope) => deps.notedCounter(user, workspaceId, scope),
    user
  );
  console.info(
    `[STATE_HEAL] ${workspaceId.slice(0, 8)}: ${missing.length} scope(s) without a record or behind the plaintext`
  );
  const report: StateHealReport = { ...EMPTY_REPORT, missing: missing.length };
  if (missing.length === 0) return report;

  // The plaintext, bracketed by two reads of the revisions: a scope is sealed only if its revision
  // did not move between them and no record appeared meanwhile.
  const detail = await deps.api.getWorkspaceDetailById(workspaceId);
  const after = await deps.api.getStateRecords(workspaceId);

  for (const scope of missing) {
    const label = `${scope.kind}${scope.kind === 'salon' ? `:${scope.channelId.slice(0, 8)}` : ''}`;
    const rev = revisionOf(before, scope);
    const content = plaintextOf(detail, scope);
    if (rev === null || content === null) {
      console.warn(`[STATE_HEAL] ${label}: the server serves no readable plaintext, skipped`);
      report.skipped++;
      continue;
    }
    if (
      revisionOf(after, scope) !== rev ||
      recordOf(after, scope)?.sessionId !== recordOf(before, scope)?.sessionId ||
      !needsHeal(after, opened, scope)
    ) {
      console.info(`[STATE_HEAL] ${label}: it moved while being read, left for a later run`);
      report.skipped++;
      continue;
    }
    if (deps.currentUser() !== user) {
      console.error(
        `[STATE_HEAL] ACCUSATION: the signed-in account changed during the heal of ${workspaceId.slice(0, 8)}: stopped, nothing more is signed`
      );
      report.stoppedBecause = 'retry-later';
      report.skipped = missing.length - report.sealed;
      return report;
    }
    // SEQUENTIAL: the next scope starts only when this write ended.
    const outcome = await deps.write({
      workspaceId,
      scope,
      content,
      basedOnPlainRev: rev,
      origin: 'mirrored',
      expectedUserId: user,
    });
    console.info(`[STATE_HEAL] ${label} (${stateChannelIdOf(scope).slice(0, 24)}): ${outcome}`);
    if (outcome === 'confirmed' || outcome === 'won-by-a-lost-response') {
      report.sealed++;
    } else if (
      outcome === 'not-leader' ||
      outcome === 'writer-off' ||
      outcome === 'key-group-unavailable' ||
      outcome === 'retry-later' ||
      outcome === 'earlier-unended'
    ) {
      // None of these changes on the next scope: stop, and the next listing of the community retries.
      console.warn(`[STATE_HEAL] stopped at ${label}: ${outcome}`);
      report.stoppedBecause = outcome === 'earlier-unended' ? 'retry-later' : outcome;
      report.skipped = missing.length - report.sealed;
      return report;
    } else {
      report.skipped++;
    }
  }
  console.info(
    `[STATE_HEAL] ${workspaceId.slice(0, 8)}: done, ${report.sealed} sealed, ${report.skipped} skipped`
  );
  return report;
}

/** Communities this account already walked this app session, by `userId|workspaceId`. */
const walked = new Set<string>();
/** Communities a listing found the viewer manages, by `userId|workspaceId`, waiting for the walk to settle. */
const queued = new Set<string>();
let drainRunning = false;
let drainPromise: Promise<void> = Promise.resolve();

// A write the resume of the journal ENDED frees its community for the next listing: the walk mark was
// kept only so the resume could own that retry, and the community's other scopes still need a walk.
setStateIntentEndedListener((userId, workspaceId) => {
  if (walked.delete(`${userId}|${workspaceId.toLowerCase()}`)) {
    console.info(
      `[STATE_HEAL] ${workspaceId.slice(0, 8)}: the resume ended its write, the next listing walks the community again`
    );
  }
});

/**
 * Says a community the viewer MANAGES was listed; the heal starts when {@link drainAutoHeals} runs.
 * The entry belongs to the CURRENT account: entries of another account are dropped here (a sign-out
 * does not need to clear anything), and the drain refuses one that is not current any more.
 */
export function queueAutoHeal(workspaceId: string): void {
  if (!isGraineReady()) {
    console.debug('[STATE_HEAL] no Graine runtime: the community is not queued');
    return;
  }
  const userId = requireGraineRuntime('queue the sealed state heal').userId;
  for (const entry of queued) {
    if (!entry.startsWith(`${userId}|`)) {
      console.warn('[STATE_HEAL] a queued community of another account is dropped');
      queued.delete(entry);
    }
  }
  queued.add(`${userId}|${workspaceId.toLowerCase()}`);
}

/**
 * Runs the queued communities ONE AFTER THE OTHER, device-wide: a single flight however many
 * communities the boot walk listed, started by the caller once the walk has settled so that no heal
 * competes with the boot reads. The loop re-reads the queue and clears its own flag in the SAME
 * synchronous step, so a community queued while it runs is taken by it, and one queued after it
 * ended starts a new flight instead of joining a finished one. Never throws.
 */
export function drainAutoHeals(deps?: StateHealDeps): Promise<void> {
  if (drainRunning) return drainPromise;
  drainRunning = true;
  drainPromise = (async () => {
    for (;;) {
      const entry = queued.values().next().value as string | undefined;
      if (entry === undefined) {
        drainRunning = false;
        return;
      }
      queued.delete(entry);
      const sep = entry.lastIndexOf('|');
      const userId = entry.slice(0, sep);
      const workspaceId = entry.slice(sep + 1);
      const current = isGraineReady() ? requireGraineRuntime('drain the heal').userId : null;
      if (current !== userId) {
        console.error(
          `[STATE_HEAL] ACCUSATION: ${workspaceId.slice(0, 8)} was queued by another account than the current one: skipped`
        );
        continue;
      }
      try {
        await autoHealCommunityState(workspaceId, deps);
      } catch (e) {
        console.error(
          `[STATE_HEAL] the automatic heal of ${workspaceId.slice(0, 8)} failed: ${String(e)}`
        );
      }
    }
  })();
  return drainPromise;
}

/**
 * THE AUTOMATIC STEP for one community the viewer manages. Runs {@link healCommunityState} ONCE per
 * account and community per app session; the durable guard is the server's own answer (a scope with a
 * record is never reported missing), so a restart that runs it again finds nothing to do and costs
 * one read. A run that STOPPED is forgotten so the next listing tries again (one read when the
 * server switch is still off, which also lets the switch flip at a rollout take effect without a
 * restart) - EXCEPT while the writer holds an unended intent for the community: `resumeStateWrites`
 * owns that retry, and a second walk would only race it. Never throws.
 */
export async function autoHealCommunityState(
  workspaceId: string,
  deps: StateHealDeps = defaultStateHealDeps()
): Promise<StateHealReport | null> {
  if (!isGraineReady()) {
    console.debug(
      '[STATE_HEAL] no Graine runtime yet: the automatic heal waits for the next listing'
    );
    return null;
  }
  const userId = requireGraineRuntime('heal the sealed state').userId;
  const key = `${userId}|${workspaceId.toLowerCase()}`;
  if (walked.has(key)) return null;
  walked.add(key);
  const report = await healCommunityState(workspaceId, deps);
  if (report.stoppedBecause) {
    const owned = pendingStateIntents(userId).some(
      // A nickname intent is the nickname writer's, never the names heal's retry to wait for.
      (i) =>
        i.workspaceId.toLowerCase() === workspaceId.toLowerCase() && i.intent.kind !== 'nickname'
    );
    if (owned) {
      console.info(
        `[STATE_HEAL] ${workspaceId.slice(0, 8)}: stopped (${report.stoppedBecause}) with an unended write: the resume owns the retry`
      );
    } else {
      walked.delete(key);
    }
  }
  return report;
}
