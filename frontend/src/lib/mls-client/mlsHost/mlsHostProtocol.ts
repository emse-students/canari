/**
 * The messages between a tab and the browser-wide MLS worker (`workers/mlsHost.sharedworker.ts`).
 *
 * Design: docs/wiki/frontend/mls-shared-worker.md#tabs-are-views-over-a-messageport. The worker owns
 * a SNAPSHOT and a VERSION it alone bumps, by exactly one per change; a tab holds a copy and applies
 * updates in version order. A tab's call names the version it acted on (`basedOn`), so a call made
 * from a stale view is answered `stale-view` instead of acting on what the member no longer sees.
 * Nothing here reads a clock.
 */

/**
 * Bumped whenever a message below changes shape. Two builds never share a worker (its URL is
 * content-hashed per build), so a mismatch is a defect and is accused, never negotiated.
 */
export const MLS_HOST_PROTOCOL = 1;

/** The `SharedWorker` name. One per origin today; the account binding is slice 2 (wiki). */
export const MLS_HOST_WORKER_NAME = 'canari-mls';

/**
 * The lock that makes ONE writer of the MLS state: the same name the leader tab takes
 * (`tabLeader.ts`), so an old build's leader tab and a new build's worker exclude each other.
 */
export const MLS_STATE_OWNER_LOCK = 'canari-tab-leader';

/**
 * The lock an old build's tab must hold to STEAL {@link MLS_STATE_OWNER_LOCK} in a hand-over
 * (`tabLeader.ts`, `takeHandedOverLead`, taken `ifAvailable`). The worker holds it while it owns
 * the state, so no steal can run against it.
 */
export const MLS_STATE_SERVING_LOCK = 'canari-tab-serving';

/** The prefix of the lock a worker holds for its whole life: its release is the proof of its death. */
export const MLS_HOST_ALIVE_LOCK_PREFIX = 'canari-mls-worker-alive:';

/**
 * The prefix of the lock a TAB holds while it is attached: the worker queues on it, and its grant
 * (the tab closed, crashed or was discarded) drops the tab's port. The same proof, reversed.
 */
export const MLS_HOST_TAB_LOCK_PREFIX = 'canari-mls-tab-alive:';

/**
 * Where the worker stands on the state:
 * - `waiting-for-lock`: another owner (an older worker, an old build's leader tab) holds
 *   {@link MLS_STATE_OWNER_LOCK} or {@link MLS_STATE_SERVING_LOCK}; nothing is loaded.
 * - `owner`: BOTH locks are held; only now may state be loaded or written.
 * - `lost`: the owner lock was taken from this worker (a steal it did not see coming). Terminal:
 *   nothing is written again by this worker.
 */
export type MlsHostPhase = 'waiting-for-lock' | 'owner' | 'lost';

/** What a tab draws from. Grows with the slices (groups, readiness, unlock); versioned as a whole. */
export interface MlsHostSnapshot {
  /** Bumped by exactly one per change, by the worker only. */
  version: number;
  phase: MlsHostPhase;
}

/** One change to the snapshot, as a tab applies it. */
export type MlsHostChange = { kind: 'phase'; phase: MlsHostPhase };

/** The operations a tab may call. Grows with the slices. */
export type MlsHostOp = 'describe';

/**
 * Whether an op's meaning depends on what the tab showed. A view-bound op is refused `stale-view`
 * when the snapshot moved after the version it was based on.
 */
export const VIEW_BOUND_OPS: ReadonlySet<MlsHostOp> = new Set<MlsHostOp>();

/**
 * Why a call has no value. Typed, never a message to match. `worker-gone`: the worker died with the
 * call unanswered, and it MAY HAVE RUN (an `accepted` and the death proof travel on two channels
 * the browser does not order, so "never accepted" proves nothing) - never replayed blindly.
 */
export type MlsHostRefusal = 'stale-view' | 'unknown-op' | 'worker-gone' | 'failed';

export type TabToHost =
  | { protocol: number; kind: 'hello'; tabId: string; build: string; tabLock: string }
  | { protocol: number; kind: 'snapshot-request' }
  | {
      protocol: number;
      kind: 'call';
      id: number;
      op: MlsHostOp;
      args: unknown;
      basedOn: number;
    };

export type HostToTab =
  | {
      protocol: number;
      kind: 'welcome';
      workerId: string;
      build: string;
      aliveLock: string;
      snapshot: MlsHostSnapshot;
    }
  | { protocol: number; kind: 'snapshot'; snapshot: MlsHostSnapshot }
  | { protocol: number; kind: 'update'; version: number; change: MlsHostChange }
  | { protocol: number; kind: 'accepted'; id: number }
  | {
      protocol: number;
      kind: 'result';
      id: number;
      version: number;
      outcome:
        | { ok: true; value: unknown }
        | { ok: false; refusal: MlsHostRefusal; detail: string };
    }
  | { protocol: number; kind: 'protocol-mismatch'; expected: number; got: number }
  /** The worker cannot serve (its alive lock was refused: its death would be unprovable). */
  | { protocol: number; kind: 'unavailable'; reason: string };

/**
 * The slice of `LockManager` the host and its tabs use, so tests drive both over one lock model
 * (`tabLeaderDocuments.test-helper.ts`, `fakeLockManager`).
 */
export interface HostLocks {
  request(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => unknown
  ): Promise<unknown>;
}

/** The slice of `MessagePort` both ends use. */
export interface HostPort {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
  start?: () => void;
  close?: () => void;
}

/** `Omit` applied to each member of a union, so a discriminated union keeps its members. */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
