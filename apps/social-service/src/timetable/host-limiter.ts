import { Logger } from '@nestjs/common';

const logger = new Logger('IcsHostLimiter');

/** Reads in flight at once against one host, all accounts together. */
export const MAX_CONCURRENT_PER_HOST = 4;
/** Reads in flight at once against one host for ONE account (its share of the line above). */
export const MAX_CONCURRENT_PER_USER_PER_HOST = 2;
/** Reads started against one host in a rolling minute, all accounts together. */
export const MAX_PER_HOST_PER_MINUTE = 120;
/**
 * Reads started against one host in a rolling minute by ONE account: a share, so that no single
 * account can use up the host's minute for everyone (it takes eight accounts to reach the line above).
 */
export const MAX_PER_USER_PER_HOST_PER_MINUTE = 16;
/** Hosts tracked at once: when full, the oldest idle one is forgotten (never a refusal). */
export const MAX_TRACKED_HOSTS = 2000;
/**
 * Relays in flight at once, whatever the hosts: each one holds at most one file of
 * `ICS_MAX_BYTES` (1 MiB) in memory, so this line is also the memory ceiling (16 MiB transient).
 */
export const MAX_IN_FLIGHT = 16;
/** Reads allowed to wait for a slot: past it a read is refused rather than queued. */
export const MAX_QUEUED = 256;
/**
 * Reads in flight at once for ONE account, all hosts together. Without it an account owning many
 * names (a link per subdomain, each server accepting and never answering) would hold the whole
 * global gate for the read deadline; with it, it takes four such accounts to do so.
 */
export const MAX_IN_FLIGHT_PER_USER = 4;
/** Reads of ONE account allowed to wait at once: its share of {@link MAX_QUEUED}. */
export const MAX_QUEUED_PER_USER = 16;
const WINDOW_MS = 60_000;

/** Why a read was refused by the limiter. A type: callers decide from `reason`, never from prose. */
export type HostLimitReason = 'host_rate' | 'user_rate' | 'queue_full' | 'user_queue_full';

/** Thrown by {@link HostLimiter.acquire} when a read must not start. */
export class HostLimitError extends Error {
  constructor(readonly reason: HostLimitReason) {
    super(`host limiter: ${reason}`);
    this.name = 'HostLimitError';
  }
}

/** Thrown by {@link HostLimiter.acquire} when the caller's signal fired while it waited. */
export class HostWaitAbortedError extends Error {
  constructor() {
    super('host limiter: wait aborted');
    this.name = 'HostWaitAbortedError';
  }
}

/** The numbers of a limiter; tests hand smaller ones. */
export interface HostLimits {
  perHostConcurrent: number;
  perUserConcurrent: number;
  perHostPerMinute: number;
  perUserPerMinute: number;
  maxHosts: number;
  maxInFlight: number;
  maxQueued: number;
  perUserInFlight: number;
  perUserQueued: number;
}

const DEFAULT_LIMITS: HostLimits = {
  perHostConcurrent: MAX_CONCURRENT_PER_HOST,
  perUserConcurrent: MAX_CONCURRENT_PER_USER_PER_HOST,
  perHostPerMinute: MAX_PER_HOST_PER_MINUTE,
  perUserPerMinute: MAX_PER_USER_PER_HOST_PER_MINUTE,
  maxHosts: MAX_TRACKED_HOSTS,
  maxInFlight: MAX_IN_FLIGHT,
  maxQueued: MAX_QUEUED,
  perUserInFlight: MAX_IN_FLIGHT_PER_USER,
  perUserQueued: MAX_QUEUED_PER_USER,
};

interface UserState {
  active: number;
  pending: number;
  starts: number[];
}

interface HostState {
  active: number;
  pending: number;
  /** Start times (ms) of the reads of the last minute. */
  starts: number[];
  /** The latest start, to pick the oldest idle host to forget. */
  lastStart: number;
  users: Map<string, UserState>;
}

/** One account's totals across every host. */
interface Account {
  active: number;
  queued: number;
}

interface Waiter {
  key: string;
  userId: string;
  host: HostState;
  user: UserState;
  resolve: (release: () => void) => void;
  reject: (err: Error) => void;
  cleanup: () => void;
}

/** A host as the limiter keys it: lower case, no trailing dot (`Portal.example.` is `portal.example`). */
export function normalizeHostKey(host: string): string {
  return host.toLowerCase().replace(/\.+$/, '');
}

/**
 * THE LIMITER OF OUTBOUND READS (the per-user throttle bounds an account's calls; this bounds what
 * the whole service may do to a stranger's server, and what one account may take of that budget).
 *
 * Per host: a concurrency ceiling and a rolling-minute ceiling for everyone, and a SHARE of each for
 * one account, so one account cannot drain a host for the others. A read that finds the host busy
 * WAITS (FIFO, in a queue of its own, bounded) and is admitted when a slot frees; it is refused only
 * when a minute budget is spent or the queue is full. The wait is bounded by the caller's signal
 * (the read's own deadline), so no timer lives here. A global ceiling on reads in flight bounds memory.
 * The table of hosts never refuses a new one: the oldest idle entry is forgotten instead.
 * In memory and per replica: a restart forgets, which only loosens a minute.
 */
export class HostLimiter {
  private readonly hosts = new Map<string, HostState>();
  private readonly waiting: Waiter[] = [];
  private inFlight = 0;
  private readonly accounts = new Map<string, Account>();
  private readonly limits: HostLimits;

  constructor(limits: Partial<HostLimits> = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  /**
   * Takes a slot for `userId` against `host` and returns its release. Waits while the host, the
   * account's share or the global ceiling is full; rejects with {@link HostLimitError} when a minute
   * budget is spent or the queue is full, and with {@link HostWaitAbortedError} when `signal` fires.
   */
  acquire(
    host: string,
    userId: string,
    signal?: AbortSignal,
    now: number = Date.now()
  ): Promise<() => void> {
    const key = normalizeHostKey(host);
    logger.debug(`[ICS_LIMIT] acquire (queued=${this.waiting.length}, inFlight=${this.inFlight})`);
    if (signal?.aborted) return Promise.reject(new HostWaitAbortedError());
    this.prune(now);
    const state = this.stateFor(key);
    const user = state.users.get(userId) ?? { active: 0, pending: 0, starts: [] };
    state.users.set(userId, user);
    state.starts = state.starts.filter((t) => now - t < WINDOW_MS);
    user.starts = user.starts.filter((t) => now - t < WINDOW_MS);
    if (state.starts.length >= this.limits.perHostPerMinute) {
      logger.warn(`[ICS_LIMIT] host minute budget spent (${state.starts.length}): read refused`);
      return Promise.reject(new HostLimitError('host_rate'));
    }
    if (user.starts.length >= this.limits.perUserPerMinute) {
      logger.warn(`[ICS_LIMIT] account minute share spent (${user.starts.length}): read refused`);
      return Promise.reject(new HostLimitError('user_rate'));
    }
    if (this.waiting.length >= this.limits.maxQueued) {
      logger.warn(`[ICS_LIMIT] queue full (${this.waiting.length}): read refused`);
      return Promise.reject(new HostLimitError('queue_full'));
    }
    const account = this.accounts.get(userId) ?? { active: 0, queued: 0 };
    if (account.queued >= this.limits.perUserQueued) {
      logger.warn(`[ICS_LIMIT] account queue share full (${account.queued}): read refused`);
      return Promise.reject(new HostLimitError('user_queue_full'));
    }
    this.accounts.set(userId, account);
    account.queued += 1;
    state.starts.push(now);
    user.starts.push(now);
    state.lastStart = now;
    state.pending += 1;
    user.pending += 1;
    return new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter = {
        key,
        userId,
        host: state,
        user,
        resolve,
        reject,
        cleanup: () => signal?.removeEventListener('abort', onAbort),
      };
      const onAbort = (): void => {
        const at = this.waiting.indexOf(waiter);
        if (at === -1) return;
        this.waiting.splice(at, 1);
        state.pending -= 1;
        user.pending -= 1;
        this.leaveQueue(userId);
        // The read never started, so it gives back its minute-budget entry: a deadline spent
        // waiting must not also cost the account (or the host) a read it did not make.
        for (const starts of [state.starts, user.starts]) {
          const entry = starts.indexOf(now);
          if (entry !== -1) starts.splice(entry, 1);
        }
        logger.debug('[ICS_LIMIT] wait aborted by the read deadline');
        reject(new HostWaitAbortedError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(waiter);
      this.pump();
    });
  }

  /** Admits, in arrival order, every waiter whose host, account share and global slot are free. */
  private pump(): void {
    for (let i = 0; i < this.waiting.length && this.inFlight < this.limits.maxInFlight;) {
      const w = this.waiting[i];
      const account = this.accounts.get(w.userId);
      if (
        w.host.active >= this.limits.perHostConcurrent ||
        w.user.active >= this.limits.perUserConcurrent ||
        (account?.active ?? 0) >= this.limits.perUserInFlight
      ) {
        i += 1;
        continue;
      }
      this.waiting.splice(i, 1);
      w.cleanup();
      w.host.pending -= 1;
      w.user.pending -= 1;
      // Counted in flight BEFORE it leaves the queue, so the account is never seen idle in between.
      const owner = account as Account;
      owner.active += 1;
      this.leaveQueue(w.userId);
      w.host.active += 1;
      w.user.active += 1;
      this.inFlight += 1;
      let released = false;
      w.resolve(() => {
        if (released) return;
        released = true;
        w.host.active -= 1;
        w.user.active -= 1;
        this.inFlight -= 1;
        owner.active -= 1;
        this.forgetIfIdle(w.userId, owner);
        this.pump();
      });
    }
  }

  /** An account's waiting read has left the queue (admitted or aborted). */
  private leaveQueue(userId: string): void {
    const account = this.accounts.get(userId);
    if (!account) return;
    account.queued -= 1;
    this.forgetIfIdle(userId, account);
  }

  private forgetIfIdle(userId: string, account: Account): void {
    if (account.active === 0 && account.queued === 0) this.accounts.delete(userId);
  }

  /** The entry of `key`; a new one forgets the oldest idle host when the table is full. */
  private stateFor(key: string): HostState {
    const known = this.hosts.get(key);
    if (known) return known;
    if (this.hosts.size >= this.limits.maxHosts) this.evictOldestIdle();
    const fresh: HostState = {
      active: 0,
      pending: 0,
      starts: [],
      lastStart: 0,
      users: new Map(),
    };
    this.hosts.set(key, fresh);
    return fresh;
  }

  /**
   * Forgets the idle host whose last read is the oldest, with its minute window: a DELIBERATE
   * loosening (forgetting a host's last minute lets it be read again at once), taken over refusing
   * every new host once the table is full, and bounded because filling the table takes 2000 distinct
   * hosts inside a minute, which the per-account in-flight and minute shares make a very slow job.
   * Busy hosts are bounded by the in-flight and queue ceilings, far below the table size, so one
   * idle host always exists; if it ever did not, the table would grow by one and say so.
   */
  private evictOldestIdle(): void {
    let oldest: string | null = null;
    let oldestAt = Infinity;
    for (const [key, state] of this.hosts) {
      if (state.active === 0 && state.pending === 0 && state.lastStart < oldestAt) {
        oldest = key;
        oldestAt = state.lastStart;
      }
    }
    if (oldest === null) {
      logger.error(`[ICS_LIMIT] host table full of busy hosts (${this.hosts.size}): grown by one`);
      return;
    }
    logger.warn(`[ICS_LIMIT] host table full (${this.hosts.size}): oldest idle host forgotten`);
    this.hosts.delete(oldest);
  }

  /** Forgets the hosts (and accounts) with nothing in flight, waiting, or in the last minute. */
  private prune(now: number): void {
    for (const [key, state] of this.hosts) {
      for (const [userId, user] of state.users) {
        if (
          user.active === 0 &&
          user.pending === 0 &&
          user.starts.every((t) => now - t >= WINDOW_MS)
        ) {
          state.users.delete(userId);
        }
      }
      if (
        state.active === 0 &&
        state.pending === 0 &&
        state.starts.every((t) => now - t >= WINDOW_MS)
      ) {
        this.hosts.delete(key);
      }
    }
  }

  /** For tests: how many hosts are tracked. */
  size(): number {
    return this.hosts.size;
  }

  /** For tests: how many reads wait for a slot. */
  queued(): number {
    return this.waiting.length;
  }
}

/** The process-wide limiter the fetch uses. */
export const hostLimiter = new HostLimiter();
