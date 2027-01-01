import type { TabSignal } from '../tabSignalRelay';
import type {
  EnvironmentToastActionId,
  EnvironmentToastKey,
  EnvironmentToastParams,
} from '../mlsServiceEnvironment';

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
export const MLS_HOST_PROTOCOL = 6;

/** The prefix of the `SharedWorker` name, completed by the account key ({@link mlsHostWorkerName}). */
const MLS_HOST_WORKER_NAME_PREFIX = 'canari-mls:';

/**
 * The `SharedWorker` name of one account: one worker per account, so a tab of account B never
 * attaches to account A's worker (a worker's identity is its URL AND its name). The worker reads its
 * account back from this name ({@link accountKeyOfWorkerName}).
 */
export function mlsHostWorkerName(accountKey: string): string {
  return `${MLS_HOST_WORKER_NAME_PREFIX}${accountKey}`;
}

/** The account a worker was named for, or `null` for a name this module did not build. */
export function accountKeyOfWorkerName(name: string): string | null {
  if (!name.startsWith(MLS_HOST_WORKER_NAME_PREFIX)) return null;
  const key = name.slice(MLS_HOST_WORKER_NAME_PREFIX.length);
  return key.length > 0 ? key : null;
}

/** The channel the workers of every build of this origin use to order a deploy window (wiki). */
export const MLS_HOST_CHANNEL = 'canari-mls-host';

/**
 * What crosses {@link MLS_HOST_CHANNEL}. Only workers post here, and only an OWNER answers:
 * - `successor-waiting`: a worker queued behind the owner locks, naming its build;
 * - `owner`: a worker just became owner - every waiter announces itself again in answer;
 * - `superseded`: the owner, whose build the server serves, tells the waiter `to` it is not; the
 *   waiter stands down only if its own read of the served build agrees.
 */
export type HostChannelMessage =
  | { kind: 'successor-waiting'; workerId: string; build: string }
  | { kind: 'owner'; workerId: string; build: string }
  | { kind: 'superseded'; to: string; workerId: string; build: string };

/** The slice of `BroadcastChannel` the worker uses (it never delivers to its own poster). */
export interface HostChannel {
  postMessage(message: HostChannelMessage): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
}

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
 * - `lost`: the owner lock was taken from this worker (a steal it did not see coming). Nothing is
 *   written again by this worker's service; the worker re-elects at a member's act (a tab's hello or call).
 * - `retiring`: the owner heard a waiter of the build the server serves, its own build not being
 *   it; nothing new starts, in-flight work settles
 *   (slice 3), then both locks go.
 * - `retired`: the locks are released, to the served build (its tabs reload into it) or because the
 *   service's own writer ended. Out of the race until a member's act re-elects the worker
 *   (`MlsHostCore.reelect`), which goes back to `waiting-for-lock`.
 * - `superseded`: the server serves another build than this worker's, so it never owns (it does
 *   not even queue). Its tabs reload; it re-elects too if the server comes to serve its build.
 */
type MlsHostPhase = 'waiting-for-lock' | 'owner' | 'lost' | 'retiring' | 'retired' | 'superseded';

/** What a tab draws from. Grows with the slices (groups, readiness, unlock); versioned as a whole. */
export interface MlsHostSnapshot {
  /** Bumped by exactly one per change, by the worker only. */
  version: number;
  phase: MlsHostPhase;
}

/** One change to the snapshot, as a tab applies it. */
export type MlsHostChange = { kind: 'phase'; phase: MlsHostPhase };

/**
 * A gateway signal the worker hands to every tab: what the socket says that a screen open in ANY
 * tab needs - the very signals `tabSignalRelay.ts` repeats in the tab model, one type for both.
 */
export type MlsHostSignal = TabSignal;

/**
 * A UI effect the worker's service asked its environment for (`mlsServiceEnvironment.ts`), handed to
 * every tab to draw: the worker has no screen, so what the page's service did itself (a toast, a
 * reachability note, a group label refresh) is a fact the tabs are told. Unversioned and carrying no
 * state, like a signal; what a tab does with each is pull request 4b's (it applies them to the page
 * stores). A function never crosses a port, and the worker has no locale, so a toast is a KEY plus params and
 * a typed action id - never a rendered sentence or a localized label.
 */
export type MlsHostEffect =
  | {
      kind: 'toast';
      /** The notice by KEY: the worker has no locale, the tab renders the sentence in its own language. */
      key: EnvironmentToastKey;
      params?: EnvironmentToastParams;
      type: 'error' | 'info';
      pinned: boolean;
      /** The typed id of the action the service offered (a reload), `undefined` for a plain notice. */
      actionId?: EnvironmentToastActionId;
    }
  | { kind: 'reachability'; reachable: boolean; evidence?: string }
  | { kind: 'group-tree-changed'; groupId: string; why: string }
  | { kind: 'account-suspended' };

/**
 * What the worker's gateway socket heard about presence, handed to every tab (`presence` message):
 * the page's presence store cannot sit in the worker (a rune store), so the worker's sink forwards
 * what the store would have received. `attach`: the hello named the capability, push may be used
 * (the tab sends its watch back with `presence-send`); `detach`: the socket went or refused a send.
 */
export type PresenceHostEvent =
  | { t: 'attach' }
  | { t: 'detach'; reason: string }
  | { t: 'snapshot'; ok: boolean; asked: string[]; users: Record<string, boolean> }
  | { t: 'edge'; userId: string; online: boolean; at?: number }
  | { t: 'own-snapshot'; ok: boolean; devices: string[] }
  | { t: 'own-edge'; deviceId: string; online: boolean };

/** The operations a tab may call. Grows with the slices. */
export type MlsHostOp = 'describe' | 'mls';

/**
 * The arguments of the `mls` op: one member of the host interface (`IMlsService`, enumerated by
 * `MLS_HOST_MEMBERS`) and its arguments, which must survive structured clone.
 */
export interface MlsHostMlsCall {
  member: string;
  args: unknown[];
}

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
export type MlsHostRefusal =
  | 'stale-view'
  | 'unknown-op'
  | 'worker-gone'
  | 'failed'
  /** The worker does not own the state (yet, or any more): nothing was run. */
  | 'not-owner'
  /** The member or an argument cannot cross a port (a function, a lock held across a callback): nothing was run. */
  | 'not-crossable'
  /** A hand-off hold failed in the worker, so it runs no further member until the hold is released: nothing was run. */
  | 'hold-failed'
  /** The worker has no MLS service to run it on: nothing was run. */
  | 'no-service'
  /** The call came on a port that never got a welcome (refused at hello): nothing was run. */
  | 'not-attached'
  /**
   * The member RAN and its result could not be posted (it does not structured-clone): it may have
   * advanced the ratchet. Never retried blindly - and neither is `failed`: a member that throws may
   * still have run a side effect first, exactly as in process (`sendMessage` raises after its count is
   * durable, a commit can be posted and then fail to merge). A caller that retried a commit or an
   * encrypt on either would advance the state twice.
   */
  | 'ran-unanswered'
  /**
   * The member ran and the delivery service ANSWERED 403 for this caller (`NotAGroupMemberError`): an
   * answer, never a failure of the call, carried as a code because the error CLASS does not cross a
   * port. Set by the error itself (`portCode`), read by {@link typedRefusalOf}; matched by
   * `isNotAGroupMember`, never by the error's name or message.
   */
  | 'not-a-group-member';

/** The refusal codes an error may carry itself, as `portCode`: the answers a caller acts on. */
const ERROR_PORT_CODES: readonly MlsHostRefusal[] = ['not-a-group-member'];

/**
 * The typed refusal a thrown error carries (`portCode`), or `null` for an ordinary failure. Read
 * where the member's throw is turned into an outcome, so the code crosses the port the error cannot.
 */
export function typedRefusalOf(error: unknown): MlsHostRefusal | null {
  const code = (error as { portCode?: unknown } | null)?.portCode;
  return typeof code === 'string' && (ERROR_PORT_CODES as readonly string[]).includes(code)
    ? (code as MlsHostRefusal)
    : null;
}

/**
 * What a call answers. `errorName` is the thrown error's `name` when the member threw (`failed`):
 * an error CLASS does not cross a port, so only its name and message do (wiki, "what crosses").
 */
export type MlsHostOutcome =
  | { ok: true; value: unknown }
  | { ok: false; refusal: MlsHostRefusal; detail: string; errorName?: string };

export type TabToHost =
  | {
      protocol: number;
      kind: 'hello';
      tabId: string;
      /**
       * The build this tab runs: SvelteKit's `version` (`$app/env`), the name `/_app/version.json`
       * carries, so it compares with the served build. A worker refuses a hello of another build
       * than its own compiled one (`other-build`).
       */
      build: string;
      tabLock: string;
      /** The account this tab is signed in as; a worker of another account refuses it. */
      accountKey: string;
    }
  | { protocol: number; kind: 'snapshot-request' }
  | {
      protocol: number;
      kind: 'call';
      id: number;
      op: MlsHostOp;
      args: unknown;
      basedOn: number;
    }
  /**
   * A presence frame the tab wants on the worker's gateway socket (only `presence.watch`). No answer:
   * a socket that cannot carry it makes the worker say `detach` to every tab.
   */
  | { protocol: number; kind: 'presence-send'; frame: string };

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
      outcome: MlsHostOutcome;
    }
  | { protocol: number; kind: 'protocol-mismatch'; expected: number; got: number }
  /** A gateway signal, not a snapshot change: unversioned and carrying no state ({@link MlsHostSignal}). */
  | { protocol: number; kind: 'signal'; signal: MlsHostSignal }
  /** A UI effect the worker's service asked for, not a snapshot change: unversioned ({@link MlsHostEffect}). */
  | { protocol: number; kind: 'effect'; effect: MlsHostEffect }
  /** What the worker's socket heard about presence ({@link PresenceHostEvent}): unversioned, applied as it comes. */
  | { protocol: number; kind: 'presence'; event: PresenceHostEvent }
  /**
   * The worker cannot serve this tab: its alive lock was refused (its death would be unprovable), or
   * the tab is of another account (the worker name was built wrong) or of another build (each build
   * is its own worker script, so a defect), or the scope cannot host one
   * (no Web Locks, or a worker not named for an account).
   */
  | {
      protocol: number;
      kind: 'unavailable';
      reason: 'alive-lock-refused' | 'other-account' | 'other-build' | 'not-hostable';
    };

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
