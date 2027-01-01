/**
 * The WRITER of a sealed community state record (sealed-names, slice E1b).
 *
 * A record is ONE message of a fresh one-message Graine v2 session (`stateRecord.ts`). Distributing
 * the seed (an MLS frame) and recording the row (an HTTP call) are two operations in two services, so
 * the order and the journal are what make a record readable (design section 5, B2):
 *
 *  1. mint the seed and session id, endorse, seal, and PERSIST the intent (the journal) and the
 *     session (the sealed store: it carries the seed and the signing secret) BEFORE anything leaves;
 *  2. `PUT` the record as `pending` (the previous `current` row stays served);
 *  3. distribute the seed on the community key group;
 *  4. `POST confirm`: the server promotes it and deletes the previous row;
 *  5. drop the signing secret, note the session as the one this device reads the record from, delete
 *     the record's older state seeds (and their native mirror).
 *
 * No timer decides anything: an intent is resumed at every boot ({@link resumeStateWrites}) and at
 * the next write of the same record, from the durable state alone. A lost response is a WIN when the
 * row the server names is this write's own session.
 * A nickname is also KEPT as wanted (`wantedNicknames.ts`) until a record or an intent carries it.
 *
 * Only the LEADER tab writes (a seal mints and distributes with the leader's MLS state), and only
 * when the server's switch is on (`writerEnabled` of the records answer, read first: no client
 * learns that writing is off by being refused). A write is `origin: authored` unless the heal
 * (`stateHeal.ts`) asks for `mirrored`: that one is written ONLY over a record the server does not hold.
 *
 * Protocol: `docs/wiki/protocols/sealed-names-slice-e1-protocol.md`.
 */

import { newGraineSeed, newGraineSessionId } from '$lib/crypto/graine';
import type { IStorage, StoredGraineSession } from '$lib/db/types';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { workspaceScope, type DistributionScope } from '$lib/mls-client/distributionScope';
import { mlsGestureHost } from '$lib/mls-client/mlsGestureHost';
import { openHandedOver, sealForHandover } from '$lib/mls-client/frameFromAnyTab';
import type { DelegatedCommitExecutors } from '$lib/utils/chat/tabCommitDelegation';
import {
  ChannelApiError,
  StateRecordRefusal,
  STATE_COUNTER_STALE,
  STATE_NOT_PENDING,
  STATE_SUPERSEDED_PENDING,
  STATE_PLAIN_MOVED,
  NICKNAME_COUNTER_STALE,
  NICKNAME_NOT_PENDING,
  NICKNAME_PLAIN_MOVED,
  channelService,
  type NicknameRecordPutBody,
  type NicknameRecordsAnswer,
  type StateRecordKind,
  type StateRecordsAnswer,
} from '$lib/services/ChannelService';
import { fromBase64, toBase64 } from '$lib/utils/hex';
import { onAppForegroundChange } from '$lib/utils/appForeground';
import { endorseNewSession } from './endorseSession';
import { forgetGraineMirroredSessions } from './graineMirror';
import { requireGraineRuntime, cacheGraineSession, isGraineReady } from './runtime';
import { distributeGraineSeed, readDistributionEpoch, readKeyGroupRun } from './seedDistribution';
import { sealStateRecord, type StateRecordBody } from './stateRecord';
import {
  openedFromAnswer,
  signedRevisionOf,
  tombstoneCounterOf,
  emptyScopeIsHonest,
  type OpenedCommunityState,
} from './stateReader';
import {
  clearSessionDrop,
  endStateIntent,
  noteSessionDropFailure,
  pendingSessionDrops,
  pendingStateIntents,
  queueSessionDrop,
  saveStateIntent,
  stateIntentOf,
  type StateWriteIntent,
} from './stateIntentJournal';
import {
  dropWantedNickname,
  openWantedNickname,
  saveWantedNickname,
  wantedNicknamesOf,
  type WantedNickname,
} from './wantedNicknames';
import { stateChannelIdOf, stateScopeOf, type NameStateScope, type StateScope } from './stateScope';
import { noteOpenedStateSession, notedStateCounter } from './stateSeedNotes';

/** What a caller asks for: the record and its new content. `authored` unless the heal says `mirrored`. */
export interface StateWriteRequest {
  workspaceId: string;
  /** A name's record (community, roles, salon) or ONE member's nickname: two tables, one machinery. */
  scope: StateScope;
  content: StateRecordBody['content'];
  /**
   * The plaintext revision THIS write produced (the server's own answer to the plaintext write, read
   * atomically with it), or 0 for a creation. Never read afterwards from a separate GET: a concurrent
   * write would move it, and the sealed content would no longer be what that revision named.
   */
  basedOnPlainRev: number;
  /** Default `authored`. `mirrored` is the heal: the server's plaintext re-sealed, never over a record already held. */
  origin?: 'authored' | 'mirrored';
  /**
   * The account the caller decided for. The writer resolves its runtime later, inside its serialized
   * section: a different account there is refused (`refused`, logged), never signed as the other user.
   */
  expectedUserId?: string;
}

/** How a write ended, for the log and the tests. */
export type StateWriteOutcome =
  | 'confirmed'
  | 'already-sealed'
  | 'won-by-a-lost-response'
  | 'writer-off'
  | 'not-leader'
  | 'leader-unreachable'
  | 'leader-gone'
  | 'handover-failed'
  | 'key-group-unavailable'
  | 'lost'
  | 'refused'
  /** THIS write's own intent is kept for a retry (a transport failure, a journal that did not save). */
  | 'retry-later'
  /**
   * An EARLIER write of the same record is still unended, so this one was not started (nothing of it
   * was journaled): a caller that wants it sealed keeps it and seals it when that write ends.
   */
  | 'earlier-unended';

/** The four things a write needs from outside; the default wiring is {@link defaultStateWriterDeps}. */
export interface StateWriterDeps {
  userId: string;
  mls: IMlsService;
  storage: IStorage;
  deviceKey: () => string;
  api: {
    getStateRecords(workspaceId: string): Promise<StateRecordsAnswer>;
    putStateRecord: typeof channelService.putStateRecord;
    confirmStateRecord: typeof channelService.confirmStateRecord;
    /**
     * The nickname table's three calls (sealed nicknames, N2). Absent where a caller wires only the
     * names: a nickname write then ends `refused`, logged, never sent to the names' routes.
     */
    nicknames?: {
      getNicknameRecords(workspaceId: string): Promise<NicknameRecordsAnswer>;
      putNicknameRecord: typeof channelService.putNicknameRecord;
      confirmNicknameRecord: typeof channelService.confirmNicknameRecord;
    };
  };
  isLeader: () => boolean;
  /**
   * The records this device opened (signature checked): a mirrored write decides "behind the
   * plaintext" from the revision the held record SIGNED, never from the unsigned served column.
   */
  readOpened: (
    workspaceId: string,
    answer: StateRecordsAnswer
  ) => Promise<OpenedCommunityState | null>;
  /**
   * Hands the request to the leader tab and answers how its write ended. Absent where this tab
   * cannot hand over (the leader itself, a leader promoted in place before its reload): the write
   * then ends `not-leader`.
   */
  handOver?: (request: StateWriteRequest) => Promise<StateWriteOutcome>;
  now: () => number;
}

/** The deps from the installed Graine runtime. @throws when no session is wired. */
function defaultStateWriterDeps(): StateWriterDeps {
  const rt = requireGraineRuntime('write a sealed state record');
  return {
    userId: rt.userId,
    mls: rt.mlsService,
    storage: rt.storage,
    deviceKey: rt.deviceKey,
    api: {
      getStateRecords: (workspaceId) => channelService.getStateRecords(workspaceId),
      putStateRecord: (workspaceId, body) => channelService.putStateRecord(workspaceId, body),
      confirmStateRecord: (workspaceId, body) =>
        channelService.confirmStateRecord(workspaceId, body),
      nicknames: {
        getNicknameRecords: (workspaceId) => channelService.getNicknameRecords(workspaceId),
        putNicknameRecord: (workspaceId, body) =>
          channelService.putNicknameRecord(workspaceId, body),
        confirmNicknameRecord: (workspaceId, body) =>
          channelService.confirmNicknameRecord(workspaceId, body),
      },
    },
    isLeader: () => mlsGestureHost().runsHere(),
    readOpened: (workspaceId, answer) => openedFromAnswer(workspaceId, answer),
    handOver: mlsGestureHost().handsOver() ? handStateWriteToLeader : undefined,
    now: () => Date.now(),
  };
}

/**
 * THE FOLLOWER HALF: a write asked in a follower tab is handed to the leader over the durable
 * delegation records (`tabCommitDelegation.ts`, the one cross-tab channel; no second one). The
 * request rests SEALED under the device key. A refusal is logged and labelled: `leader-unreachable` (no
 * leader, none serving, no Web Locks: nothing ran), `leader-gone` (the leader died mid-request: it may
 * have reached the server, and its journaled intent resumes at its next boot), `handover-failed` (this
 * side threw: nothing retries it). The mirrored heal seals what no record holds. Never rejects.
 */
async function handStateWriteToLeader(request: StateWriteRequest): Promise<StateWriteOutcome> {
  console.debug(`[STATE] handing the ${request.scope.kind} record write to the leader tab`);
  try {
    const sealed = await sealForHandover(new TextEncoder().encode(JSON.stringify(request)));
    const answer = await mlsGestureHost().handOver({ kind: 'write-state-record', request: sealed });
    if (answer.status === 'refused') {
      console.warn(`[STATE] the leader tab did not take the record write: ${answer.reason}`);
      return answer.reason === 'leader-gone' ? 'leader-gone' : 'leader-unreachable';
    }
    if ('unopened' in answer.value) {
      console.warn(
        '[STATE] the leader tab could not open the record write: the device key changed'
      );
      return 'refused';
    }
    return answer.value.outcome;
  } catch (e) {
    console.error(`[STATE] handing the record write to the leader failed: ${String(e)}`);
    return 'handover-failed';
  }
}

/**
 * The LEADER half: runs a record write a follower handed over, exactly as its own. `deps` is the
 * default wiring in the app; a test passes its own.
 */
export function createStateWriteExecutors(
  deps?: () => StateWriterDeps
): Pick<DelegatedCommitExecutors, 'write-state-record'> {
  return {
    'write-state-record': async (op) => {
      const bytes = await openHandedOver(op.request);
      if (!bytes) {
        console.warn(
          "[STATE] a follower tab's record write does not open under this device key - not written"
        );
        return { unopened: 'device-key-changed' };
      }
      const request = JSON.parse(new TextDecoder().decode(bytes)) as StateWriteRequest;
      console.debug(`[STATE] writing the ${request.scope.kind} record a follower tab handed over`);
      return { outcome: await writeStateRecord(request, deps?.()) };
    },
  };
}

/** The leader half, on the default wiring: registered by `ChatBackgroundService`. */
export const stateWriteExecutors = createStateWriteExecutors();

/** Omitted rows already accused this app session, by `userId|workspaceId|record`. */
const accusedOmissions = new Set<string>();

const chains = new Map<string, Promise<unknown>>();

/** One chain per record: two writes of one record never interleave on this device. */
function serialize<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = chains.get(key) ?? Promise.resolve();
  const next = previous.then(fn, fn);
  chains.set(key, next);
  const settle = () => {
    if (chains.get(key) === next) chains.delete(key);
  };
  void next.then(settle, settle);
  return next;
}

function recordIdentity(scope: NameStateScope): { kind: StateRecordKind; channelId?: string } {
  return scope.kind === 'salon'
    ? { kind: 'salon', channelId: scope.channelId }
    : { kind: scope.kind };
}

/** The journal's name of a record's kind (a nickname is its own kind there, carrying no channel id). */
function intentKindOf(scope: StateScope): {
  kind: StateRecordKind | 'nickname';
  channelId?: string;
} {
  return scope.kind === 'nickname' ? { kind: 'nickname' } : recordIdentity(scope);
}

function recordKey(workspaceId: string, scope: StateScope): string {
  return `${workspaceId}|${stateChannelIdOf(scope)}`;
}

function currentRowOf(answer: StateRecordsAnswer, scope: NameStateScope) {
  return answer.records.find((r) =>
    scope.kind === 'salon'
      ? r.kind === 'salon' && r.channelId === scope.channelId
      : r.kind === scope.kind
  );
}

/** What the writer reads of the server about ONE record, whichever table holds it. */
interface RecordView {
  writerEnabled: boolean;
  current: { counter: number; sessionId: string } | null;
  /** An erased record's counter floor (names only: a nickname row lives and dies with its member). */
  tombstone: number | null;
  /** The sessions of the caller's own pending rows of THIS record; undefined = no `myPending` served. */
  myPending: string[] | undefined;
  /** The names' whole answer, for the mirrored heal's checks; null for a nickname (it has no heal). */
  names: StateRecordsAnswer | null;
}

/**
 * The ONE seam between the writer's machinery (seed, intent journal, distribution, resume, finalize)
 * and the table a record lives in. The names and the nicknames differ only here: the routes, the
 * refusal codes, the body of the PUT, and whether a tombstone or a superseding rename exists.
 */
interface RecordWire {
  codes: {
    stale: string;
    notPending: string;
    plainMoved: string;
    /** The names' race of two renames; a nickname has none. */
    superseded: string | null;
  };
  view(): Promise<RecordView>;
  put(intent: StateWriteIntent): Promise<void>;
  confirm(sessionId: string): Promise<void>;
}

/** The wire of `scope`'s table, or null when this deps has no route for it (logged by the caller). */
function wireFor(deps: StateWriterDeps, workspaceId: string, scope: StateScope): RecordWire | null {
  if (scope.kind === 'nickname') {
    const api = deps.api.nicknames;
    if (!api) return null;
    const memberId = scope.memberId;
    return {
      codes: {
        stale: NICKNAME_COUNTER_STALE,
        notPending: NICKNAME_NOT_PENDING,
        plainMoved: NICKNAME_PLAIN_MOVED,
        superseded: null,
      },
      async view() {
        const answer = await api.getNicknameRecords(workspaceId);
        const current = answer.records.find((r) => r.memberId.toLowerCase() === memberId);
        return {
          writerEnabled: answer.writerEnabled,
          current: current ? { counter: current.counter, sessionId: current.sessionId } : null,
          tombstone: null,
          myPending: answer.myPending
            ?.filter((p) => p.memberId.toLowerCase() === memberId)
            .map((p) => p.sessionId),
          names: null,
        };
      },
      put(intent) {
        const body: NicknameRecordPutBody = {
          memberId,
          counter: intent.counter,
          sessionId: intent.sessionId,
          basedOnPlainRev: intent.basedOnPlainRev,
          // The writer's statement of what the sealed body is: it decides who may write it.
          isReset: intent.isReset === true,
          nonce: intent.nonce,
          ciphertext: intent.ciphertext,
          signature: intent.signature,
        };
        return api.putNicknameRecord(workspaceId, body);
      },
      confirm(sessionId) {
        return api.confirmNicknameRecord(workspaceId, { memberId, sessionId });
      },
    };
  }
  const record = recordIdentity(scope);
  return {
    codes: {
      stale: STATE_COUNTER_STALE,
      notPending: STATE_NOT_PENDING,
      plainMoved: STATE_PLAIN_MOVED,
      superseded: STATE_SUPERSEDED_PENDING,
    },
    async view() {
      const answer = await deps.api.getStateRecords(workspaceId);
      const current = currentRowOf(answer, scope);
      return {
        writerEnabled: answer.writerEnabled,
        current: current ? { counter: current.counter, sessionId: current.sessionId } : null,
        tombstone: tombstoneCounterOf(answer, scope),
        myPending: answer.myPending
          ?.filter((p) => p.kind === record.kind && (p.channelId ?? undefined) === record.channelId)
          .map((p) => p.sessionId),
        names: answer,
      };
    },
    put(intent) {
      return deps.api.putStateRecord(workspaceId, {
        ...record,
        counter: intent.counter,
        sessionId: intent.sessionId,
        basedOnPlainRev: intent.basedOnPlainRev,
        originHint: intent.originHint,
        nonce: intent.nonce,
        ciphertext: intent.ciphertext,
        signature: intent.signature,
      });
    },
    confirm(sessionId) {
      return deps.api.confirmStateRecord(workspaceId, { ...record, sessionId });
    },
  };
}

function refusalCode(e: unknown): string | null {
  return e instanceof ChannelApiError ? (e.code ?? null) : null;
}

/**
 * Writes one state record. Resolves with how it ended, never rejects: a gesture's plaintext write is
 * already done and a failure here must not undo or hide it (it is logged at every branch).
 */
export function writeStateRecord(
  request: StateWriteRequest,
  deps?: StateWriterDeps
): Promise<StateWriteOutcome> {
  const key = recordKey(request.workspaceId, request.scope);
  return serialize(key, () => writeSerialized(request, deps));
}

/** {@link writeStateRecord} inside the record's serialized section, which the caller holds. */
async function writeSerialized(
  request: StateWriteRequest,
  deps?: StateWriterDeps
): Promise<StateWriteOutcome> {
  const key = recordKey(request.workspaceId, request.scope);
  let d: StateWriterDeps | undefined;
  let outcome: StateWriteOutcome;
  try {
    d = deps ?? defaultStateWriterDeps();
    if (request.expectedUserId !== undefined && d.userId !== request.expectedUserId) {
      console.error(
        `[STATE] ACCUSATION: a write decided for another account than the current one: refused, nothing is sealed`
      );
      return 'refused';
    }
    if (request.scope.kind === 'nickname' && request.scope.workspaceId !== request.workspaceId) {
      console.error(
        '[STATE] ACCUSATION: a nickname write names another community than its scope: refused, nothing is sealed'
      );
      return 'refused';
    }
    if (!d.isLeader() && d.handOver) {
      console.info('[STATE] this tab is a follower: the record write goes to the leader tab');
      return await d.handOver(request);
    }
    const first = await writeOne(request, d, 0);
    if (!isTombstoneStale(first)) {
      await settleWantedNickname(d.userId, request, first);
      return first;
    }
    // A TOMBSTONE'S COUNTER FLOOR: a record erased with its minter keeps a counter no row shows, so
    // the first counter is refused as stale and the 409 names the floor. ONE more attempt above it,
    // never a loop. The floor travels in the OUTCOME of that one refusal: any other `lost` (another
    // writer won, the plaintext moved) concedes, and is never retried over the winner.
    console.info(
      `[STATE] ${key.slice(0, 48)}: the record's counter floor is ${first.tombstoneFloor}, written again above it`
    );
    const second = await writeOne(request, d, first.tombstoneFloor);
    outcome = isTombstoneStale(second) ? 'lost' : second;
  } catch (e) {
    console.error(`[STATE] write of ${key.slice(0, 48)} failed: ${String(e)}`);
    // A nickname the server REFUSES to answer about (a 4xx) is not one a later event can write.
    outcome = request.scope.kind === 'nickname' && isRefusal(e) ? 'refused' : 'retry-later';
  }
  if (d) await settleWantedNickname(d.userId, request, outcome);
  return outcome;
}

/**
 * A 4xx that a retry cannot change. A timeout and a throttle are not one, and neither is a 401: the
 * session is to be renewed, which says nothing about the write.
 */
function isRefusal(e: unknown): boolean {
  return (
    e instanceof ChannelApiError &&
    e.status >= 400 &&
    e.status < 500 &&
    e.status !== 401 &&
    e.status !== 408 &&
    e.status !== 429
  );
}

/** The outcomes after which nothing is left to seal of the revision that was asked for. */
const NICKNAME_SETTLED: ReadonlySet<StateWriteOutcome> = new Set<StateWriteOutcome>([
  'confirmed',
  'already-sealed',
  'won-by-a-lost-response',
  'writer-off',
  'lost',
  'refused',
]);

/**
 * Ends the wanted nickname a write answered for, or keeps it for the resume. Kept only when no
 * journaled intent carries its revision: an intent that does owns it, and sealing again would double
 * it.
 */
async function settleWantedNickname(
  userId: string,
  request: StateWriteRequest,
  outcome: StateWriteOutcome
): Promise<void> {
  if (request.scope.kind !== 'nickname') return;
  const { memberId } = request.scope;
  let upToRev = request.basedOnPlainRev;
  if (!NICKNAME_SETTLED.has(outcome)) {
    const intent = stateIntentOf(userId, request.workspaceId, stateChannelIdOf(request.scope));
    if (!intent || intent.basedOnPlainRev < upToRev) {
      console.info(
        `[STATE] the nickname of member ${memberId.slice(0, 8)} stays wanted (${outcome}): the next resume seals it`
      );
      return;
    }
    upToRev = intent.basedOnPlainRev;
  }
  await dropWantedNickname(userId, request.workspaceId, memberId, upToRev);
}

/**
 * A nickname was written in plaintext: it is KEPT as wanted (durably) before its record is asked for,
 * so no tab, kill or early failure loses it, and written. Never rejects.
 */
export async function writeWantedNickname(
  wanted: WantedNickname,
  deps?: StateWriterDeps
): Promise<StateWriteOutcome> {
  let d: StateWriterDeps;
  try {
    d = deps ?? defaultStateWriterDeps();
    // One spelling for the stored entry, the request and the journal that is matched against it.
    wanted = { ...wanted, workspaceId: wanted.workspaceId.toLowerCase() };
    await saveWantedNickname(d.userId, d.deviceKey, wanted);
  } catch (e) {
    console.error(`[STATE] a nickname record could not be asked for: ${String(e)}`);
    return 'retry-later';
  }
  return writeStateRecord(nicknameRequest(wanted, d.userId), d);
}

function nicknameRequest(wanted: WantedNickname, userId: string): StateWriteRequest {
  const { workspaceId, memberId, nickname, plainRev } = wanted;
  return {
    workspaceId,
    scope: { kind: 'nickname', workspaceId, memberId },
    content: { kind: 'nickname', nickname },
    basedOnPlainRev: plainRev,
    expectedUserId: userId,
  };
}

/** Seals every wanted nickname no unended write stands before: one attempt each per resume. */
async function sealWantedNicknames(d: StateWriterDeps): Promise<void> {
  for (const { workspaceId, memberId } of wantedNicknamesOf(d.userId)) {
    const scope = { kind: 'nickname', workspaceId, memberId } as const;
    const stateChannelId = stateChannelIdOf(scope);
    await serialize(recordKey(workspaceId, scope), async () => {
      // Read INSIDE the section: a gesture's write that ran before this one may have settled it.
      const wanted = await openWantedNickname(d.userId, d.deviceKey, workspaceId, memberId);
      if (!wanted) return;
      const intent = stateIntentOf(d.userId, workspaceId, stateChannelId);
      if (intent) {
        if (intent.basedOnPlainRev >= wanted.plainRev) {
          await dropWantedNickname(d.userId, workspaceId, memberId, intent.basedOnPlainRev);
        } else {
          console.debug(
            `[STATE] the nickname of member ${memberId.slice(0, 8)} waits for an earlier write`
          );
        }
        return;
      }
      await writeSerialized(nicknameRequest(wanted, d.userId), d);
    }).catch((e) =>
      // One member's failure never stops the others of this pass.
      console.error(
        `[STATE] the wanted nickname of member ${memberId.slice(0, 8)} was not sealed: ${String(e)}`
      )
    );
  }
}

/** The most a writer may raise a record's counter in one write (the server's bound). */
const STATE_COUNTER_MAX_STEP = 1000;
const STATE_COUNTER_MAX = 0xffffffff;

/**
 * A write refused as stale on a scope with NO current row: an erased tombstone holds the counter, and
 * the server named it. Carried in the outcome so only that branch retries.
 */
interface TombstoneStale {
  tombstoneFloor: number;
}

function isTombstoneStale(outcome: StateWriteOutcome | TombstoneStale): outcome is TombstoneStale {
  return typeof outcome === 'object';
}

async function writeOne(
  request: StateWriteRequest,
  deps: StateWriterDeps,
  counterFloor: number
): Promise<StateWriteOutcome | TombstoneStale> {
  const { workspaceId, scope, content, basedOnPlainRev } = request;
  const origin = request.origin ?? 'authored';
  const stateChannelId = stateChannelIdOf(scope);
  console.debug(`[STATE] write ${scope.kind} record of ${workspaceId.slice(0, 8)}`);
  if (!deps.isLeader()) {
    console.info('[STATE] this tab is not the leader: the state record is not written from here');
    return 'not-leader';
  }
  // A live intent of this record is resumed FIRST: it may already be the very write wanted.
  const live = stateIntentOf(deps.userId, workspaceId, stateChannelId);
  if (live) {
    await resumeIntent(deps, workspaceId, stateChannelId, live);
    // A NEW WRITE REPLACES AN INTENT ONLY ONCE THE OLD ONE ENDED: overwriting a live intent would
    // orphan its session (seed and Ed25519 secret) in the store for a year. Still live means it was
    // kept for a retry (a transport failure): that retry comes first, this write is not started.
    if (stateIntentOf(deps.userId, workspaceId, stateChannelId)) {
      console.warn(
        `[STATE] ${stateChannelId.slice(0, 20)}: an earlier write is still unended, the new one waits`
      );
      return 'earlier-unended';
    }
  }

  const wire = wireFor(deps, workspaceId, scope);
  if (!wire) {
    console.error(`[STATE] no route is wired for a ${scope.kind} record: nothing is written`);
    return 'refused';
  }
  if (scope.kind === 'nickname' && origin === 'mirrored') {
    // A nickname has no heal: its plaintext stays the authority until the readers' step.
    console.error('[STATE] ACCUSATION: a mirrored nickname record was asked for, refused');
    return 'refused';
  }
  const view = await wire.view();
  if (!view.writerEnabled) {
    console.info('[STATE] the server writer switch is off: no state record is written');
    return 'writer-off';
  }
  const current = view.current;
  if (
    origin === 'mirrored' &&
    !current &&
    !emptyScopeIsHonest(view.tombstone, notedStateCounter(deps.userId, workspaceId, stateChannelId))
  ) {
    // THE SERVER OMITTED A ROW THIS DEVICE ONCE OPENED (or served a tombstone under the counter it opened): sealing the plaintext now would put the
    // server's chosen word over a record it hides. Accused once per session and scope.
    const key = `${deps.userId}|${workspaceId}|${stateChannelId}`;
    if (!accusedOmissions.has(key)) {
      accusedOmissions.add(key);
      console.error(
        `[STATE] ACCUSATION: ${stateChannelId.slice(0, 20)}: no record is served but this device opened one before, the mirrored write is refused`
      );
    }
    return 'refused';
  }
  if (origin === 'mirrored' && current && scope.kind !== 'nickname' && view.names) {
    // THE HEAL SEALS WHAT HAS NO RECORD, OR A RECORD BEHIND THE PLAINTEXT (owner, 2026-12-30): one
    // held already and current against it (by a rename, or by another admin's heal a moment ago) is
    // never replaced by the server's plaintext. "Behind" is read from the revision the held record
    // SIGNED, never from the unsigned column, which a server could lower; a record this device could
    // not open is left alone. The server decides again in its insert.
    const signed = signedRevisionOf(await deps.readOpened(workspaceId, view.names), scope);
    if (signed === null || signed >= basedOnPlainRev) {
      console.info(
        `[STATE] ${stateChannelId.slice(0, 20)}: a record is already held (counter ${current.counter}, signed revision ${signed ?? 'unopened'}), the mirrored write is skipped`
      );
      return 'already-sealed';
    }
    console.info(
      `[STATE] ${stateChannelId.slice(0, 20)}: the held record (signed revision ${signed}) is behind the plaintext (${basedOnPlainRev}), sealed again as mirrored`
    );
  }
  const counter =
    Math.max(
      current?.counter ?? 0,
      view.tombstone ?? 0,
      notedStateCounter(deps.userId, workspaceId, stateChannelId),
      counterFloor
    ) + 1;
  const body: StateRecordBody = {
    content,
    origin,
    basedOnPlainRev,
  };

  const keyGroup: DistributionScope = workspaceScope(workspaceId);
  const reading = readDistributionEpoch(deps.mls, keyGroup);
  if ('unavailable' in reading) {
    console.warn(
      `[STATE] no state record written for ${workspaceId.slice(0, 8)}: key group ${reading.unavailable}`
    );
    return 'key-group-unavailable';
  }
  const run = await readKeyGroupRun(deps.mls, keyGroup);

  const seed = newGraineSeed();
  const draft: StoredGraineSession = {
    workspaceId,
    channelId: stateChannelId,
    senderId: deps.userId,
    sessionId: newGraineSessionId(),
    seedB64: toBase64(seed),
    // The seed's `first_index` is the counter: a hint that spots a stale record, never an access rule.
    firstIndex: counter,
    createdAt: deps.now(),
    sentCount: 1,
    distributionEpoch: reading.epoch,
    rotationAnchor: {
      runId: run.runId,
      epochFingerprint: run.epochFingerprint,
      redistributed: false,
    },
  };
  const v2 = await endorseNewSession(deps.mls, draft);
  const secret = v2.signingSecretKeyB64;
  if (!secret) throw new Error('[STATE] a freshly endorsed session carries no signing secret');
  const sealed = await sealStateRecord({
    scope,
    counter,
    body,
    seed,
    sessionId: draft.sessionId,
    minterUserId: deps.userId,
    sessionSecret: fromBase64(secret),
    engine: deps.mls.graineSignatureEngine(),
  });

  // PERSISTED BEFORE ANYTHING LEAVES: the session (seed and signing secret, sealed under the device
  // key) and the intent (ciphertext and ids). A journal that cannot be written ends the write here.
  const session: StoredGraineSession = { ...draft, v2 };
  await deps.storage.saveGraineSession(session, deps.deviceKey(), deps.isLeader);
  const intent: StateWriteIntent = {
    ...intentKindOf(scope),
    counter,
    sessionId: draft.sessionId,
    basedOnPlainRev: body.basedOnPlainRev,
    ...(scope.kind === 'nickname' && content.kind === 'nickname'
      ? { isReset: content.nickname === null }
      : {}),
    originHint: origin,
    nonce: sealed.nonce,
    ciphertext: sealed.ciphertext,
    signature: sealed.signature,
    phase: 'sealed',
  };
  if (!saveStateIntent(deps.userId, workspaceId, stateChannelId, intent)) {
    console.error('[STATE] the intent could not be journaled: nothing leaves this device');
    await deps.storage.deleteGraineSessions([draft.sessionId]);
    return 'retry-later';
  }
  return resumeIntent(deps, workspaceId, stateChannelId, intent);
}

/**
 * Carries an intent to its end from where it stopped: `put`, distribute, confirm, finalize.
 * Every refusal that cannot change on a retry ENDS the intent (the session is dropped); a transport
 * failure keeps it for the next boot or write.
 */
async function resumeIntent(
  deps: StateWriterDeps,
  workspaceId: string,
  stateChannelId: string,
  intent: StateWriteIntent
): Promise<StateWriteOutcome | TombstoneStale> {
  const scope = stateScopeOf(stateChannelId);
  console.debug(
    `[STATE] resuming ${stateChannelId.slice(0, 20)} counter ${intent.counter} at phase ${intent.phase}`
  );
  const wire = scope ? wireFor(deps, workspaceId, scope) : null;
  if (!scope || !wire) {
    // An intent that names no record, or one whose table this deps has no route for: nothing can ever
    // carry it on, so it is ended (its session dropped) and accused, never kept for a year.
    console.error('[STATE] an intent names no writable state record: ended');
    queueSessionDrop(deps.userId, intent.sessionId);
    endStateIntent(deps.userId, workspaceId, stateChannelId, intent.sessionId);
    await dropSession(deps, intent.sessionId);
    return 'refused';
  }
  const codes = wire.codes;
  const stored = stateIntentOf(deps.userId, workspaceId, stateChannelId);
  if (stored && stored.sessionId !== intent.sessionId) {
    console.info(
      `[STATE] stale resume of session ${intent.sessionId.slice(0, 8)} skipped: the record holds session ${stored.sessionId.slice(0, 8)}`
    );
    return 'lost';
  }
  const end = async (
    outcome: StateWriteOutcome,
    why: string,
    level: 'warn' | 'info' = 'warn'
  ): Promise<StateWriteOutcome> => {
    console[level](
      `[STATE] write ${stateChannelId.slice(0, 20)} counter ${intent.counter} ended: ${why}`
    );
    // The drop is NAMED before the intent ends: a drop that fails leaves a name the next resume drains.
    queueSessionDrop(deps.userId, intent.sessionId);
    endStateIntent(deps.userId, workspaceId, stateChannelId, intent.sessionId);
    await dropSession(deps, intent.sessionId);
    return outcome;
  };

  try {
    if (intent.phase === 'sealed') {
      try {
        await wire.put(intent);
      } catch (e) {
        if (codes.superseded !== null && refusalCode(e) === codes.superseded) {
          // The other administrator's rename sealed a NEWER plaintext revision: this write is the
          // older one of a race, an expected ending, not a fault.
          return await end('lost', 'a newer rename holds the pending row', 'info');
        }
        if (refusalCode(e) === codes.stale) {
          // Our own earlier confirm may have landed (a lost response): the row says whose it is.
          const view = await wire.view();
          if (view.current?.sessionId === intent.sessionId) {
            return await finalize(
              deps,
              workspaceId,
              stateChannelId,
              intent,
              'won-by-a-lost-response'
            );
          }
          const named = e instanceof StateRecordRefusal ? e.currentCounter : null;
          const ended = await end('lost', 'the record moved past this counter');
          if (named !== null && !view.current && scope.kind !== 'nickname') {
            // No current row yet the counter is stale: an erased tombstone holds the floor. A floor
            // from a hostile server (2^53, or past the uint32 range) must not pin the scope: it is
            // accepted only within the server's own step of what this device already knows.
            const known = notedStateCounter(deps.userId, workspaceId, stateChannelId);
            if (named <= known + STATE_COUNTER_MAX_STEP && named < STATE_COUNTER_MAX) {
              return { tombstoneFloor: named };
            }
            console.error(
              `[STATE] ACCUSATION: ${stateChannelId.slice(0, 20)}: the named counter floor ${named} is out of reach of the noted ${known}, ignored`
            );
          }
          return ended;
        }
        throw e;
      }
      intent = { ...intent, phase: 'put' };
      saveStateIntent(deps.userId, workspaceId, stateChannelId, intent);
    }
    if (intent.phase === 'put') {
      const session = await deps.storage.getGraineSession(intent.sessionId, deps.deviceKey());
      if (!session) return await end('lost', 'the session of the intent is gone');
      // TERMINATION: the pending row the seed is for may be gone (replaced, swept); distributing for it
      // would only keep the intent and its signing secret alive for a record nobody can confirm.
      const verdict = await serverVerdict(wire, intent.sessionId);
      if (verdict === 'gone')
        return await end('lost', 'the server holds no pending row of this write');
      if (verdict === 'off') return await end('writer-off', 'the server switch is off');
      const frame = await distributeGraineSeed(deps.mls, workspaceScope(workspaceId), session);
      await deps.storage.saveGraineSession(
        { ...session, distributionFrame: frame },
        deps.deviceKey(),
        deps.isLeader,
        session.sentCount
      );
      intent = { ...intent, phase: 'distributed' };
      saveStateIntent(deps.userId, workspaceId, stateChannelId, intent);
    }
    try {
      await wire.confirm(intent.sessionId);
    } catch (e) {
      const code = refusalCode(e);
      if (code === codes.notPending) {
        if (e instanceof StateRecordRefusal && e.currentSessionId === intent.sessionId) {
          return await finalize(
            deps,
            workspaceId,
            stateChannelId,
            intent,
            'won-by-a-lost-response'
          );
        }
        return await end('lost', 'another writer replaced this write');
      }
      if (code === codes.plainMoved) {
        return await end('lost', 'the plaintext moved under the write');
      }
      if (isRefusal(e)) {
        return await end(
          'refused',
          `the server refused the confirm (${(e as ChannelApiError).status} ${code ?? 'no code'})`
        );
      }
      throw e;
    }
    return await finalize(deps, workspaceId, stateChannelId, intent, 'confirmed');
  } catch (e) {
    if (isRefusal(e)) {
      const { status, code } = e as ChannelApiError;
      return end('refused', `the server refused the write (${status} ${code ?? 'no code'})`);
    }
    // A failure that is not a refusal (a network error, a 503, a distribution that cannot happen): kept
    // for a retry, UNLESS the server says writing is off, in which case no retry can ever succeed and
    // the intent ends here, its signing secret dropped (never kept for a year for a switch that is off).
    const verdict = await serverVerdict(wire, intent.sessionId);
    if (verdict === 'off') {
      return end('writer-off', `the server switch is off (after: ${String(e)})`);
    }
    // Past the PUT the server must still hold this write's pending row (or its current row): a
    // distribution that cannot happen (a key group that cannot be sent on) must not outlive it.
    if (verdict === 'mine' && intent.phase !== 'sealed') {
      return finalize(deps, workspaceId, stateChannelId, intent, 'won-by-a-lost-response');
    }
    if (verdict === 'gone' && intent.phase !== 'sealed') {
      // MONOTONE: at `distributed` the confirm may have committed after the first read, so a `gone`
      // is checked once more against the current row before it may end (and delete) a live session.
      if (intent.phase === 'distributed') {
        const again = await serverVerdict(wire, intent.sessionId);
        if (again === 'mine') {
          return finalize(deps, workspaceId, stateChannelId, intent, 'won-by-a-lost-response');
        }
      }
      return end('lost', `the server holds no pending row of this write (after: ${String(e)})`);
    }
    console.warn(
      `[STATE] write ${stateChannelId.slice(0, 20)} counter ${intent.counter} kept for a retry at phase ${intent.phase}: ${String(e)}`
    );
    return 'retry-later';
  }
}

/**
 * What the server ANSWERS about one write: `off` (switch off), `gone` (it names no pending row and no
 * current row of this session), `alive`, `mine` (the current row IS this session: the confirm landed), or `unknown` (unreachable, or an answer without `myPending`).
 * An unreachable server answers nothing, so nothing is ended on it.
 */
async function serverVerdict(
  wire: RecordWire,
  sessionId: string
): Promise<'off' | 'gone' | 'alive' | 'mine' | 'unknown'> {
  let view: RecordView;
  try {
    view = await wire.view();
  } catch (e) {
    console.debug(`[STATE] the server's view of a write could not be read: ${String(e)}`);
    return 'unknown';
  }
  if (!view.writerEnabled) return 'off';
  if (!view.myPending) return 'unknown';
  if (view.current?.sessionId === sessionId) return 'mine';
  return view.myPending.includes(sessionId) ? 'alive' : 'gone';
}

async function dropSession(deps: StateWriterDeps, sessionId: string): Promise<void> {
  try {
    await deps.storage.deleteGraineSessions([sessionId]);
    await forgetGraineMirroredSessions([sessionId], deps.userId);
    clearSessionDrop(deps.userId, sessionId);
  } catch (e) {
    noteSessionDropFailure(deps.userId, sessionId, String(e));
    console.warn(
      `[STATE] the session ${sessionId.slice(0, 8)} of an ended write was not dropped: ${String(e)}`
    );
  }
}

/**
 * The record is live. The signing secret is DROPPED (nothing may keep a key with no further use), the
 * session becomes the one this device reads the record from, and the record's older state seeds go.
 */
async function finalize(
  deps: StateWriterDeps,
  workspaceId: string,
  stateChannelId: string,
  intent: StateWriteIntent,
  outcome: StateWriteOutcome
): Promise<StateWriteOutcome> {
  const key = deps.deviceKey();
  const session = await deps.storage.getGraineSession(intent.sessionId, key);
  if (session?.v2?.signingSecretKeyB64) {
    const { signingSecretKeyB64: _dropped, ...v2 } = session.v2;
    const kept: StoredGraineSession = { ...session, v2 };
    await deps.storage.saveGraineSession(kept, key, deps.isLeader, session.sentCount);
    cacheGraineSession(kept);
  } else if (!session) {
    console.warn('[STATE] the session of a confirmed write is not in the store');
  }
  const replaced = noteOpenedStateSession(deps.userId, workspaceId, stateChannelId, {
    counter: intent.counter,
    sessionId: intent.sessionId,
  });
  // The record's other state seeds with firstIndex <= the counter: superseded, deleted ONLY now.
  const others = (await deps.storage.getGraineSessions(stateChannelId, key))
    .filter((s) => s.sessionId !== intent.sessionId && s.firstIndex <= intent.counter)
    .map((s) => s.sessionId);
  if (replaced && !others.includes(replaced)) others.push(replaced);
  if (others.length > 0) {
    await deps.storage.deleteGraineSessions(others);
    await forgetGraineMirroredSessions(others, deps.userId);
  }
  endStateIntent(deps.userId, workspaceId, stateChannelId, intent.sessionId);
  console.info(
    `[STATE] ${stateChannelId.slice(0, 20)} counter ${intent.counter} is live (${outcome}); ${others.length} older seed(s) dropped`
  );
  return outcome;
}

const resumeFlights = new Map<string, Promise<number>>();

/**
 * Resumes every unended intent of this account: at boot, and on the foreground, `online` and visible
 * events, on the leader tab, after the session is wired. SINGLE-FLIGHT: those events fire together, and
 * a second call joins the running one instead of replaying a stale list. Each intent is re-read inside
 * its record's serialized section, so one already ended or replaced by a newer write is skipped.
 * Never throws.
 */
export function resumeStateWrites(deps?: StateWriterDeps): Promise<number> {
  let d: StateWriterDeps;
  try {
    if (!deps && !isGraineReady()) return Promise.resolve(0);
    d = deps ?? defaultStateWriterDeps();
  } catch (e) {
    console.error(`[STATE] the resume of the state writes has no runtime: ${String(e)}`);
    return Promise.resolve(0);
  }
  // One flight PER ACCOUNT: a second account on this device never joins the first one's list.
  const flight = resumeFlights.get(d.userId);
  if (flight) return flight;
  const run = resumeAll(d).finally(() => {
    if (resumeFlights.get(d.userId) === run) resumeFlights.delete(d.userId);
  });
  resumeFlights.set(d.userId, run);
  return run;
}

async function resumeAll(d: StateWriterDeps): Promise<number> {
  try {
    if (!d.isLeader()) return 0;
    for (const sessionId of pendingSessionDrops(d.userId)) {
      console.info(`[STATE] dropping session ${sessionId.slice(0, 8)} of an ended write`);
      await dropSession(d, sessionId);
    }
    const intents = pendingStateIntents(d.userId);
    console.debug(`[STATE] resume: ${intents.length} unended write(s)`);
    for (const { workspaceId, stateChannelId, intent } of intents) {
      const scope = stateScopeOf(stateChannelId);
      const key = scope ? recordKey(workspaceId, scope) : `${workspaceId}|${stateChannelId}`;
      await serialize(key, async () => {
        const fresh = stateIntentOf(d.userId, workspaceId, stateChannelId);
        if (!fresh) {
          console.debug(`[STATE] ${stateChannelId.slice(0, 20)}: already ended, skipped`);
          return 'lost' as const;
        }
        return resumeIntent(d, workspaceId, stateChannelId, fresh);
      });
      // The heal frees a community's walk for ITS (names) intents only.
      if (intent.kind !== 'nickname' && !stateIntentOf(d.userId, workspaceId, stateChannelId)) {
        intentEnded?.(d.userId, workspaceId);
      }
    }
    // After the intents: a write that just ended no longer stands before a newer nickname.
    await sealWantedNicknames(d);
    return intents.length;
  } catch (e) {
    console.error(`[STATE] the resume of the state writes failed: ${String(e)}`);
    return 0;
  }
}

type IntentEndedListener = (userId: string, workspaceId: string) => void;
let intentEnded: IntentEndedListener | null = null;

/** The heal asks to be told when the resume ENDS a write of a community (it frees the community's walk). */
export function setStateIntentEndedListener(listener: IntentEndedListener | null): void {
  intentEnded = listener;
}

let resumeInstalled = false;

/**
 * Carries unended writes on whenever the events that make a retry likely to succeed happen: the app
 * coming to the foreground, the connection coming back, the page becoming visible. This is also how a
 * tab that was a follower at login and leads later picks its intents up (a resume that found no lead
 * returned 0). Idempotent; inert while nothing is journaled or no runtime is wired; no timer.
 */
export function installStateWriteResume(): void {
  if (resumeInstalled || typeof window === 'undefined') return;
  resumeInstalled = true;
  const resume = () => void resumeStateWrites();
  onAppForegroundChange((foreground) => {
    if (foreground) resume();
  });
  window.addEventListener('online', resume);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resume();
  });
}
