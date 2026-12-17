import { apiFetch } from '$lib/utils/apiFetch';
import { socialUrl } from '$lib/utils/apiUrl';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { onPeerNamesEnded } from '$lib/utils/users/peerNameDirectory';
import { Log } from '$lib/utils/Log';
import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import { currentUserId } from '$lib/stores/userState.svelte';
import { SessionExpiredError } from '$lib/stores/auth';
import { IdentitySplitError } from '$lib/stores/tokenIdentity.svelte';

/**
 * The admin queues a pending count is served for, by the key of their row in the admin registry
 * (`adminSections.ts`) - the server's `ADMIN_QUEUE_KEYS` (`AdminQueuesService`).
 */
type AdminQueueKey = 'agenda' | 'moderation' | 'profile-corrections' | 'alumni-duplicates';

/**
 * The pending items of each queue the reader may ACT on, as `GET /api/moderation/admin-queues`
 * answers them. A queue the reader cannot open is ABSENT, never zero.
 */
export type AdminQueueCounts = Partial<Record<AdminQueueKey, number>>;

/**
 * The queues whose items the reader READS on a page, so the navigation bar's dot can mean "new"
 * rather than "pending" (owner, 2026-12-01): the agenda to validate and the reported posts.
 */
export type SeenQueueKey = 'agenda' | 'moderation';

/** The pending items of each seen queue the reader has never had listed, as the server answers. */
export type AdminQueueUnseen = Partial<Record<SeenQueueKey, number>>;

const SEEN_KEYS: readonly SeenQueueKey[] = ['agenda', 'moderation'];

const KEYS: readonly AdminQueueKey[] = [
  'agenda',
  'moderation',
  'profile-corrections',
  'alumni-duplicates',
];

/**
 * The socket frame the server sends the accounts that may act on a queue when an item enters or
 * leaves it (`AdminQueueSignal`). It carries nothing; the counts are asked afterwards.
 */
export const ADMIN_QUEUES_CHANGED_FRAME = 'admin.queues.changed';

let counts = $state<AdminQueueCounts>({});
let unseen = $state<AdminQueueUnseen>({});
/** An answer was applied for this account: before it, `unseen` being absent says nothing. */
let answered = false;
/** The older-server fallback was already accused for this account (once, not on every answer). */
let accusedOlderServer = false;
/** The request on the wire, and the account it was sent for. */
let inFlight: { owner: string | null; sentIn: number; done: Promise<void> } | null = null;
/** A load was asked while one was on the wire: one more is sent when it lands (trailing). */
let askedAgain = false;
/**
 * Bumped by every end of an account: an answer sent under an older epoch is dropped, so a request in
 * flight at a sign-out never draws one account's queue sizes for the next.
 */
let epoch = 0;
/**
 * The order the server was ASKED in: every request that returns the status (a load, a marking) takes
 * the next number as it is sent, and an answer is drawn only if no request sent LATER has already
 * been drawn. An answer that left before a newer one and lands after it carries an older state (a
 * marking's answer rolling `unseen` back to before the marking would light the dot again for items
 * already seen). A dropped answer fails LIT: the server's frame (sent when
 * something was newly marked) or the next ask draws the truth.
 */
let sentSeq = 0;
let drawnSeq = 0;

/** A sign-out or a change of account: the counts leave with the account that could see them. */
onPeerNamesEnded(() => {
  epoch++;
  counts = {};
  unseen = {};
  answered = false;
  accusedOlderServer = false;
});

/**
 * Keeps only the known keys holding a whole non-negative count, so a malformed answer can draw no
 * badge and a key the client does not know (a queue added on the server first) is ignored.
 */
export function readAdminQueueCounts(body: unknown): AdminQueueCounts {
  const raw = (body as { counts?: Record<string, unknown> } | null)?.counts ?? {};
  const out: AdminQueueCounts = {};
  for (const key of KEYS) {
    const value = raw[key];
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0) out[key] = value;
  }
  return out;
}

/**
 * Keeps the seen queues' unseen counts that are whole non-negative numbers. An answer without any
 * (an older server) yields none, and {@link adminQueueCounts.news} then falls back to the whole
 * queue, which is the behaviour before the markers existed.
 */
export function readAdminQueueUnseen(body: unknown): AdminQueueUnseen {
  const raw = (body as { unseen?: Record<string, unknown> } | null)?.unseen ?? {};
  const out: AdminQueueUnseen = {};
  for (const key of SEEN_KEYS) {
    const value = raw[key];
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0) out[key] = value;
  }
  return out;
}

/**
 * THE ADMIN BADGES' ONE SOURCE (owner, 2026-11-18): the server's pending counts, re-asked rather than
 * kept, so a badge is right after a reload and the moment another admin handles an item. Every
 * badge reads it - the dashboard's Administration row and the bottom bar's dashboard place (the sum),
 * and each queue's row on the admin hub (its own count). docs/wiki/frontend/modules/admin.md,
 * "Pending counts and the admin notices".
 */
export const adminQueueCounts = {
  /** Each queue's pending count, absent for a queue the reader cannot act on. */
  get counts(): AdminQueueCounts {
    return counts;
  },
  /** What the Administration entry carries: the sum of the queues this reader can act on. */
  get total(): number {
    return KEYS.reduce((sum, key) => sum + (counts[key] ?? 0), 0);
  },
  /** The seen queues' items this reader has never had listed (absent: the server sent none). */
  get unseen(): AdminQueueUnseen {
    return unseen;
  },
  /**
   * WHAT THE NAVIGATION BAR'S DOT CARRIES (owner, 2026-12-01: "pas besoin de laisser le petit rond
   * rouge ... une fois que c'est vu, rien n'est neuf"): the dot means NEW, not pending. The agenda
   * and the reported posts count only the items never listed to this reader (`unseen`, kept on the
   * server per account, so every device agrees); the other queues - corrections, Alumni duplicates -
   * keep counting everything that waits. A queue the server sent no `unseen` for counts whole.
   */
  get news(): number {
    return KEYS.reduce(
      (sum, key) =>
        sum +
        ((SEEN_KEYS as readonly string[]).includes(key)
          ? (unseen[key as SeenQueueKey] ?? counts[key] ?? 0)
          : (counts[key] ?? 0)),
      0
    );
  },
};

/**
 * Draws an answer of the server (the counts' or a marking's: both carry `counts` and `unseen`). A
 * seen queue that comes back with a count and NO `unseen` is a server older than the markers
 * (docs/wiki/legacy-compatibility.md): the dot falls back to the whole queue, and that fallback is
 * accused once per account at error level - a current server never answers one without the other,
 * so reaching it means the primary path failed.
 */
function applyAnswer(body: unknown, seq: number): void {
  if (seq < drawnSeq) {
    Log.d('adminQueueCounts', `answer ${seq} is older than the one drawn (${drawnSeq}): dropped`);
    return;
  }
  drawnSeq = seq;
  counts = readAdminQueueCounts(body);
  unseen = readAdminQueueUnseen(body);
  answered = true;
  const fallback = SEEN_KEYS.filter((k) => counts[k] !== undefined && unseen[k] === undefined);
  if (fallback.length > 0 && !accusedOlderServer) {
    accusedOlderServer = true;
    console.error(
      `[adminQueueCounts] the server sent ${fallback.join(', ')} counts with no unseen: the dot counts the whole queue (older server)`
    );
  }
  Log.d('adminQueueCounts', 'loaded', { counts, unseen });
}

/**
 * Most ids one seen mark carries: one leaf each, half the edge WAF's 1000-leaf wall. WHY 500 AND NOT
 * A CHUNKED SEND: a queue page lists tens of rows (the server pages them), so the cap is never
 * reached in use; it exists only so a future page size cannot turn the mark into a 403. The ids are
 * the newest rows first, which is what the dot is judged from, so the tail is dropped and said (a
 * warning with both counts) rather than sent in a second request. Pinned by the cap test in
 * `adminQueueCounts.svelte.test.ts`.
 */
const SEEN_IDS_MAX = 500;

/**
 * THE PAGE OF A QUEUE DREW THESE ITEMS: they are no longer news for this reader (the dot goes out
 * once the server has them as seen, on every device). Called by the agenda page and the reported
 * posts page with the ids they LISTED - never "everything pending", so an item that arrived after
 * the page's read stays news. CALLERS RUN IT UNTRACKED (`untrack`): it reads the unseen counts, and
 * an effect that followed them would send again at every answer.
 *
 * Nothing is sent when the reader has nothing unseen in that queue, or when the queue is not theirs
 * to act on (`unseen[queue]` absent: an association admin who is no validator opens the agenda page
 * and would be refused with a 403 at every load). Before any answer was drawn, `unseen` says
 * nothing, so the first counts are awaited. The server answers the status after the write, which is
 * drawn directly - no second request. A failure keeps the dot lit (a wrong "seen" would hide news)
 * and is said; the next listing tries again.
 */
export async function markQueueSeen(queue: SeenQueueKey, allIds: readonly string[]): Promise<void> {
  if (allIds.length === 0) return;
  // A page of listed rows never nears the cap; if one does, the first rows are the newest and the
  // dot is judged from them, so the rest is dropped and said rather than refused whole.
  const ids = allIds.length > SEEN_IDS_MAX ? allIds.slice(0, SEEN_IDS_MAX) : allIds;
  if (ids !== allIds) {
    Log.w(
      'adminQueueCounts',
      `${queue} seen mark capped: ${allIds.length} ids listed, ${SEEN_IDS_MAX} sent`
    );
  }
  if (!answered) await loadAdminQueueCounts();
  const open = unseen[queue];
  if (open === undefined || open === 0) return;
  const owner = currentUserId();
  const sentIn = epoch;
  const seq = ++sentSeq;
  try {
    const res = await apiFetch(`${socialUrl()}/api/moderation/admin-queues/${queue}/seen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    if (!res.ok) {
      Log.w('adminQueueCounts', `${queue} not marked seen: HTTP ${res.status}, the dot stays lit`);
      return;
    }
    const body: unknown = await res.json();
    if (sentIn !== epoch || currentUserId() !== owner) {
      Log.d('adminQueueCounts', `${queue} seen for an account that has ended: not drawn`);
      return;
    }
    applyAnswer(body, seq);
    Log.d('adminQueueCounts', `${queue} marked seen (${ids.length} listed)`);
  } catch (err) {
    if (isTransportFailure(err)) {
      Log.d('adminQueueCounts', `${queue} not marked seen, no answer: the next listing retries`);
      return;
    }
    if (err instanceof SessionExpiredError || err instanceof IdentitySplitError) {
      Log.d('adminQueueCounts', `the session ended, ${queue} not marked seen`);
      return;
    }
    console.error(`[adminQueueCounts] ${queue} not marked seen, the dot stays lit`, err);
  }
}

/**
 * Asks the server for the counts. A call made while one is on the wire for the SAME account is not
 * sent twice, but it is not answered by that request either - it may have left before the change the
 * caller just made committed - so ONE more request follows when it lands. An answer for another
 * account (a sign-out or switch meanwhile) is dropped. No answer keeps the counts drawn and is said
 * at debug - the next ask corrects them; a refusal is said at WARN and keeps them too, since a wrong
 * zero would hide waiting items; a session that ended is apiFetch's to report, said at debug here.
 */
export function loadAdminQueueCounts(): Promise<void> {
  const owner = currentUserId();
  if (inFlight && inFlight.owner === owner) {
    askedAgain = true;
    return inFlight.done;
  }
  askedWhileHidden = false;
  const sentIn = epoch;
  const seq = ++sentSeq;
  const done = (async () => {
    try {
      const res = await apiFetch(`${socialUrl()}/api/moderation/admin-queues`);
      if (!res.ok) {
        Log.w('adminQueueCounts', `refused: HTTP ${res.status}, the badges keep their last counts`);
        return;
      }
      const body: unknown = await res.json();
      if (sentIn !== epoch || currentUserId() !== owner) {
        Log.d('adminQueueCounts', 'answer for an account that has ended: dropped');
        return;
      }
      applyAnswer(body, seq);
    } catch (err) {
      if (isTransportFailure(err)) {
        Log.d('adminQueueCounts', 'no answer, the badges keep their last counts');
        return;
      }
      if (err instanceof SessionExpiredError || err instanceof IdentitySplitError) {
        Log.d('adminQueueCounts', 'the session ended, no counts asked');
        return;
      }
      console.error('[adminQueueCounts] load failed, the badges keep their last counts', err);
    } finally {
      if (inFlight?.sentIn === sentIn && inFlight.owner === owner) inFlight = null;
    }
    if (askedAgain && currentUserId() === owner && sentIn === epoch) {
      askedAgain = false;
      await loadAdminQueueCounts();
    }
  })();
  askedAgain = false;
  inFlight = { owner, sentIn, done };
  return done;
}

/**
 * The other tabs of this browser. On the web only the LEADER tab holds the socket (`tabLeader.ts`),
 * so a frame or a socket reopen heard there is passed on here, content-free, and every tab that
 * follows asks for its own counts.
 */
const TAB_CHANNEL = 'canari-admin-queues';
let tabChannel: BroadcastChannel | null = null;
/** How many followers are running: a socket reopen asks nothing of a reader who has no badge. */
let following = 0;

/**
 * A change was heard while the app was hidden and its ask was deferred: the return to the
 * foreground owes ONE ask. Without it the edge asks nothing - the socket, the link edge and the
 * frames already told this tab everything (owner web log 1.8.3: 141 asks in two days, none answered
 * differently from the one before, each a focus with no change behind it). Cleared by every load.
 */
let askedWhileHidden = false;

/**
 * Asks for the counts unless the app is hidden. Its return asks anyway: through the visibility edge on
 * the web, and on a native shell through the socket reopen the resume always causes
 * ({@link followAdminQueueCounts}).
 */
function recountIfVisible(why: string): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    // DURABLE STATE, NOT A HABIT: the return to the foreground asks only because THIS happened.
    askedWhileHidden = true;
    Log.d('adminQueueCounts', `${why} while hidden: asked on the return to the foreground`);
    return;
  }
  Log.d('adminQueueCounts', `${why}: counts asked again`);
  void loadAdminQueueCounts();
}

/**
 * What this tab's socket says about the queues: an `admin.queues.changed` frame (routed by
 * `handleChannelEvent`), or the socket (re)opening (`syncConnectionAfterWsOpen`), after which any
 * frame sent while it was down is lost - the gateway replays nothing. Either way the counts are
 * asked again, here and in every other tab of this browser. Nothing while no follower runs.
 */
export function adminQueuesChanged(why: 'frame' | 'socket-open'): void {
  if (following === 0) {
    Log.d('adminQueueCounts', `${why}: no badge is drawn, nothing asked`);
    return;
  }
  try {
    tabChannel?.postMessage('recount');
  } catch (err) {
    Log.w('adminQueueCounts', 'the other tabs could not be told', err);
  }
  recountIfVisible(why === 'frame' ? 'a queue changed' : 'the socket opened');
}

/**
 * Keeps the counts current while the reader may open `/admin` - TOLD, NEVER POLLED (lead,
 * 2026-11-18): the counts are asked at once, then again on each `admin.queues.changed` frame the
 * server sends when an item enters or leaves a queue this reader may act on, on every socket
 * (re)open (a frame sent while it was down is never replayed) - both through
 * {@link adminQueuesChanged}, relayed to the other tabs - and on the link coming back. The return to
 * the foreground asks ONLY when a change was heard while hidden (its ask was deferred, `askedWhileHidden`):
 * a bare focus asks nothing, on the web or a native shell, since the socket, the link edge and the
 * frames already told this tab everything. No timer. The CALLER decides when - the root layout runs it inside an
 * effect over the tier stores, so a tier published late starts it and an account that loses every
 * tier stops it. Returns the cleanup.
 */
export function followAdminQueueCounts(socketHeld: () => boolean = () => false): () => void {
  following++;
  if (!tabChannel && typeof BroadcastChannel !== 'undefined') {
    tabChannel = new BroadcastChannel(TAB_CHANNEL);
    tabChannel.onmessage = () => recountIfVisible('another tab heard a queue change');
  }
  void loadAdminQueueCounts();
  const onVisibility = () => {
    if (document.visibilityState !== 'visible') return;
    // ON A NATIVE SHELL THE RESUME ASKS ONCE, THROUGH THE SOCKET: the pause released the socket, so
    // the foreground reopens it and `adminQueuesChanged('socket-open')` asks - and this edge,
    // firing a second or two earlier, was a second request for the same moment (owner's log,
    // 2026-11-26: two asks 2.5 s apart on one resume). A reopen that fails is the link-back ask's.
    // THE SAME FACT AS THE HISTORY PASS'S RERUN (`initializeConnection`): a socket that SURVIVED the
    // background is never reopened, so nothing else would ask - when it is still held, this edge asks.
    if (isTauriRuntime() && !socketHeld()) {
      Log.d('adminQueueCounts', 'back in the foreground: the socket reopen asks');
      return;
    }
    if (!askedWhileHidden) {
      Log.d('adminQueueCounts', 'back in the foreground: nothing changed while hidden, no ask');
      return;
    }
    Log.d('adminQueueCounts', 'back in the foreground: a change was heard while hidden, asked');
    void loadAdminQueueCounts();
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  const stopReconnect = connectivity.onReconnect(() => {
    Log.d('adminQueueCounts', 'link back: counts asked again');
    void loadAdminQueueCounts();
  });
  return () => {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility);
    }
    stopReconnect();
    following--;
    if (following === 0 && tabChannel) {
      tabChannel.close();
      tabChannel = null;
    }
  };
}
