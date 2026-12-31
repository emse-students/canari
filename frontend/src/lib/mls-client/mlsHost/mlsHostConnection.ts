import {
  MLS_HOST_PROTOCOL,
  MLS_HOST_TAB_LOCK_PREFIX,
  type HostLocks,
  type HostPort,
  type DistributiveOmit,
  type HostToTab,
  type MlsHostOp,
  type MlsHostRefusal,
  type MlsHostEffect,
  type PresenceHostEvent,
  type MlsHostSignal,
  type MlsHostSnapshot,
  type TabToHost,
} from './mlsHostProtocol';
import { noteGroupTreeChanged } from '$lib/utils/chat/groupTreeMembers';

/** Why a worker would not open a view for this tab: a TYPE carries it, never the message. */
export type MlsHostUnavailableReason =
  | Extract<HostToTab, { kind: 'unavailable' }>['reason']
  | 'protocol-mismatch'
  | 'closed'
  | 'worker-failed-to-load';

/** The worker refused this tab; `reason` is what a caller branches on. */
export class MlsHostUnavailableError extends Error {
  constructor(readonly reason: MlsHostUnavailableReason) {
    super(`mls host unavailable: ${reason}`);
    this.name = 'MlsHostUnavailableError';
  }
}

/**
 * What a call answers. Beyond the worker's refusals: `not-open`, a call before the welcome (a tab
 * that has drawn nothing has no view to act on); `tab-closed`, a call still open when this tab left.
 */
export type MlsHostCallOutcome =
  | { ok: true; value: unknown }
  | {
      ok: false;
      refusal: MlsHostRefusal | 'not-open' | 'tab-closed';
      detail: string;
      errorName?: string;
    };

/** A call a tab has sent and not had answered: what the member's waiting gesture is waiting on. */
export interface PendingHostCall {
  id: number;
  op: MlsHostOp;
  /**
   * The worker's handler started it: what the member is shown while it runs ("busy: <op>"), read
   * from state the moment a gesture waits on it. Never evidence that an unaccepted call did not run.
   */
  accepted: boolean;
}

export interface MlsHostConnectionDeps {
  port: HostPort;
  locks: HostLocks;
  log: (line: string) => void;
  tabId: string;
  build: string;
  /** The account this tab is signed in as: a worker of another account refuses the hello. */
  accountKey: string;
  /** The worker is proved gone (its alive lock was granted to this tab). */
  onWorkerGone?: () => void;
}

/**
 * A tab's view over the browser-wide MLS worker: the snapshot it draws from, the calls it has made,
 * and the proof that the worker died. Slice 1 of docs/wiki/frontend/mls-shared-worker.md.
 *
 * The view rules, by version and never by clock: an update whose version is the next one is applied,
 * an older one is already in the snapshot and dropped, and a GAP (impossible on an ordered port) is
 * accused and answered by asking a fresh snapshot.
 */
export class MlsHostConnection {
  private snapshotNow: MlsHostSnapshot | null = null;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    PendingHostCall & { settle: (outcome: MlsHostCallOutcome) => void }
  >();
  private readonly listeners = new Set<(snapshot: MlsHostSnapshot) => void>();
  private readonly signalListeners = new Set<(signal: MlsHostSignal) => void>();
  private readonly effectListeners = new Set<(effect: MlsHostEffect) => void>();
  private readonly presenceListeners = new Set<(event: PresenceHostEvent) => void>();
  /** Whether the worker last said push is available: a listener bound later is told at once. */
  private presenceAttached = false;
  private welcome: ((message: Extract<HostToTab, { kind: 'welcome' }>) => void) | null = null;
  private refuse: ((error: Error) => void) | null = null;
  private readonly aliveWatch = new AbortController();
  /** Ends this tab's own lock, which the worker watches to drop the port. */
  private releaseTabLock: (() => void) | null = null;
  private gone = false;
  private closed = false;

  constructor(private readonly deps: MlsHostConnectionDeps) {
    deps.port.onmessage = (event) => this.receive(event.data as HostToTab);
    deps.port.start?.();
  }

  /**
   * Takes this tab's own lock, says hello, waits for the welcome, then queues on the worker's alive
   * lock. Resolves with the first snapshot. The queue is entered only after the welcome, which the
   * worker sends only once it holds that lock, so the request can only be granted by its death.
   * Rejects on `unavailable` (a worker that cannot prove its death serves nobody) and on a protocol
   * mismatch.
   */
  async open(): Promise<MlsHostSnapshot> {
    this.deps.log(`[MLS-HOST] tab ${this.deps.tabId} connecting (build ${this.deps.build})`);
    const tabLock = `${MLS_HOST_TAB_LOCK_PREFIX}${this.deps.tabId}`;
    await new Promise<void>((held, refused) => {
      void this.deps.locks
        .request(tabLock, {}, () => {
          held();
          return new Promise<void>((release) => {
            this.releaseTabLock = release;
          });
        })
        .catch((error: unknown) => {
          // Without it the worker could never learn this tab left: no hello is sent.
          this.deps.log(`[MLS-HOST] ERROR this tab's lock was refused: ${String(error)}`);
          refused(error);
        });
    });
    // Closed while waiting for its own lock: let it go, and send no hello for a view nobody wants.
    if (this.closed) {
      this.releaseTabLock?.();
      this.releaseTabLock = null;
      throw new MlsHostUnavailableError('closed');
    }
    const welcome = await new Promise<Extract<HostToTab, { kind: 'welcome' }>>(
      (resolve, reject) => {
        this.welcome = resolve;
        this.refuse = reject;
        this.send({
          kind: 'hello',
          tabId: this.deps.tabId,
          build: this.deps.build,
          tabLock,
          accountKey: this.deps.accountKey,
        });
      }
    );
    this.deps.log(
      `[MLS-HOST] welcome from worker ${welcome.workerId} at v${welcome.snapshot.version} phase=${welcome.snapshot.phase}`
    );
    this.watchForDeath(welcome.aliveLock);
    const snapshot = this.snapshot();
    // Set by the handler that resolved the welcome: absent here is a defect of this class.
    if (!snapshot) throw new Error('mls host: welcome handled without its snapshot');
    return snapshot;
  }

  /** The snapshot this tab draws from, or `null` before the welcome. */
  snapshot(): MlsHostSnapshot | null {
    return this.snapshotNow ? { ...this.snapshotNow } : null;
  }

  /** Called on every snapshot change. Returns the unsubscribe. */
  onSnapshot(listener: (snapshot: MlsHostSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Called for every gateway signal the worker hands to this tab (`gateway-open`, a live game's
   * frame): the worker model's `tabSignalRelay`. Returns the unsubscribe.
   */
  onSignal(listener: (signal: MlsHostSignal) => void): () => void {
    this.signalListeners.add(listener);
    return () => this.signalListeners.delete(listener);
  }

  /**
   * Called for every UI effect the worker's service asked for (a toast, a reachability note, a
   * group label refresh): what the service did itself in a page, the tab draws in the worker model.
   * Returns the unsubscribe.
   */
  onEffect(listener: (effect: MlsHostEffect) => void): () => void {
    this.effectListeners.add(listener);
    return () => this.effectListeners.delete(listener);
  }

  /**
   * Called for every presence event the worker's gateway socket produced (`bindHostPresence`
   * applies them to the page's store). Returns the unsubscribe.
   */
  onPresence(listener: (event: PresenceHostEvent) => void): () => void {
    this.presenceListeners.add(listener);
    // The hello of the worker's socket came once; a listener bound after it must still learn it.
    if (this.presenceAttached) {
      this.deps.log('[MLS-HOST] a presence listener bound after the attach: told at once');
      listener({ t: 'attach' });
    }
    return () => this.presenceListeners.delete(listener);
  }

  /**
   * Posts a presence frame for the worker's socket. `false` when the worker is gone or this tab
   * closed: the store then detaches and polls, the same answer a refused in-page send gives.
   */
  sendPresence(frame: string): boolean {
    if (this.gone || this.closed || !this.snapshotNow) {
      this.deps.log('[MLS-HOST] presence frame not sent: no live worker view');
      return false;
    }
    this.send({ kind: 'presence-send', frame });
    return true;
  }

  /** The calls sent and not answered, in order: what a waiting gesture shows the member. */
  pendingCalls(): PendingHostCall[] {
    return [...this.pending.values()].map(({ id, op, accepted }) => ({ id, op, accepted }));
  }

  /** Calls the worker, naming the snapshot version this tab acted on. */
  call(op: MlsHostOp, args: unknown = null): Promise<MlsHostCallOutcome> {
    if (this.gone || this.closed) {
      this.deps.log(
        `[MLS-HOST] call ${op} not sent: ${this.gone ? 'the worker is gone' : 'tab closed'}`
      );
      return Promise.resolve({
        ok: false,
        refusal: this.gone ? 'worker-gone' : 'tab-closed',
        detail: 'not sent',
      });
    }
    if (!this.snapshotNow) {
      this.deps.log(`[MLS-HOST] call ${op} refused: no welcome yet, no view to act on`);
      return Promise.resolve({ ok: false, refusal: 'not-open', detail: 'before the welcome' });
    }
    const id = this.nextId++;
    const basedOn = this.snapshotNow.version;
    this.deps.log(`[MLS-HOST] call ${id} ${op} based on v${basedOn}`);
    return new Promise((settle) => {
      this.pending.set(id, { id, op, accepted: false, settle });
      try {
        this.send({ kind: 'call', id, op, args, basedOn });
      } catch (error) {
        // `postMessage` threw (an argument that does not structured-clone): the call never left, so
        // nothing is pending for it - a leftover entry would show "busy" for ever and wait on an
        // answer nobody will send. Answered `not-crossable`: the worker ran nothing.
        this.pending.delete(id);
        this.deps.log(`[MLS-HOST] ERROR call ${id} ${op} could not be posted: ${String(error)}`);
        settle({
          ok: false,
          refusal: 'not-crossable',
          detail: String(error),
          errorName: (error as Error)?.name,
        });
      }
    });
  }

  /**
   * Leaves the worker: this tab's lock is released (the worker drops the port on its grant), the
   * death watch withdrawn, and every open call answered `tab-closed`.
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.deps.log(`[MLS-HOST] tab ${this.deps.tabId} leaving, ${this.pending.size} call(s) open`);
    this.settleAll({ ok: false, refusal: 'tab-closed', detail: 'the tab left' });
    // An open still waiting for its welcome is answered too: a closed attempt leaves nothing pending.
    this.refuse?.(new MlsHostUnavailableError('closed'));
    this.welcome = null;
    this.refuse = null;
    this.aliveWatch.abort();
    this.releaseTabLock?.();
    this.releaseTabLock = null;
    this.deps.port.close?.();
  }

  /**
   * Whether `id` is a call this tab sent and already answered at the worker's death. The port and
   * the lock manager are two channels the browser does not order, so an `accepted` or a `result`
   * may land after the death proof: expected, not a defect.
   */
  private answeredAlready(id: number): boolean {
    return this.gone && id > 0 && id < this.nextId;
  }

  /** Answers every open call with `outcome`. */
  private settleAll(outcome: MlsHostCallOutcome): void {
    for (const call of this.pending.values()) call.settle(outcome);
    this.pending.clear();
  }

  private send(message: DistributiveOmit<TabToHost, 'protocol'>): void {
    this.deps.port.postMessage({ protocol: MLS_HOST_PROTOCOL, ...message });
  }

  /** Queues on the alive lock: granted exactly when the worker is gone. */
  private watchForDeath(aliveLock: string): void {
    void this.deps.locks
      .request(aliveLock, { signal: this.aliveWatch.signal }, () => this.workerGone())
      .catch((error: unknown) => {
        // Aborted by our own close: nothing to say. Anything else leaves death unprovable.
        if (this.aliveWatch.signal.aborted) return;
        this.deps.log(`[MLS-HOST] ERROR the alive-lock watch failed: ${String(error)}`);
      });
  }

  /**
   * The worker is gone. Every unanswered call MAY HAVE RUN, accepted or not: the `accepted` message
   * and the lock grant come on two channels the browser does not order against each other, so
   * "not accepted" is not evidence. All are `worker-gone`, never replayed blindly (review of slice 1).
   */
  private workerGone(): void {
    if (this.gone) return;
    this.gone = true;
    this.deps.log(
      `[MLS-HOST] the worker is gone (alive lock granted); ${this.pending.size} call(s) open`
    );
    this.settleAll({ ok: false, refusal: 'worker-gone', detail: 'the worker died; may have run' });
    // The worker's socket died with it: push is over, and the stores must poll again at once.
    if (this.presenceAttached) this.deliverPresence({ t: 'detach', reason: 'the worker is gone' });
    this.deps.onWorkerGone?.();
  }

  private receive(message: HostToTab): void {
    if (message?.protocol !== MLS_HOST_PROTOCOL) {
      this.deps.log(`[MLS-HOST] ERROR message of protocol ${String(message?.protocol)} dropped`);
      return;
    }
    switch (message.kind) {
      case 'welcome':
        // Taken HERE, in the turn that handles it: an update queued right behind the welcome is
        // handled before `open()` resumes, and must find the snapshot it follows.
        this.snapshotNow = { ...message.snapshot };
        this.welcome?.(message);
        this.welcome = null;
        this.refuse = null;
        return;
      case 'protocol-mismatch':
        this.deps.log(
          `[MLS-HOST] ERROR worker expects protocol ${message.expected}, sent ${message.got}`
        );
        this.refuse?.(new MlsHostUnavailableError('protocol-mismatch'));
        return;
      case 'unavailable':
        this.deps.log(`[MLS-HOST] ERROR the worker cannot serve: ${message.reason}`);
        this.refuse?.(new MlsHostUnavailableError(message.reason));
        this.welcome = null;
        this.refuse = null;
        return;
      case 'snapshot':
        this.applySnapshot(message.snapshot);
        return;
      case 'signal':
        this.deliverSignal(message.signal);
        return;
      case 'presence':
        this.deliverPresence(message.event);
        return;
      case 'effect':
        this.deliverEffect(message.effect);
        return;
      case 'update':
        this.applyUpdate(message);
        return;
      case 'accepted': {
        const call = this.pending.get(message.id);
        if (call) call.accepted = true;
        else if (this.answeredAlready(message.id)) {
          this.deps.log(`[MLS-HOST] accepted ${message.id} dropped: answered worker-gone already`);
        } else this.deps.log(`[MLS-HOST] ERROR accepted for unknown call ${message.id}`);
        return;
      }
      case 'result': {
        const call = this.pending.get(message.id);
        if (!call) {
          if (this.answeredAlready(message.id)) {
            this.deps.log(`[MLS-HOST] result ${message.id} dropped: answered worker-gone already`);
          } else this.deps.log(`[MLS-HOST] ERROR result for unknown call ${message.id}`);
          return;
        }
        this.pending.delete(message.id);
        if (!message.outcome.ok) {
          this.deps.log(
            `[MLS-HOST] call ${message.id} ${call.op} refused: ${message.outcome.refusal}`
          );
        }
        call.settle(message.outcome);
        return;
      }
      default:
        this.deps.log(
          `[MLS-HOST] ERROR unknown message kind ${String((message as { kind?: unknown }).kind)}`
        );
    }
  }

  private applyUpdate(message: Extract<HostToTab, { kind: 'update' }>): void {
    const local = this.snapshotNow;
    if (!local) {
      // Before the welcome: the welcome's snapshot already holds this change or a later one.
      this.deps.log(`[MLS-HOST] update v${message.version} before the welcome: dropped`);
      return;
    }
    if (message.version <= local.version) {
      this.deps.log(`[MLS-HOST] update v${message.version} already in v${local.version}: dropped`);
      return;
    }
    if (message.version !== local.version + 1) {
      // An ordered port cannot skip: a defect, accused, and the view resynced while it is found.
      this.deps.log(
        `[MLS-HOST] ERROR update gap: at v${local.version}, received v${message.version}; asking a snapshot`
      );
      this.send({ kind: 'snapshot-request' });
      return;
    }
    if (message.change.kind === 'phase') {
      this.snapshotNow = { ...local, version: message.version, phase: message.change.phase };
    }
    this.notify();
  }

  private applySnapshot(snapshot: MlsHostSnapshot): void {
    if (this.snapshotNow && snapshot.version < this.snapshotNow.version) {
      this.deps.log(
        `[MLS-HOST] snapshot v${snapshot.version} older than v${this.snapshotNow.version}: dropped`
      );
      return;
    }
    this.snapshotNow = { ...snapshot };
    this.notify();
  }

  private deliverSignal(signal: MlsHostSignal): void {
    for (const listener of this.signalListeners) {
      try {
        listener(signal);
      } catch (error) {
        this.deps.log(`[MLS-HOST] ERROR a signal listener threw: ${String(error)}`);
      }
    }
  }

  private deliverPresence(event: PresenceHostEvent): void {
    if (event.t === 'attach') this.presenceAttached = true;
    else if (event.t === 'detach') this.presenceAttached = false;
    for (const listener of this.presenceListeners) {
      try {
        listener(event);
      } catch (error) {
        this.deps.log(`[MLS-HOST] ERROR a presence listener threw: ${String(error)}`);
      }
    }
  }

  private deliverEffect(effect: MlsHostEffect): void {
    this.deps.log(
      `[MLS-HOST] effect ${effect.kind} from the worker (${this.effectListeners.size} listener(s))`
    );
    // THE TREE CHANGE IS THIS TAB'S OWN BUSINESS, not a listener's: the worker applied a commit, and
    // what memoises a read of that tree lives in the page.
    if (effect.kind === 'group-tree-changed') noteGroupTreeChanged(effect.groupId, effect.why);
    for (const listener of this.effectListeners) {
      try {
        listener(effect);
      } catch (error) {
        this.deps.log(`[MLS-HOST] ERROR an effect listener threw: ${String(error)}`);
      }
    }
  }

  private notify(): void {
    const snapshot = this.snapshot();
    if (!snapshot) return;
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch (error) {
        this.deps.log(`[MLS-HOST] ERROR a snapshot listener threw: ${String(error)}`);
      }
    }
  }
}
