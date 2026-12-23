/**
 * THE MIRRORED HEAL (sealed-names, the step between E2 and E3): seals the community state that
 * ALREADY exists, so a community nobody renames still has a record when the server stops serving the
 * plaintext (E3) and stops holding it (E4).
 *
 * Why it is its own, explicit step (protocol section 6): the writer of E1b seals only what a holder
 * changes on purpose (`authored`). Sealing "whatever plaintext the server serves" makes the holder
 * SIGN a name the server could have changed, so the record is labelled `mirrored`, an `authored`
 * record always outranks it (the server refuses a mirrored one over it), and it runs ONLY when a
 * permission holder asks (the admin panel's button), never from a boot, a listing or a timer.
 *
 * Rules, each pinned by `stateHeal.test.ts`:
 *  - LEADER TAB ONLY: a seal mints and distributes with the leader's MLS state, and parallel tabs
 *    would multiply the queue rows of every seed (about 100 KB per record on a 199-seat group).
 *  - SEQUENTIAL: one record at a time, the next only after the previous ended.
 *  - ONLY WHAT THE LIST ANSWER REPORTS MISSING: a scope with a current record is never touched, so a
 *    community with no record gets exactly one per scope, however often the step is run.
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
import { stateChannelIdOf, type StateScope } from './stateScope';
import { writeStateRecord, type StateWriteOutcome, type StateWriteRequest } from './stateWriter';

/** What the heal needs from outside; the default wiring is {@link defaultStateHealDeps}. */
export interface StateHealDeps {
  api: {
    getStateRecords(workspaceId: string): Promise<StateRecordsAnswer>;
    getWorkspaceDetailById(workspaceId: string): Promise<WorkspaceDetailDto>;
  };
  write: (request: StateWriteRequest) => Promise<StateWriteOutcome>;
  isLeader: () => boolean;
}

function defaultStateHealDeps(): StateHealDeps {
  return {
    api: channelService,
    write: (request) => writeStateRecord(request),
    isLeader: () => mlsGestureHost().runsHere(),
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

const holdsRecord = (answer: StateRecordsAnswer, scope: StateScope): boolean =>
  answer.records.some((r) =>
    scope.kind === 'salon'
      ? r.kind === 'salon' && r.channelId?.toLowerCase() === scope.channelId
      : r.kind === scope.kind
  );

/**
 * The scopes the list answer reports WITHOUT a current record, in a fixed order (the community, the
 * roles, then each salon by id): what the heal may seal, and nothing else. Pure.
 */
export function missingStateScopes(workspaceId: string, answer: StateRecordsAnswer): StateScope[] {
  const id = workspaceId.toLowerCase();
  const scopes: StateScope[] = [
    { kind: 'community', workspaceId: id },
    { kind: 'roles', workspaceId: id },
    ...Object.keys(answer.plainRevs?.salons ?? {})
      .map((c) => c.toLowerCase())
      .sort()
      .map((channelId): StateScope => ({ kind: 'salon', channelId })),
  ];
  return scopes.filter((scope) => !holdsRecord(answer, scope));
}

/** The plaintext revision the answer reports for a scope, or null when it reports none. */
function revisionOf(answer: StateRecordsAnswer, scope: StateScope): number | null {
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
  scope: StateScope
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

/**
 * Read-only: how many scopes of this community have no record, and whether the server accepts a
 * write at all. What the admin panel asks to decide whether to offer the step. Never throws: a read
 * that fails answers "nothing to offer" and is logged.
 */
export async function planStateHeal(
  workspaceId: string,
  deps: Pick<StateHealDeps, 'api'> = defaultStateHealDeps()
): Promise<{ writerEnabled: boolean; missing: number }> {
  console.debug(`[STATE_HEAL] plan for ${workspaceId.slice(0, 8)}`);
  try {
    const answer = await deps.api.getStateRecords(workspaceId);
    const missing = answer.writerEnabled ? missingStateScopes(workspaceId, answer).length : 0;
    console.debug(
      `[STATE_HEAL] plan ${workspaceId.slice(0, 8)}: writer ${answer.writerEnabled ? 'on' : 'off'}, ${missing} missing`
    );
    return { writerEnabled: answer.writerEnabled, missing };
  } catch (e) {
    console.warn(
      `[STATE_HEAL] the plan of ${workspaceId.slice(0, 8)} could not be read: ${String(e)}`
    );
    return { writerEnabled: false, missing: 0 };
  }
}

const flights = new Map<string, Promise<StateHealReport>>();

/**
 * Seals, as `mirrored`, every scope of the community the list answer reports without a record.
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
  console.info(`[STATE_HEAL] ${workspaceId.slice(0, 8)}: explicit heal started`);
  if (!deps.isLeader()) {
    console.info('[STATE_HEAL] this tab is not the leader: nothing is sealed from here');
    return { ...EMPTY_REPORT, stoppedBecause: 'not-leader' };
  }
  const before = await deps.api.getStateRecords(workspaceId);
  if (!before.writerEnabled) {
    console.info('[STATE_HEAL] the server writer switch is off: nothing is sealed');
    return { ...EMPTY_REPORT, stoppedBecause: 'writer-off' };
  }
  const missing = missingStateScopes(workspaceId, before);
  console.info(
    `[STATE_HEAL] ${workspaceId.slice(0, 8)}: ${missing.length} scope(s) without a record`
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
    if (revisionOf(after, scope) !== rev || holdsRecord(after, scope)) {
      console.info(`[STATE_HEAL] ${label}: it moved while being read, left for a later run`);
      report.skipped++;
      continue;
    }
    // SEQUENTIAL: the next scope starts only when this write ended.
    const outcome = await deps.write({
      workspaceId,
      scope,
      content,
      basedOnPlainRev: rev,
      origin: 'mirrored',
    });
    console.info(`[STATE_HEAL] ${label} (${stateChannelIdOf(scope).slice(0, 24)}): ${outcome}`);
    if (outcome === 'confirmed' || outcome === 'won-by-a-lost-response') {
      report.sealed++;
    } else if (
      outcome === 'not-leader' ||
      outcome === 'writer-off' ||
      outcome === 'key-group-unavailable' ||
      outcome === 'retry-later'
    ) {
      // None of these changes on the next scope: stop, and let a later explicit run resume.
      console.warn(`[STATE_HEAL] stopped at ${label}: ${outcome}`);
      report.stoppedBecause = outcome;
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
