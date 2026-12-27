import { Log } from '$lib/utils/Log';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { advanceSeenUpTo, getSeenUpTo } from '$lib/posts/api';

/**
 * The pre-server, UNSCOPED per-device key. It is migrated ONCE: the first signed-in account that
 * reads it takes its value and the key is removed in the same step, so a second account on the
 * device never inherits the first one's instant (the server's monotone write could not lower it).
 */
export const LEGACY_SEEN_KEY = 'posts_last_seen_ts';

/** The offline copy of one account's "seen up to" date (the server holds the truth). */
export const seenKeyFor = (userId: string): string => ACCOUNT_KEY.feedSeenUpTo(userId);

function parseDate(raw: string | null): number {
  const n = raw ? parseInt(raw, 10) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * The device's copy of the date for one account (0 when none): the synchronous start of the badge.
 * An account with no copy of its own takes the legacy key's value and REMOVES that key, once.
 */
export function readLocalSeenUpTo(userId: string): number {
  const own = localStorage.getItem(seenKeyFor(userId));
  if (own !== null) return parseDate(own);
  const legacy = localStorage.getItem(LEGACY_SEEN_KEY);
  if (legacy === null) return 0;
  const taken = parseDate(legacy);
  Log.d('seenUpTo', 'legacy device date taken by this account and removed', { taken });
  localStorage.removeItem(LEGACY_SEEN_KEY);
  if (taken > 0) localStorage.setItem(seenKeyFor(userId), String(taken));
  return taken;
}

/**
 * THE DATE AT START: the greater of the device's copy and the server's, so the "Nouveau" badge agrees
 * across the account's devices. A server that does not answer is logged and the device copy serves
 * (the date is only a badge, never a gate); when the device holds the greater, it is pushed up once
 * and the copy becomes what the server ANSWERS (it clamps a date from the future).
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
  let best = Math.max(local, remote ?? 0);
  if (best > (remote ?? 0)) {
    Log.d('seenUpTo', 'device date is ahead, pushing it', { local, remote });
    try {
      best = (await advanceSeenUpTo(best)).seenUpTo;
    } catch (e) {
      Log.w('seenUpTo', 'seed push failed, the device copy serves', e);
    }
  }
  if (best > 0) localStorage.setItem(seenKeyFor(userId), String(best));
  return best;
}

/**
 * Notes a date the feed advanced to: stored on the device at once, sent to the server once the feed
 * has been QUIET for `delayMs` (a DEBOUNCE: every note restarts the wait, so a long scroll is one
 * request, never a request per window). A failed send is logged and the date stays pending, so the
 * next advance or `flush` retries it. `flush(true)` is the page being left: the request is asked to
 * outlive it (`keepalive`); if the browser drops it anyway, nothing is lost - the device copy stays
 * ahead of the server and the next start pushes it (`loadSeenUpTo`).
 */
export function createSeenUpToPusher(userId: string, delayMs = 2000) {
  let pending = 0;
  let sent = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function flush(leaving = false): Promise<void> {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending <= sent) return;
    const value = pending;
    Log.d('seenUpTo', 'push', { value, leaving });
    try {
      const stored = await advanceSeenUpTo(value, { leaving });
      sent = Math.max(sent, value);
      // The server's answer is the truth: a clamped value must not stay in the copy. A date noted
      // while this request was in flight is newer than the answer and stays (it is still pending).
      const keep = pending > value ? pending : 0;
      localStorage.setItem(seenKeyFor(userId), String(Math.max(stored.seenUpTo, keep)));
    } catch (e) {
      Log.w('seenUpTo', 'push failed, kept pending', e);
    }
  }

  return {
    note(ts: number): void {
      if (ts <= pending) return;
      pending = ts;
      localStorage.setItem(seenKeyFor(userId), String(ts));
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void flush(), delayMs);
    },
    flush,
  };
}
