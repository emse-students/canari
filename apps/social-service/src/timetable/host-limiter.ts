import { Logger } from '@nestjs/common';

const logger = new Logger('IcsHostLimiter');

/** Reads in flight at once against one host, whoever asks. */
export const MAX_CONCURRENT_PER_HOST = 4;
/** Reads started against one host in a rolling minute, whoever asks. */
export const MAX_PER_HOST_PER_MINUTE = 60;
/** Hosts tracked at once: a stream of invented hosts cannot grow the table past this. */
export const MAX_TRACKED_HOSTS = 2000;
const WINDOW_MS = 60_000;

interface HostState {
  active: number;
  /** Start times (ms) of the reads of the last minute. */
  starts: number[];
}

/**
 * A GLOBAL cap per outbound host (the per-user throttle bounds one account; this bounds what the
 * whole service may do to a stranger's server, so Canari cannot be the hammer of a many-account
 * attack on one site). In memory and per replica: a restart forgets, which only loosens a minute.
 */
export class HostLimiter {
  private readonly hosts = new Map<string, HostState>();

  constructor(
    private readonly maxConcurrent = MAX_CONCURRENT_PER_HOST,
    private readonly maxPerMinute = MAX_PER_HOST_PER_MINUTE,
    private readonly maxHosts = MAX_TRACKED_HOSTS
  ) {}

  /** Takes a slot for `host` and returns its release, or null when the host is at its cap. */
  acquire(host: string, now: number = Date.now()): (() => void) | null {
    const key = host.toLowerCase();
    this.prune(now);
    let state = this.hosts.get(key);
    if (!state) {
      if (this.hosts.size >= this.maxHosts) {
        logger.warn(`[ICS_LIMIT] host table full (${this.hosts.size}): read refused`);
        return null;
      }
      state = { active: 0, starts: [] };
      this.hosts.set(key, state);
    }
    state.starts = state.starts.filter((t) => now - t < WINDOW_MS);
    if (state.active >= this.maxConcurrent || state.starts.length >= this.maxPerMinute) {
      logger.warn(
        `[ICS_LIMIT] host at its cap (active=${state.active}, last minute=${state.starts.length}): read refused`
      );
      return null;
    }
    state.active += 1;
    state.starts.push(now);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      state.active -= 1;
    };
  }

  /** Forgets the hosts with nothing in flight and nothing in the last minute. */
  private prune(now: number): void {
    for (const [key, state] of this.hosts) {
      if (state.active === 0 && state.starts.every((t) => now - t >= WINDOW_MS)) {
        this.hosts.delete(key);
      }
    }
  }

  /** For tests: how many hosts are tracked. */
  size(): number {
    return this.hosts.size;
  }
}

/** The process-wide limiter the fetch uses. */
export const hostLimiter = new HostLimiter();
