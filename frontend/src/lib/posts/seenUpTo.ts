import { Log } from '$lib/utils/Log';
import { advanceSeenUpTo, getSeenUpTo } from '$lib/posts/api';

/** The pre-server, per-device key: still read once as the seed of an account that has no server date. */
export const LEGACY_SEEN_KEY = 'posts_last_seen_ts';

/** The offline copy of one account's "seen up to" date (the server holds the truth). */
export const seenKeyFor = (userId: string): string => `${LEGACY_SEEN_KEY}:${userId}`;

/** The device's copy of the date for one account (0 when none): the synchronous start of the badge. */
export function readLocalSeenUpTo(userId: string): number {
  const raw = localStorage.getItem(seenKeyFor(userId)) ?? localStorage.getItem(LEGACY_SEEN_KEY);
  const n = raw ? parseInt(raw, 10) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * THE DATE AT START: the greater of the device's copy and the server's, so the "Nouveau" badge agrees
 * across the account's devices. A server that does not answer is logged and the device copy serves
 * (the date is only a badge, never a gate); when the device holds the greater, it is pushed up once.
 */
export async function loadSeenUpTo(userId: string): Promise<number> {
  const local = readLocalSeenUpTo(userId);
  Log.d('seenUpTo', 'load', { local });
  let remote: number | null = null;
  try {
    remote = (await getSeenUpTo()).seenUpTo;
  } catch (e) {
    Log.w('seenUpTo', 'the server date could not be read, the device copy serves', e);
    return local;
  }
  const best = Math.max(local, remote ?? 0);
  if (best > (remote ?? 0)) {
    Log.d('seenUpTo', 'device date is ahead, pushing it', { local, remote });
    void advanceSeenUpTo(best).catch((e) => Log.w('seenUpTo', 'seed push failed', e));
  }
  if (best !== local) localStorage.setItem(seenKeyFor(userId), String(best));
  return best;
}

/**
 * Notes a date the feed advanced to: stored on the device at once, sent to the server after a short
 * quiet gap (a scroll fires many advances; one request carries the greatest). A failed send is
 * logged and the date stays pending, so the next advance or `flush` retries it.
 */
export function createSeenUpToPusher(userId: string, delayMs = 2000) {
  let pending = 0;
  let sent = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function flush(): Promise<void> {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending <= sent) return;
    const value = pending;
    Log.d('seenUpTo', 'push', { value });
    try {
      const stored = await advanceSeenUpTo(value);
      sent = Math.max(sent, value);
      if (stored.seenUpTo > value)
        localStorage.setItem(seenKeyFor(userId), String(stored.seenUpTo));
    } catch (e) {
      Log.w('seenUpTo', 'push failed, kept pending', e);
    }
  }

  return {
    note(ts: number): void {
      if (ts <= pending) return;
      pending = ts;
      localStorage.setItem(seenKeyFor(userId), String(ts));
      if (!timer) timer = setTimeout(() => void flush(), delayMs);
    },
    flush,
  };
}
