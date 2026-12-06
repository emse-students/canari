import {
  MLS_HOST_ALIVE_LOCK_PREFIX,
  MLS_HOST_PROTOCOL,
  MLS_HOST_TAB_LOCK_PREFIX,
  MLS_STATE_OWNER_LOCK,
  MLS_STATE_SERVING_LOCK,
  VIEW_BOUND_OPS,
  type HostLocks,
  type HostPort,
  type DistributiveOmit,
  type HostToTab,
  type MlsHostChange,
  type MlsHostOp,
  type MlsHostSnapshot,
  type TabToHost,
} from './mlsHostProtocol';

/** What the host needs from its scope; injected so tests run two tabs over one lock model. */
export interface MlsHostCoreDeps {
  locks: HostLocks;
  log: (line: string) => void;
  /** Unique per worker instance: names its alive lock. */
  workerId: string;
  /** The app version this worker was built as. */
  build: string;
}

/**
 * The worker side of the browser-wide MLS host: who owns the state, and the versioned snapshot tabs
 * draw from. Slice 1 of docs/wiki/frontend/mls-shared-worker.md - no MLS client yet.
 *
 * Its locks, in this order and never another:
 * 1. `canari-mls-worker-alive:<workerId>`, held for the worker's whole life. Every tab queues on it
 *    after `welcome`, and the browser grants that request exactly when this worker is gone - the
 *    proof of death, with no clock (a worker's `self.close()` measured in Chrome, Firefox and WebKit
 *    on 2026-12-06). Refused, the worker serves no tab (`unavailable`): its death would be unprovable.
 * 2. `canari-tab-leader`, requested (queued, never `ifAvailable`) BEFORE any state is loaded: a
 *    second worker of another build, or an old build's leader tab, makes this one wait in
 *    `waiting-for-lock` with nothing loaded. One writer is proved by the lock, never assumed from
 *    the worker's uniqueness.
 * 3. `canari-tab-serving`, requested while holding (2). An old build's tab may STEAL (2) in a
 *    hand-over, but only while it holds (3) (`tabLeader.ts`, `takeHandedOverLead`); holding (3)
 *    closes that steal. The phase is `owner` only once BOTH are held, and a steal that still lands -
 *    its thief took (3) before this worker did - rejects (2) and ends ownership for good (`lost`).
 */
export class MlsHostCore {
  private readonly ports = new Set<HostPort>();
  private snapshot: MlsHostSnapshot = { version: 0, phase: 'waiting-for-lock' };
  private readonly aliveLock: string;
  private aliveHeld: Promise<boolean> | null = null;
  private releaseLocks: (() => void) | null = null;
  private readonly stopped: Promise<void>;
  /** Withdraws the queued serving request when ownership is lost before it is granted. */
  private readonly servingWait = new AbortController();
  /** Lets go of the serving lock this worker holds; `null` when it holds none. */
  private releaseServing: (() => void) | null = null;

  constructor(private readonly deps: MlsHostCoreDeps) {
    this.aliveLock = `${MLS_HOST_ALIVE_LOCK_PREFIX}${deps.workerId}`;
    this.stopped = new Promise((resolve) => {
      this.releaseLocks = resolve;
    });
  }

  /**
   * Takes the alive lock, then queues for ownership. Resolves `true` once the alive lock is held (a
   * `welcome` names it, so it must exist first), `false` if the browser refused it; ownership
   * arrives later, as an update. Idempotent: a second call returns the first's promise.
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
      if (held) this.queueForOwnership();
      return held;
    });
    return this.aliveHeld;
  }

  /** Queues on the owner lock, then the serving lock; both granted moves the phase to `owner`. */
  private queueForOwnership(): void {
    this.deps.log('[MLS-HOST] queued for the state owner lock (no state loaded until granted)');
    void this.deps.locks
      .request(MLS_STATE_OWNER_LOCK, {}, () => {
        this.deps.log('[MLS-HOST] state owner lock granted; taking the serving lock');
        this.takeServingLock();
        return this.stopped;
      })
      .catch((error: unknown) => {
        // Rejected while held: stolen. Rejected while queued: never ours. Either way, never owner.
        this.deps.log(`[MLS-HOST] ERROR state owner lock taken from this worker: ${String(error)}`);
        this.servingWait.abort();
        this.releaseServing?.();
        this.releaseServing = null;
        if (this.snapshot.phase !== 'lost') this.change({ kind: 'phase', phase: 'lost' });
      });
  }

  /** The second half of ownership: the lock a hand-over steal needs. */
  private takeServingLock(): void {
    void this.deps.locks
      .request(MLS_STATE_SERVING_LOCK, { signal: this.servingWait.signal }, () => {
        if (this.snapshot.phase === 'lost') {
          this.deps.log('[MLS-HOST] serving lock granted after ownership was lost: released');
          return undefined;
        }
        this.deps.log('[MLS-HOST] serving lock granted: this worker is the only writer');
        this.change({ kind: 'phase', phase: 'owner' });
        // Held until the worker ends, or until ownership is lost (a lost worker blocks no one).
        return Promise.race([
          this.stopped,
          new Promise<void>((release) => {
            this.releaseServing = release;
          }),
        ]);
      })
      .catch((error: unknown) => {
        if (this.servingWait.signal.aborted) {
          this.deps.log('[MLS-HOST] serving lock wait withdrawn: ownership was lost');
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
        // The alive lock must be held before a tab is told its name.
        if (!(await this.start())) {
          this.deps.log(`[MLS-HOST] hello tab=${message.tabId} answered unavailable`);
          this.post(port, { kind: 'unavailable', reason: 'alive lock refused' });
          return;
        }
        this.ports.add(port);
        this.watchTab(port, message.tabId, message.tabLock);
        this.deps.log(`[MLS-HOST] hello tab=${message.tabId} build=${message.build}`);
        if (message.build !== this.deps.build) {
          this.deps.log(
            `[MLS-HOST] ERROR a tab of build ${message.build} reached the worker of build ${this.deps.build}`
          );
        }
        // Registered and answered in ONE turn: no update can fall between the snapshot and the port.
        this.post(port, {
          kind: 'welcome',
          workerId: this.deps.workerId,
          build: this.deps.build,
          aliveLock: this.aliveLock,
          snapshot: this.currentSnapshot(),
        });
        return;
      }
      case 'snapshot-request':
        this.deps.log(`[MLS-HOST] snapshot requested at v${this.snapshot.version}`);
        this.post(port, { kind: 'snapshot', snapshot: this.currentSnapshot() });
        return;
      case 'call':
        this.runCall(port, message.id, message.op, message.basedOn);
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
        this.deps.log(`[MLS-HOST] tab ${tabId} gone (${this.ports.size} port(s))`);
      })
      .catch((error: unknown) => {
        this.deps.log(`[MLS-HOST] ERROR tab ${tabId} lock watch failed: ${String(error)}`);
      });
  }

  /** Accepts, then answers. Every branch answers: a call is never left without a result. */
  private runCall(port: HostPort, id: number, op: MlsHostOp, basedOn: number): void {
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
    this.deps.log(`[MLS-HOST] ERROR call ${id}: unknown op ${String(op)}`);
    this.post(port, {
      kind: 'result',
      id,
      version,
      outcome: { ok: false, refusal: 'unknown-op', detail: String(op) },
    });
  }
}
