import {
  MLS_HOST_ALIVE_LOCK_PREFIX,
  MLS_HOST_PROTOCOL,
  MLS_HOST_TAB_LOCK_PREFIX,
  MLS_STATE_OWNER_LOCK,
  MLS_STATE_SERVING_LOCK,
  VIEW_BOUND_OPS,
  type HostChannel,
  type HostChannelMessage,
  type HostLocks,
  type HostPort,
  type DistributiveOmit,
  type HostToTab,
  type MlsHostChange,
  type MlsHostOp,
  type MlsHostSnapshot,
  type MlsHostMlsCall,
  type MlsHostOutcome,
  type MlsHostEffect,
  type MlsHostSignal,
  type PresenceHostEvent,
  type TabToHost,
} from './mlsHostProtocol';
import type { MlsHostCloseReason, MlsHostServiceRunner } from './mlsHostService';
import type { PresenceBridge } from './workerPresenceBridge';

/** What the host needs from its scope; injected so tests run two tabs over one lock model. */
export interface MlsHostCoreDeps {
  locks: HostLocks;
  log: (line: string) => void;
  /** Unique per worker instance: names its alive lock. */
  workerId: string;
  /**
   * The build this worker IS: the web build name compiled into its bundle (`VITE_WEB_BUILD`, the
   * name `/_app/version.json` serves), never learnt from a tab - each build is its own worker script.
   */
  build: string;
  /** The account this worker was named for; a tab of another account is refused. */
  accountKey: string;
  /** {@link MLS_HOST_CHANNEL}, shared with the workers of every build of this origin. */
  channel: HostChannel;
  /**
   * The build the server serves NOW (`/_app/version.json`, `staleBuild.ts`'s `readServedVersion`),
   * or `null` when it cannot be read - evidence about the network, never about the build.
   */
  readServedBuild: () => Promise<string | null>;
  /**
   * Runs the `mls` op on the worker's MLS service (`mlsHostService.ts`). Absent, an `mls` call is
   * answered `no-service`: the slice 1 and 2 worker has no client. Only an OWNER forwards to it.
   */
  service?: MlsHostServiceRunner;
  /**
   * Presence push of the worker's socket (`workerPresenceBridge.ts`): the tabs' watches go to the
   * socket through it, and a tab that attaches is told where push stands. Absent, a `presence-send`
   * is dropped with a line.
   */
  presence?: PresenceBridge;
}

/**
 * The worker side of the browser-wide MLS host: who owns the state, and the versioned snapshot tabs
 * draw from. Slices 1 and 2 of docs/wiki/frontend/mls-shared-worker.md - no MLS client yet.
 *
 * Its locks, in this order and never another:
 * 1. `canari-mls-worker-alive:<workerId>`, held for the worker's whole life. Every tab queues on it
 *    after `welcome`, and the browser grants that request exactly when this worker is gone - the
 *    proof of death, with no clock (a worker's `self.close()` measured in Chrome, Firefox and WebKit
 *    on 2026-12-06). Refused, the worker serves no tab (`unavailable`): its death would be unprovable.
 * 2. `canari-tab-leader`, requested (queued, never `ifAvailable`) BEFORE any state is loaded: a
 *    second worker, or an old build's leader tab, makes this one wait in `waiting-for-lock` with
 *    nothing loaded. One writer is proved by the lock, never assumed from the worker's uniqueness.
 * 3. `canari-tab-serving`, requested while holding (2). An old build's tab may STEAL (2) in a
 *    hand-over, but only while it holds (3) (`tabLeader.ts`, `takeHandedOverLead`); holding (3)
 *    closes that steal. The phase is `owner` only once BOTH are held, and a steal that still lands -
 *    its thief took (3) before this worker did - rejects (2) and ends ownership for good (`lost`).
 *
 * THE BUILD THE SERVER SERVES NOW DECIDES A DEPLOY WINDOW, NEVER AN ORDER OF VERSIONS (slice 2,
 * first adversarial review). A version order cannot hold: production may be rolled back to an older
 * release, and the lock queue grants in arrival order, not in version order. So:
 * - a worker whose build is not the served one never QUEUES for the locks (`superseded` at once):
 *   only a served build can ever be granted them;
 * - an owner that hears a waiter of the served build, while its own build is not, retires to it;
 * - a waiter told it is superseded stands down only if its OWN read of the served build says so - a
 *   stale or dead owner's word is not a fact.
 * The served build is read at each decision, never remembered. Unreadable (offline, a transport
 * failure) decides nothing: a starting worker then proceeds as the build its tab was just served
 * (the page that started it IS that evidence), and an owner keeps what it has.
 */
export class MlsHostCore {
  private readonly ports = new Set<HostPort>();
  private snapshot: MlsHostSnapshot = { version: 0, phase: 'waiting-for-lock' };
  private readonly aliveLock: string;
  private aliveHeld: Promise<boolean> | null = null;
  private releaseLocks: (() => void) | null = null;
  private readonly stopped: Promise<void>;
  /** Set once this worker queued for the locks: only a queued worker speaks or answers. */
  private queued = false;
  /** Withdraws the queued serving request when ownership ends before it is granted. */
  private servingWait = new AbortController();
  /** Withdraws the queued owner request when this waiter stands down. */
  private ownerWait = new AbortController();
  /** A re-election is deciding (it reads the served build): one at a time. */
  private reelecting = false;
  /** Lets go of the serving lock this worker holds; `null` when it holds none. */
  private releaseServing: (() => void) | null = null;
  /** Lets go of the owner lock this worker holds; `null` when it holds none. */
  private releaseOwner: (() => void) | null = null;

  constructor(private readonly deps: MlsHostCoreDeps) {
    this.aliveLock = `${MLS_HOST_ALIVE_LOCK_PREFIX}${deps.workerId}`;
    deps.service?.onWriterEnded((reason) => void this.abandonOwnership(reason));
    this.stopped = new Promise((resolve) => {
      this.releaseLocks = resolve;
    });
    deps.channel.addEventListener('message', (event) => {
      void this.hear(event.data as HostChannelMessage);
    });
  }

  /**
   * Takes the alive lock, then, if this build is the served one, queues for ownership. Resolves
   * `true` once the alive lock is held (a `welcome` names it, so it must exist first), `false` if
   * the browser refused it; ownership arrives later, as an update. Idempotent: a later call returns
   * the first's promise.
   */
  start(): Promise<boolean> {
    if (this.aliveHeld) return this.aliveHeld;
    this.deps.log(`[MLS-HOST] start worker=${this.deps.workerId} build=${this.deps.build}`);
    this.aliveHeld = new Promise<boolean>((settle) => {
      void this.deps.locks
        .request(this.aliveLock, {}, () => {
          settle(true);
          // Held until the worker ends: the browser releases it when the scope dies.
          return this.stopped;
        })
        .catch((error: unknown) => {
          // Without this lock no tab can prove this worker's death: accuse it, and never serve.
          this.deps.log(`[MLS-HOST] ERROR alive lock refused, serving no tab: ${String(error)}`);
          settle(false);
        });
    }).then((held) => {
      // Not awaited: the welcome must not wait on a network read. The verdict arrives as an update.
      if (held) void this.queueIfServed();
      return held;
    });
    return this.aliveHeld;
  }

  /** Queues for the locks only if the server serves this build (or cannot say). */
  private async queueIfServed(): Promise<void> {
    const served = await this.deps.readServedBuild();
    if (served !== null && served !== this.deps.build) {
      this.deps.log(
        `[MLS-HOST] the server serves ${served}, not this build ${this.deps.build}: never queuing`
      );
      this.change({ kind: 'phase', phase: 'superseded' });
      return;
    }
    if (served === null) {
      this.deps.log(
        '[MLS-HOST] the served build is unreadable: queuing as the build this tab was just served'
      );
    }
    this.queueForOwnership();
  }

  /** Queues on the owner lock, then the serving lock; both granted moves the phase to `owner`. */
  private queueForOwnership(): void {
    this.queued = true;
    this.deps.log('[MLS-HOST] queued for the state owner lock (no state loaded until granted)');
    void this.deps.locks
      .request(MLS_STATE_OWNER_LOCK, { signal: this.ownerWait.signal }, async () => {
        if (this.snapshot.phase !== 'waiting-for-lock') {
          this.deps.log(
            `[MLS-HOST] owner lock granted in phase ${this.snapshot.phase}: released at once`
          );
          return undefined;
        }
        // The grant is a decision: a build the server stopped serving since this worker queued
        // must not own, whatever the queue's arrival order. Unreadable decides nothing here either.
        const served = await this.deps.readServedBuild();
        if (this.snapshot.phase !== 'waiting-for-lock') return undefined;
        if (served !== null && served !== this.deps.build) {
          this.deps.log(
            `[MLS-HOST] owner lock granted, but the server serves ${served}: standing down`
          );
          this.ownerWait.abort();
          this.change({ kind: 'phase', phase: 'superseded' });
          return undefined;
        }
        this.deps.log('[MLS-HOST] state owner lock granted; taking the serving lock');
        this.takeServingLock();
        // Held until the worker ends, or until it retires to the served build.
        return Promise.race([
          this.stopped,
          new Promise<void>((release) => {
            this.releaseOwner = release;
          }),
        ]);
      })
      .catch((error: unknown) => {
        if (this.ownerWait.signal.aborted) {
          this.deps.log(`[MLS-HOST] owner lock wait withdrawn (phase ${this.snapshot.phase})`);
          return;
        }
        // Rejected while held: stolen. Rejected while queued: never ours. Either way, never owner.
        this.deps.log(`[MLS-HOST] ERROR state owner lock taken from this worker: ${String(error)}`);
        this.servingWait.abort();
        this.releaseServing?.();
        this.releaseServing = null;
        if (this.snapshot.phase !== 'lost') this.change({ kind: 'phase', phase: 'lost' });
        void this.closeLostService();
      });
    this.announce('successor-waiting');
  }

  /**
   * Asks the hand-over question again, on an EVENT (a new tab, the scope back `online`), never on a
   * timer: a waiter announces itself, an owner announces itself so every waiter answers. A decision
   * a failed or stale read left undecided is retaken here; a worker that never queued says nothing.
   */
  nudge(why: string): void {
    if (!this.queued) return;
    const phase = this.snapshot.phase;
    if (phase !== 'waiting-for-lock' && phase !== 'owner') return;
    this.deps.log(`[MLS-HOST] asks again (${why})`);
    this.announce(phase === 'owner' ? 'owner' : 'successor-waiting');
  }

  /** Posts this worker's build on the channel, as a waiter or as the new owner. */
  private announce(kind: 'successor-waiting' | 'owner'): void {
    this.deps.log(`[MLS-HOST] announces ${kind} build=${this.deps.build}`);
    this.deps.channel.postMessage({
      kind,
      workerId: this.deps.workerId,
      build: this.deps.build,
    });
  }

  /**
   * What another worker said on the channel. Only a QUEUED worker listens (one that never queued -
   * its build not served, its alive lock refused, no hello yet - has nothing to offer). The owner
   * decides a hand-over from the served build; a waiter answers an owner's announcement by
   * announcing itself again, and stands down only on its own read of the served build.
   */
  private async hear(message: HostChannelMessage): Promise<void> {
    if (!message || message.workerId === this.deps.workerId || !this.queued) return;
    switch (message.kind) {
      case 'successor-waiting': {
        if (this.snapshot.phase !== 'owner') return;
        const served = await this.deps.readServedBuild();
        // Read again after the wait: the phase may have moved while the server answered.
        if (this.snapshot.phase !== 'owner') return;
        if (served === null) {
          this.deps.log(`[MLS-HOST] a waiter of ${message.build}: served build unreadable, kept`);
        } else if (served === message.build && served !== this.deps.build) {
          this.deps.log(`[MLS-HOST] the served build ${served} waits: retiring`);
          await this.retire('handed-over');
        } else if (served === this.deps.build && message.build !== this.deps.build) {
          this.deps.log(`[MLS-HOST] a waiter of ${message.build}, not served: telling it`);
          this.deps.channel.postMessage({
            kind: 'superseded',
            to: message.workerId,
            workerId: this.deps.workerId,
            build: this.deps.build,
          });
        } else {
          this.deps.log(`[MLS-HOST] a waiter of ${message.build}: neither displaces`);
        }
        return;
      }
      case 'owner':
        if (this.snapshot.phase === 'waiting-for-lock') this.announce('successor-waiting');
        return;
      case 'superseded': {
        if (message.to !== this.deps.workerId || this.snapshot.phase !== 'waiting-for-lock') return;
        const served = await this.deps.readServedBuild();
        if (this.snapshot.phase !== 'waiting-for-lock') return;
        if (served === null || served === this.deps.build) {
          this.deps.log(
            `[MLS-HOST] told superseded, but the served build is ${served ?? 'unreadable'}: keeps waiting`
          );
          return;
        }
        this.deps.log(`[MLS-HOST] the server serves ${served}: standing down`);
        this.change({ kind: 'phase', phase: 'superseded' });
        this.ownerWait.abort();
        this.servingWait.abort();
        this.releaseOwner?.();
        this.releaseOwner = null;
        return;
      }
      default:
        this.deps.log(
          `[MLS-HOST] ERROR unknown channel message ${String((message as { kind?: unknown }).kind)}`
        );
    }
  }

  /**
   * Hands ownership to the served build: nothing new starts (the phase leaves `owner`, so every new
   * `mls` call is refused `not-owner`), in-flight work settles and the service is DESTROYED (gate 2
   * of docs/wiki/frontend/mls-shared-worker.md: a member still running a commit while the successor
   * took the locks would be two writers), and only then are both locks released, the leader lock
   * first. The two go in the same turn, so the serving lock is briefly free behind a free leader
   * lock; that window is harmless only because no old build's tab can hold a granted hand-over while
   * a worker owns (a hand-over is granted by a leader TAB, and the leader is this worker). The queued
   * successor takes the leader lock, then the serving lock. A drain a member never ends keeps the
   * locks held, visibly (`retiring`) and never a clock: no second writer is the point.
   */
  private async retire(reason: Exclude<MlsHostCloseReason, 'lost'> = 'handed-over'): Promise<void> {
    this.change({ kind: 'phase', phase: 'retiring' });
    this.deps.log(`[MLS-HOST] retiring (${reason}): draining the service before the locks move`);
    try {
      await this.deps.service?.close(reason);
    } catch (error) {
      // `close` never rejects by contract; a custom runner that does must not pin the locks.
      this.deps.log(`[MLS-HOST] ERROR closing the service threw: ${String(error)}`);
    }
    this.releaseOwner?.();
    this.releaseOwner = null;
    this.releaseServing?.();
    this.releaseServing = null;
    // A steal that landed while draining already made this worker `lost`.
    if (this.snapshot.phase === 'retiring') this.change({ kind: 'phase', phase: 'retired' });
  }

  /**
   * The lock was STOLEN (an old build's tab won a hand-over, or the request was rejected while
   * queued): another writer may exist from now on, so this worker's service must not write again -
   * not even a final checkpoint. It is destroyed at once (no drain, no flush), which latches every
   * write, and the worker stays `lost` until a member's act re-elects it ({@link reelect}). Never rejects.
   */
  private async closeLostService(): Promise<void> {
    try {
      await this.deps.service?.close('lost');
    } catch (error) {
      this.deps.log(`[MLS-HOST] ERROR closing a lost worker's service threw: ${String(error)}`);
    }
  }

  /**
   * The service ended its own writing (a state write the disk refused as stale: another writer
   * exists, so this worker is no longer THE writer). In a page that ends the document by reloading
   * it; a worker has no reload, and staying `owner` while latched would keep every tab served by a
   * worker that persists nothing, silently, while ratchet advances never reach the disk. So it says
   * so at error, leaves `owner` (every tab hears the phase change in this turn and every new call
   * is refused `not-owner`), and gives the locks up through the one retirement path. Only an
   * owner has anything to give up. The worker has no successor of its own build, so it re-elects
   * ITSELF at the next member act ({@link reelect}) - an event, never a timer: a worker that
   * re-queued by itself would loop on a cause that persists.
   */
  private async abandonOwnership(reason: string): Promise<void> {
    if (this.snapshot.phase !== 'owner') {
      this.deps.log(
        `[MLS-HOST] the service ended its writing (${reason}) in phase ${this.snapshot.phase}: nothing to give up`
      );
      return;
    }
    this.deps.log(
      `[MLS-HOST] ERROR the service ended its writing (${reason}): giving up ownership, the tabs hear it by the phase (a retired worker of the served build has no same-build successor)`
    );
    await this.retire('writer-ended');
  }

  /**
   * A worker that is out of the race - `retired` (to the served build, or because its writer ended),
   * `lost` (its lock was stolen) or `superseded` (the server served another build) - outlives its
   * cause when a tab still keeps it alive: the thief tab closed, the server was rolled back to this
   * build, the stale writer is gone. So a member's act is the event to try again: a tab attaching
   * (`hello`), or a tab's `mls` call on a worker that is not the owner. NEVER a timer - a worker that
   * re-queued by itself would loop on a cause that persists.
   *
   * It reads the served build FRESH (an unreadable answer keeps a `retired` or `superseded` worker
   * where it is: unknown is not served), and only if its build is still not served does it stay. Then, once its previous service
   * is DESTROYED (the runner refuses while a close still runs), it goes back to `waiting-for-lock`,
   * queues like a new worker - behind any writer still holding the locks - and builds a FRESH
   * service, loaded from disk, when it owns them.
   */
  private async reelect(why: string): Promise<void> {
    const phase = this.snapshot.phase;
    if (phase !== 'retired' && phase !== 'lost' && phase !== 'superseded') return;
    if (this.reelecting) return;
    this.reelecting = true;
    try {
      const served = await this.deps.readServedBuild();
      // The phase may have moved while the server answered.
      if (this.snapshot.phase !== phase) return;
      // AN UNREADABLE ANSWER (null) KEEPS A `retired` OR `superseded` WORKER OUT: both were put there
      // because this build is not the one served, and "unknown" is not "served again" - the next
      // member's act asks again. A `lost` worker lost a LOCK, not its build, so it re-queues anyway.
      if (served === null && phase !== 'lost') {
        this.deps.log(`[MLS-HOST] not re-electing (${why}): the served build could not be read`);
        return;
      }
      if (served !== null && served !== this.deps.build) {
        this.deps.log(
          `[MLS-HOST] not re-electing (${why}): the server serves ${served}, not this build`
        );
        return;
      }
      if (this.deps.service && !this.deps.service.reopen()) {
        this.deps.log(
          `[MLS-HOST] not re-electing (${why}): the previous service is not destroyed yet`
        );
        return;
      }
      this.deps.log(`[MLS-HOST] re-electing from ${phase} (${why})`);
      this.queued = false;
      this.ownerWait = new AbortController();
      this.servingWait = new AbortController();
      this.change({ kind: 'phase', phase: 'waiting-for-lock' });
      void this.queueIfServed();
    } finally {
      this.reelecting = false;
    }
  }

  /** The second half of ownership: the lock a hand-over steal needs. */
  private takeServingLock(): void {
    void this.deps.locks
      .request(MLS_STATE_SERVING_LOCK, { signal: this.servingWait.signal }, () => {
        if (this.snapshot.phase !== 'waiting-for-lock') {
          this.deps.log(
            `[MLS-HOST] serving lock granted in phase ${this.snapshot.phase}: released at once`
          );
          return undefined;
        }
        this.deps.log('[MLS-HOST] serving lock granted: this worker is the only writer');
        this.change({ kind: 'phase', phase: 'owner' });
        this.announce('owner');
        // Held until the worker ends, or until ownership ends (a lost worker blocks no one).
        return Promise.race([
          this.stopped,
          new Promise<void>((release) => {
            this.releaseServing = release;
          }),
        ]);
      })
      .catch((error: unknown) => {
        if (this.servingWait.signal.aborted) {
          this.deps.log(`[MLS-HOST] serving lock wait withdrawn (phase ${this.snapshot.phase})`);
          return;
        }
        this.deps.log(`[MLS-HOST] ERROR serving lock refused: ${String(error)}`);
      });
  }

  /** Releases both locks: for tests, and for a worker that closes itself (`self.close()`). */
  stop(): void {
    this.deps.log(`[MLS-HOST] stop worker=${this.deps.workerId}`);
    this.releaseLocks?.();
    this.releaseLocks = null;
  }

  /** The current snapshot, copied. */
  currentSnapshot(): MlsHostSnapshot {
    return { ...this.snapshot };
  }

  /**
   * Hands one gateway SIGNAL to every attached tab (`gateway-open`, a live game's frame): the
   * worker holds the socket, so no tab does, and what a screen needs from it arrives over the same
   * ordered port as the updates. Not a snapshot change and not versioned: a signal means "ask the
   * server again", carries no state, and a tab that attaches later has nothing to catch up on. One
   * port that cannot take it (closed under us) never starves the others.
   */
  broadcastSignal(signal: MlsHostSignal): void {
    this.deps.log(`[MLS-HOST] signal ${signal.kind} to ${this.ports.size} tab(s)`);
    for (const port of this.ports) {
      try {
        this.post(port, { kind: 'signal', signal });
      } catch (error) {
        this.deps.log(
          `[MLS-HOST] ERROR signal ${signal.kind} could not be posted: ${String(error)}`
        );
      }
    }
  }

  /**
   * Hands one UI EFFECT the service asked its environment for (`mlsServiceEnvironment.ts`) to every
   * attached tab: the worker has no screen, so a toast, a reachability note or a group label refresh
   * is told to the tabs, over the same ordered port as the updates. Unversioned, carrying no state;
   * one port that cannot take it never starves the others, and with no tab attached it is dropped
   * with a line (nobody is there to draw it).
   */
  broadcastEffect(effect: MlsHostEffect): void {
    this.deps.log(`[MLS-HOST] effect ${effect.kind} to ${this.ports.size} tab(s)`);
    for (const port of this.ports) {
      try {
        this.post(port, { kind: 'effect', effect });
      } catch (error) {
        this.deps.log(
          `[MLS-HOST] ERROR effect ${effect.kind} could not be posted: ${String(error)}`
        );
      }
    }
  }

  /**
   * Hands what the worker's socket heard about presence to every attached tab
   * ({@link PresenceHostEvent}): the page's store, not the worker, applies it. Unversioned; one port
   * that cannot take it never starves the others.
   */
  broadcastPresence(event: PresenceHostEvent): void {
    this.deps.log(`[MLS-HOST] presence ${event.t} to ${this.ports.size} tab(s)`);
    for (const port of this.ports) {
      try {
        this.post(port, { kind: 'presence', event });
      } catch (error) {
        this.deps.log(`[MLS-HOST] ERROR presence ${event.t} could not be posted: ${String(error)}`);
      }
    }
  }

  /** Registers a tab's port (the worker's `connect` event). */
  connect(port: HostPort): void {
    this.deps.log(`[MLS-HOST] tab connected (${this.ports.size + 1} port(s))`);
    port.onmessage = (event) => {
      void this.receive(port, event.data as TabToHost);
    };
    port.start?.();
  }

  /** Applies one change: the version moves by exactly one, and every tab hears it in this turn. */
  private change(change: MlsHostChange): void {
    const version = this.snapshot.version + 1;
    if (change.kind === 'phase') this.snapshot = { ...this.snapshot, phase: change.phase, version };
    this.deps.log(`[MLS-HOST] v${version} ${change.kind}=${JSON.stringify(change)}`);
    for (const port of this.ports) this.post(port, { kind: 'update', version, change });
  }

  private post(port: HostPort, message: DistributiveOmit<HostToTab, 'protocol'>): void {
    port.postMessage({ protocol: MLS_HOST_PROTOCOL, ...message });
  }

  private async receive(port: HostPort, message: TabToHost): Promise<void> {
    if (message?.protocol !== MLS_HOST_PROTOCOL) {
      // Two builds never share a worker (content-hashed URL): this is a defect, said once per message.
      this.deps.log(
        `[MLS-HOST] ERROR protocol mismatch: expected ${MLS_HOST_PROTOCOL}, got ${String(message?.protocol)}`
      );
      this.post(port, {
        kind: 'protocol-mismatch',
        expected: MLS_HOST_PROTOCOL,
        got: Number(message?.protocol),
      });
      return;
    }
    switch (message.kind) {
      case 'hello': {
        // A tab of another account must never be served this account's state. The worker is named
        // per account, so reaching here is a name built wrong: refused, and the key is not logged.
        if (message.accountKey !== this.deps.accountKey) {
          this.deps.log(
            `[MLS-HOST] ERROR hello tab=${message.tabId} is of another account: refused`
          );
          this.post(port, { kind: 'unavailable', reason: 'other-account' });
          return;
        }
        // Each build is its own worker script, so a tab of another build here is a defect: refused,
        // since this worker would serve it code and a served-build verdict that are not its own.
        if (message.build !== this.deps.build) {
          this.deps.log(
            `[MLS-HOST] ERROR a tab of build ${message.build} reached the worker of build ${this.deps.build}: refused`
          );
          this.post(port, { kind: 'unavailable', reason: 'other-build' });
          return;
        }
        // The alive lock must be held before a tab is told its name.
        if (!(await this.start())) {
          this.deps.log(`[MLS-HOST] hello tab=${message.tabId} answered unavailable`);
          this.post(port, { kind: 'unavailable', reason: 'alive-lock-refused' });
          return;
        }
        void this.reelect(`hello of tab ${message.tabId}`);
        this.ports.add(port);
        this.watchTab(port, message.tabId, message.tabLock);
        this.deps.log(`[MLS-HOST] hello tab=${message.tabId} build=${message.build}`);
        // Registered and answered in ONE turn: no update can fall between the snapshot and the port.
        this.post(port, {
          kind: 'welcome',
          workerId: this.deps.workerId,
          build: this.deps.build,
          aliveLock: this.aliveLock,
          snapshot: this.currentSnapshot(),
        });
        // The hello of the gateway socket came once, before this tab: tell it push is available.
        const presence = this.deps.presence?.stateFor();
        if (presence) this.post(port, { kind: 'presence', event: presence });
        // A new tab is a fact worth asking again on: a hand-over a failed read left undecided.
        this.nudge(`hello of tab ${message.tabId}`);
        return;
      }
      case 'snapshot-request':
        this.deps.log(`[MLS-HOST] snapshot requested at v${this.snapshot.version}`);
        this.post(port, { kind: 'snapshot', snapshot: this.currentSnapshot() });
        return;
      case 'call':
        void this.runCall(port, message.id, message.op, message.args, message.basedOn);
        return;
      case 'presence-send':
        if (!this.ports.has(port) || !this.deps.presence) {
          this.deps.log('[MLS-HOST] a presence frame was dropped: no welcomed tab or no bridge');
          return;
        }
        await this.deps.presence.watchFrom(port, message.frame);
        return;
      default:
        this.deps.log(
          `[MLS-HOST] ERROR unknown message kind ${String((message as { kind?: unknown }).kind)}`
        );
    }
  }

  /**
   * Queues on the tab's own lock, which the tab holds while attached: the grant means the tab
   * closed, crashed or was discarded, and its port leaves the broadcast. A fact, never a goodbye
   * that a dying tab cannot send.
   */
  private watchTab(port: HostPort, tabId: string, tabLock: string): void {
    if (!tabLock.startsWith(MLS_HOST_TAB_LOCK_PREFIX)) {
      this.deps.log(`[MLS-HOST] ERROR tab ${tabId} named no tab lock: its departure is unprovable`);
      return;
    }
    void this.deps.locks
      .request(tabLock, {}, () => {
        this.ports.delete(port);
        this.deps.presence?.tabGone(port);
        this.deps.log(`[MLS-HOST] tab ${tabId} gone (${this.ports.size} port(s))`);
        // THE LAST TAB LEAVING IS THE WORKER'S `pagehide`: a worker lives while it has clients, and
        // the page's lifecycle flush (`mlsStatePersisterLifecycle.ts`) has no document here. The
        // fact is the lock's grant, never a goodbye; best effort, as the page's flush is.
        if (this.ports.size === 0 && this.snapshot.phase === 'owner') {
          void this.deps.service?.flush('the last tab left');
        }
      })
      .catch((error: unknown) => {
        this.deps.log(`[MLS-HOST] ERROR tab ${tabId} lock watch failed: ${String(error)}`);
      });
  }

  /** Accepts, then answers. Every branch answers: a call is never left without a result. */
  private async runCall(
    port: HostPort,
    id: number,
    op: MlsHostOp,
    args: unknown,
    basedOn: number
  ): Promise<void> {
    if (!this.ports.has(port)) {
      // A port refused at hello (other account or build, alive lock refused) is no tab of this worker.
      this.deps.log(`[MLS-HOST] call ${id} ${op} refused: its port has no welcome`);
      this.post(port, {
        kind: 'result',
        id,
        version: this.snapshot.version,
        outcome: {
          ok: false,
          refusal: 'not-attached',
          detail: 'no welcome was given to this port',
        },
      });
      return;
    }
    this.post(port, { kind: 'accepted', id });
    const version = this.snapshot.version;
    if (VIEW_BOUND_OPS.has(op) && basedOn !== version) {
      this.deps.log(`[MLS-HOST] call ${id} ${op} refused: based on v${basedOn}, now v${version}`);
      this.post(port, {
        kind: 'result',
        id,
        version,
        outcome: {
          ok: false,
          refusal: 'stale-view',
          detail: `based on v${basedOn}, now v${version}`,
        },
      });
      return;
    }
    if (op === 'describe') {
      this.post(port, {
        kind: 'result',
        id,
        version,
        outcome: {
          ok: true,
          value: {
            workerId: this.deps.workerId,
            phase: this.snapshot.phase,
            tabs: this.ports.size,
          },
        },
      });
      return;
    }
    if (op === 'mls') {
      await this.runMlsCall(port, id, args);
      return;
    }
    this.deps.log(`[MLS-HOST] ERROR call ${id}: unknown op ${String(op)}`);
    this.post(port, {
      kind: 'result',
      id,
      version,
      outcome: { ok: false, refusal: 'unknown-op', detail: String(op) },
    });
  }

  /**
   * The `mls` op: one member of the host interface run on the worker's MLS service. Refused
   * `not-owner` unless this worker holds both locks (so a waiting worker loads and runs nothing),
   * and `no-service` where no service was wired. The result's version is the one NOW: the member may
   * have moved the snapshot while it ran. A result the port cannot clone is answered `ran-unanswered` (the member RAN, so it is never retried blindly).
   */
  private async runMlsCall(port: HostPort, id: number, args: unknown): Promise<void> {
    const answer = (outcome: MlsHostOutcome): void => {
      const message = { kind: 'result' as const, id, version: this.snapshot.version, outcome };
      try {
        this.post(port, message);
      } catch (error) {
        // `postMessage` threw (the value does not structured-clone): the call is still answered.
        this.deps.log(`[MLS-HOST] ERROR call ${id} result could not be posted: ${String(error)}`);
        this.post(port, {
          ...message,
          outcome: {
            ok: false,
            refusal: 'ran-unanswered',
            detail: 'the member ran; its result does not cross the port',
            errorName: (error as Error)?.name,
          },
        });
      }
    };
    const refuse = (refusal: 'not-owner' | 'no-service' | 'unknown-op', detail: string): void => {
      this.deps.log(`[MLS-HOST] call ${id} mls refused ${refusal}: ${detail}`);
      answer({ ok: false, refusal, detail });
    };
    if (this.snapshot.phase !== 'owner') {
      // The call of a tab that kept its view of a worker that is out of the race is the member's act
      // that re-elects it (a single open tab sends no `hello`): this call is refused, nothing ran,
      // and the tab asks again once the phase says `owner`.
      void this.reelect('mls call of a tab');
      return refuse('not-owner', `phase ${this.snapshot.phase}`);
    }
    if (!this.deps.service) return refuse('no-service', 'this worker has no MLS service');
    const call = args as Partial<MlsHostMlsCall> | null;
    if (typeof call?.member !== 'string' || !Array.isArray(call.args)) {
      return refuse('unknown-op', 'malformed mls call');
    }
    try {
      answer(await this.deps.service.run({ member: call.member, args: call.args }, port));
    } catch (error) {
      // The runner answers every failure itself; one that rejects anyway (a runner of another
      // shape) must still answer, or the tab waits for ever on a call nobody will finish.
      this.deps.log(
        `[MLS-HOST] ERROR call ${id} mls: the service runner rejected: ${String(error)}`
      );
      answer({
        ok: false,
        refusal: 'failed',
        detail: String(error),
        errorName: error instanceof Error ? error.name : undefined,
      });
    }
  }
}
