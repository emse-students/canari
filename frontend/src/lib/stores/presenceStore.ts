import { get, writable } from 'svelte/store';
import { apiFetch } from '$lib/utils/apiFetch';
import { gatewayUrl } from '$lib/utils/apiUrl';
import { createPausableInterval } from '$lib/utils/backgroundPausableInterval';
import { PRESENCE_IDS_PER_WATCH_FRAME, registerPresenceSink } from './presenceSink';
import { Log } from '$lib/utils/Log';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { isSessionEnded } from '$lib/utils/tokenVerdict';

/**
 * Svelte store mapping each watched user ID to a boolean indicating whether
 * that user is currently online. Updated every 10 seconds by the polling loop, or by the gateway's
 * push when it says it pushes (see `presencePush.ts`).
 */
export const presenceMap = writable<Record<string, boolean>>({});
const peerIdsToPoll = new Set<string>();
/** How many holders watch each id in {@link peerIdsToPoll}: {@link unwatchUsers} drops an id at zero. */
const watchHolds = new Map<string, number>();
let _destroyInterval: (() => void) | null = null;

/**
 * The poll currently running, or null.
 *
 * Without it a slow link stacks polls: the 10 s interval fires again while the previous request is
 * still open, and each one was measured at 32 s on a bad connection - four or five concurrent
 * `/api/presence` calls asking the identical question. Concurrent callers are COALESCED onto the
 * running request rather than turned away, so `await checkPresenceNow()` still means "presence is
 * fresh" for everyone. The watchlist may have grown meanwhile and the answer then covers the older
 * set; the next tick corrects it, which is cheaper than a request per subscription.
 */
let inFlight: Promise<void> | null = null;

/** Callbacks notified when at least one watched user went from offline to online. */
const cameOnlineListeners = new Set<(userIds: string[]) => void>();

/**
 * Registers a callback fired once per poll in which watched users came back ONLINE, with those
 * users. Returns its own unregister function.
 *
 * A transition is the signal worth acting on: work that was skipped because nobody was reachable
 * (soliciting history, above all) otherwise waits for its own timer or for the next reconnect,
 * although the client learnt the peer was back within ten seconds.
 */
export function onPeersCameOnline(fn: (userIds: string[]) => void): () => void {
  cameOnlineListeners.add(fn);
  return () => cameOnlineListeners.delete(fn);
}

/**
 * Calls `fn` ONCE, the first time one of `userIds` is seen online AFTER this call, then detaches.
 * Returns a cancel function.
 *
 * **Measured against the map as it stands at registration, not against the previous poll** - which
 * is what {@link onPeersCameOnline} reads, and why it cannot serve a caller that has just learnt
 * from elsewhere (a server roster) that these users are offline. A user this client has never
 * polled has no previous value, so their first poll answering `true` is no edge there and the
 * caller would wait for ever on someone already back. Here, a user not known online at
 * registration counts as back the moment the map says so. A user the map still calls online - a
 * value up to one poll stale, contradicting the caller's own fresher read - must be seen offline
 * first, so a stale `true` can never fire a retry that finds them offline again and re-registers.
 *
 * Polls them while it waits, through a HOLD of its own on the shared watchlist, released when it
 * fires or is cancelled. The watchlist is reference counted ({@link unwatchUsers}), so a dot a
 * component still shows keeps its own hold. It used to start polling and never stop (review of
 * #4223): each armed wait left a permanent 10 s poll behind, and it outlived an account switch.
 */
export function whenAnyComesOnline(userIds: string[], fn: (userIds: string[]) => void): () => void {
  const ids = [...new Set(userIds.filter(Boolean))];
  const before = get(presenceMap);
  const armed = new Set(ids.filter((id) => before[id] !== true));
  const seenOnline = new Set(ids.filter((id) => before[id] === true));
  let done = false;
  let unsubscribe: (() => void) | null = null;
  const detach = () => {
    if (done) return;
    done = true;
    unsubscribe?.();
    unwatchUsers(ids);
  };
  unsubscribe = presenceMap.subscribe((map) => {
    if (done) return;
    for (const id of seenOnline) {
      if (map[id] === false) {
        seenOnline.delete(id);
        armed.add(id);
      }
    }
    const back = [...armed].filter((id) => map[id] === true);
    if (back.length === 0) return;
    detach();
    try {
      fn(back);
    } catch (err) {
      console.warn('Presence waiter threw', err);
    }
  });
  watchUsers(ids);
  return detach;
}

/**
 * Adds the given user IDs to the polling watchlist and starts the polling loop
 * if it is not already running. The loop automatically pauses when the page is
 * hidden and resumes when visible.
 *
 * Call `unwatchUsers` with the same IDs when the component unmounts to prevent
 * the watched set from growing unbounded across navigations.
 */
export function watchUsers(userIds: string[]) {
  userIds.forEach((id) => {
    if (!id) return;
    peerIdsToPoll.add(id);
    watchHolds.set(id, (watchHolds.get(id) ?? 0) + 1);
  });
  if (!_destroyInterval) {
    _destroyInterval = createPausableInterval(presenceTick, 10_000);
  }
  if (pushProven) scheduleWatch();
}

/**
 * Releases one hold on each of the given user IDs; an id leaves the polling watchlist only when its
 * LAST holder releases it. When the set becomes empty the interval is stopped entirely (saves
 * battery when no presence is needed).
 *
 * A COUNT, NOT A SET (review of #2618, 2026-10-27): a DM's header, its sidebar tile and a salon's
 * member list watch the same peer at once, and one of them releasing used to stop the poll for
 * all of them - the tile's dot froze once its DM was left.
 */
export function unwatchUsers(userIds: string[]) {
  userIds.forEach((id) => {
    const holds = (watchHolds.get(id) ?? 0) - 1;
    if (holds > 0) {
      watchHolds.set(id, holds);
      return;
    }
    watchHolds.delete(id);
    peerIdsToPoll.delete(id);
  });
  if (peerIdsToPoll.size === 0 && _destroyInterval) {
    _destroyInterval();
    _destroyInterval = null;
  }
}

/**
 * Immediately fetches presence status for all watched users from the gateway and
 * merges the result into `presenceMap`. An asked user ABSENT from the answer is one this account may
 * not see (the gateway shows presence only to people sharing a conversation or a community) and is
 * dropped from the map: unknown, never "offline". Silently skips non-JSON or 401 responses; any
 * other failure (a 503 when the gateway cannot establish the audience) keeps the map as it was.
 *
 * At most one request is in flight at a time: see {@link inFlight}.
 */
export async function checkPresenceNow(): Promise<void> {
  if (peerIdsToPoll.size === 0) return;
  if (inFlight) return inFlight;
  inFlight = pollPresence().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/**
 * The most ids one presence request carries: the gateway's `MAX_PRESENCE_USERS`, the cap of
 * `libs/contracts/presence-audience.cases.json` (`presenceStore.contract.test.ts` pins the two
 * equal). A larger watchlist is split by {@link presenceChunks}, so an honest client never meets the
 * gateway's 400.
 */
export const PRESENCE_IDS_PER_REQUEST = 999;

/**
 * The watchlist cut into requests of at most {@link PRESENCE_IDS_PER_REQUEST} ids, in watchlist
 * order - THE one place a presence question is split. Deterministic: the same watchlist always gives
 * the same requests, and there is nothing timed about when the next one goes.
 */
export function presenceChunks(ids: readonly string[]): string[][] {
  const chunks: string[][] = [];
  for (let at = 0; at < ids.length; at += PRESENCE_IDS_PER_REQUEST) {
    chunks.push(ids.slice(at, at + PRESENCE_IDS_PER_REQUEST));
  }
  return chunks;
}

/**
 * Asks the gateway about `ids` and returns its map, or `null` when it gave no usable answer (each
 * cause logged here, where it is known).
 *
 * THE IDS GO IN A POST BODY, never in the URL (2026-10-28): a query string is written to every
 * proxy's access log, which put the id of everybody a member watches in logs of a host this project
 * does not own, tripped a log scanner with its length, and outgrows a proxy's header buffer for a
 * long watchlist.
 */
async function fetchPresence(ids: string[]): Promise<Record<string, boolean> | null> {
  const url = `${gatewayUrl()}/api/presence`;
  const res = await apiFetch(url, { method: 'POST', body: JSON.stringify({ users: ids }) });
  if (!res.ok) {
    if (res.status !== 401) console.warn(`Presence request failed with status ${res.status}.`);
    return null;
  }
  const contentType = res.headers.get('content-type')?.toLowerCase() ?? '';
  if (!contentType.includes('application/json')) {
    console.warn('Presence endpoint returned non-JSON response, skipping update.');
    return null;
  }
  return (await res.json()) as Record<string, boolean>;
}

async function pollPresence(): Promise<void> {
  const asked = Array.from(peerIdsToPoll);
  try {
    const data: Record<string, boolean> = {};
    // Up to the cap per request. Any request that gives no usable answer leaves the whole map as it was.
    for (const ids of presenceChunks(asked)) {
      const answer = await fetchPresence(ids);
      if (answer === null) return;
      Object.assign(data, answer);
    }
    applyAnswer(data, asked);
  } catch (err) {
    // A request that got no answer is the link being down, which the connectivity store already
    // says once; the map simply stays as it was until the next poll (1.6.8 logs, 2026-11-09: an
    // ERROR with a stack for every poll while offline). Anything else is a defect and accuses.
    if (isTransportFailure(err)) {
      console.log('[presence] the poll got no answer - the map stays as it was');
    } else if (isSessionEnded(err)) {
      // The session is over (expired, revoked or signing out): the session store said so once, and
      // a beat it cancels has nothing to report.
      console.log('[presence] the session ended - the beat is dropped');
    } else {
      console.error('Failed to fetch presence', err);
    }
  }
}

/**
 * Merges one answer about `asked` into {@link presenceMap}: the HTTP poll's answer and a push
 * snapshot's are the same thing and take this one path.
 *
 * Only replaces the map object when at least one value actually changed, preventing cascading
 * re-renders when statuses are stable.
 */
function applyAnswer(data: Record<string, boolean>, asked: readonly string[]): void {
  let cameOnline: string[] = [];
  let hidden: string[] = [];
  presenceMap.update((prev) => {
    // An offline -> online EDGE, not the level: a user already known to be online says nothing
    // new, and a user we have never seen before is not "back" either.
    cameOnline = Object.keys(data).filter((k) => data[k] === true && prev[k] === false);
    // An asked id ABSENT from a 200 is one this account may not see (WP-PRESENCE: only people
    // sharing a conversation or a community with them). Its last value is dropped, so a person
    // who stopped sharing anything does not keep a dot frozen at what it last was.
    hidden = asked.filter((k) => !(k in data) && k in prev);
    const hasChange = hidden.length > 0 || Object.keys(data).some((k) => prev[k] !== data[k]);
    if (!hasChange) return prev;
    // Built with fromEntries (define semantics), never by writing a server-supplied id as a
    // property key: an id like "__proto__" must stay data (CodeQL js/remote-property-injection).
    const hiddenIds = new Set(hidden);
    return Object.fromEntries(
      Object.entries({ ...prev, ...data }).filter(([k]) => !hiddenIds.has(k))
    );
  });
  if (hidden.length > 0) Log.d('presence', `${hidden.length} watched user(s) no longer visible`);
  if (cameOnline.length > 0) notifyCameOnline(cameOnline);
}

// ---------------------------------------------------------------------------------------------
// PUSH (2026-12-29, docs/wiki/services/chat-gateway-presence.md): the gateway tells an open socket
// when a watched user goes online or offline. The 10 s HTTP poll stays for every gateway that does
// not say it pushes (its hello carries the capability), and runs again the moment push fails.
// ---------------------------------------------------------------------------------------------

/**
 * Ticks (of the 10 s interval) between two re-sent watches while push is proven. A TTL expiry (a
 * process that died) is no edge, and a watch re-checks the audience, so the watch itself is the
 * reconciliation: a count of ticks, not a second timer.
 */
export const PUSH_RESYNC_TICKS = 6;

/** What the store needs of the socket that said it pushes. */
interface PresencePushPort {
  /** Sends one frame; `false` (or a rejection) when the socket cannot carry it. */
  send(frame: string): boolean | Promise<boolean>;
}

let pushPort: PresencePushPort | null = null;
/** True once a snapshot answered `ok` on the CURRENT socket: only then are edges trusted. */
let pushProven = false;
/**
 * The stamp (`at`, the gateway's Redis clock) of the last edge applied per user on the CURRENT
 * socket: an edge older than it is a late arrival of a fact already overtaken (an offline edge
 * published after the user came back) and is ignored. Cleared with the socket.
 */
const lastEdgeAt = new Map<string, number>();
let ticksSinceWatch = 0;
let watchScheduled = false;
let oversizeAnnounced = false;

/** Whether the gateway has proved it pushes on the current socket. */
export function presencePushProven(): boolean {
  return pushProven;
}

/**
 * The gateway's hello arrived: this socket pushes. Sends the watchlist at once; the first `ok`
 * snapshot is the proof, and until then the poll keeps running.
 */
export function attachPresencePush(port: PresencePushPort): void {
  Log.d('presence', 'the gateway pushes presence on this socket - watching over it');
  pushPort = port;
  pushProven = false;
  lastEdgeAt.clear();
  ticksSinceWatch = 0;
  void sendWatch();
  // A wait for our own other device survives a socket: the new one is asked afresh.
  void sendOwnWatch();
}

/** Push failed or the socket went: back to the poll, with the reason on the line. */
export function detachPresencePush(reason: string): void {
  if (!pushPort) return;
  Log.d('presence', `push detached (${reason}) - polling again`);
  pushPort = null;
  pushProven = false;
  lastEdgeAt.clear();
}

/**
 * Sends the whole watchlist: the first frame replaces the gateway's set, the rest add to it.
 * Resolves `false` when nothing was sent (no port, an oversized list, a socket that refused) -
 * the caller then asks over HTTP.
 */
async function sendWatch(): Promise<boolean> {
  const port = pushPort;
  if (!port) return false;
  const ids = Array.from(peerIdsToPoll);
  if (ids.length === 0) return true;
  if (ids.length > PRESENCE_IDS_PER_REQUEST) {
    // The gateway's watch cap is the poll's: past it the poll answers, as before.
    if (!oversizeAnnounced) {
      oversizeAnnounced = true;
      Log.d('presence', `${ids.length} watched users exceed the push cap - polling`);
    }
    return false;
  }
  ticksSinceWatch = 0;
  try {
    for (let at = 0; at < ids.length; at += PRESENCE_IDS_PER_WATCH_FRAME) {
      const users = ids.slice(at, at + PRESENCE_IDS_PER_WATCH_FRAME);
      const frame = JSON.stringify(
        at === 0 ? { type: 'presence.watch', users } : { type: 'presence.watch', users, add: true }
      );
      if (!(await port.send(frame))) {
        detachPresencePush('the socket would not carry the watch');
        return false;
      }
    }
    return true;
  } catch (err) {
    detachPresencePush(`the watch was not sent: ${String(err)}`);
    return false;
  }
}

/** A watchlist that grew while push is proven is sent once per burst, not once per id. */
function scheduleWatch(): void {
  if (watchScheduled) return;
  watchScheduled = true;
  queueMicrotask(() => {
    watchScheduled = false;
    void sendWatch();
  });
}

/**
 * The interval's body. With push proven it only re-sends the watch every {@link PUSH_RESYNC_TICKS}
 * ticks; otherwise it polls over HTTP (and, with a port but no proof yet, also watches, so the
 * proof can arrive).
 */
async function presenceTick(): Promise<void> {
  if (pushPort && pushProven) {
    ticksSinceWatch += 1;
    if (ticksSinceWatch < PUSH_RESYNC_TICKS) return;
    void sendOwnWatch();
    if (await sendWatch()) return;
  } else if (pushPort) {
    void sendWatch();
  }
  return checkPresenceNow();
}

/**
 * A `presence.snapshot`: the gateway's answer to a watch. `ok: false` means it could not establish
 * the audience or read Redis - this tick is asked over HTTP, nothing is trusted from it.
 */
export function applyPresenceSnapshot(snapshot: {
  ok: boolean;
  asked: string[];
  users: Record<string, boolean>;
}): void {
  if (!pushPort) {
    // A snapshot from a socket this store detached from proves nothing about the current one.
    Log.d('presence', 'a snapshot arrived with no push attached - ignored');
    return;
  }
  if (!snapshot.ok) {
    Log.d('presence', 'the gateway could not answer the watch - asking over HTTP');
    void checkPresenceNow();
    return;
  }
  if (!pushProven) Log.d('presence', 'push proven by the first snapshot');
  pushProven = true;
  // A SNAPSHOT IS A NEWER READING THAN ANY STAMP KEPT: the gateway's Redis clock may have stepped
  // back (a failover), and an edge stamped below the kept one would then be ignored for good. The
  // ordering only has to hold between two edges that arrive after the same snapshot.
  lastEdgeAt.clear();
  applyAnswer(
    snapshot.users,
    snapshot.asked.filter((id) => peerIdsToPoll.has(id))
  );
}

/**
 * A `presence.edge`: one watched user went online or offline. Trusted only once push is PROVEN on
 * this socket (an `ok` snapshot), as {@link pushProven} says: before it the poll is the truth.
 * Ignored for an id nobody watches, and for an edge `at` older than the last one applied to that
 * user - the ordering is decided by the gateway's stamp, never by arrival order. An edge without a
 * stamp (an older gateway) is applied as it arrives.
 */
export function applyPresenceEdge(userId: string, online: boolean, at?: number): void {
  if (!pushPort || !pushProven) {
    Log.d('presence', 'an edge arrived before push was proven - ignored, the poll answers');
    return;
  }
  if (!peerIdsToPoll.has(userId)) return;
  if (at !== undefined) {
    const last = lastEdgeAt.get(userId);
    if (last !== undefined && at < last) {
      Log.d('presence', `a stale edge (at ${at} < ${last}) was ignored - a newer one was applied`);
      return;
    }
    lastEdgeAt.set(userId, at);
  }
  applyAnswer({ [userId]: online }, [userId]);
}

// ---------------------------------------------------------------------------------------------
// OUR OWN OTHER DEVICES (lead decision 2027-01-01, docs/wiki/protocols/channel-encryption.md 4.5):
// a missing seed minted by another device of ours is asked of that device only while it is online.
// `whenAnyComesOnline` watches USERS and our own user is always online through THIS device, so the
// wait is a PUSH, never a poll: the gateway tells this socket when another device of the account
// goes up (`presence.own.edge`) and answers who is up now on a watch (`presence.own.snapshot`).
// Without push on the socket nothing is sent and the wait ends at the next start, said in the log.
// ---------------------------------------------------------------------------------------------

/** One waiter for "another device of ours came online", armed by {@link whenOwnDeviceComesOnline}. */
interface OwnDeviceWaiter {
  selfDeviceId: string;
  fn: () => void;
  /**
   * Woken by an UP EDGE only, never by a snapshot: a waiter whose owner already acted on the devices
   * the last snapshot showed (it re-asked and the roster still said offline) would otherwise be woken
   * again by every resync snapshot, for ever. One wake per up-edge generation is what terminates it.
   */
  edgeOnly: boolean;
}
const ownDeviceWaiters = new Set<OwnDeviceWaiter>();

/** Asks the gateway which of our other devices are online, and to tell us when one comes up. */
async function sendOwnWatch(): Promise<void> {
  const port = pushPort;
  if (!port || ownDeviceWaiters.size === 0) return;
  try {
    if (!(await port.send(JSON.stringify({ type: 'presence.own.watch' })))) {
      detachPresencePush('the socket would not carry the own-device watch');
    }
  } catch (err) {
    detachPresencePush(`the own-device watch was not sent: ${String(err)}`);
  }
}

/**
 * Calls `fn` ONCE when another device of this account (anything but `selfDeviceId`) is online, then
 * detaches. Returns a cancel function. A device already online at registration fires it (the
 * gateway's snapshot answers the watch), so a device that came up between the caller's roster read
 * and this call is never missed.
 *
 * NO POLL: with no push socket nothing is sent, the waiter is kept and the watch goes out when a
 * socket attaches; if none ever does, the row waits for the next start, as before.
 *
 * `edgeOnly` (a re-park after a wake that changed nothing) ignores snapshots: only a NEW up edge
 * wakes it, so wake, re-ask, re-park is bounded by the devices' own comings and goings.
 */
export function whenOwnDeviceComesOnline(
  selfDeviceId: string,
  fn: () => void,
  opts: { edgeOnly?: boolean } = {}
): () => void {
  const waiter: OwnDeviceWaiter = { selfDeviceId, fn, edgeOnly: opts.edgeOnly === true };
  ownDeviceWaiters.add(waiter);
  if (pushPort) {
    Log.d('presence', 'waiting for our other device over the push socket');
    void sendOwnWatch();
  } else {
    Log.d(
      'presence',
      'waiting for our other device - no push socket yet, the watch goes out on attach'
    );
  }
  return () => {
    ownDeviceWaiters.delete(waiter);
  };
}

/** Fires every waiter whose own device is not the one named, once each (`null`: a snapshot). */
function fireOwnDeviceWaiters(deviceId: string | null): void {
  for (const waiter of Array.from(ownDeviceWaiters)) {
    if (deviceId !== null && deviceId === waiter.selfDeviceId) continue;
    if (deviceId === null && waiter.edgeOnly) continue;
    ownDeviceWaiters.delete(waiter);
    try {
      waiter.fn();
    } catch (err) {
      console.warn('Own-device waiter threw', err);
    }
  }
}

/** A `presence.own.snapshot`: the other devices of the account online now (the gateway excludes ours). */
export function applyOwnDeviceSnapshot(snapshot: { ok: boolean; devices: string[] }): void {
  if (!snapshot.ok) {
    Log.d('presence', 'the gateway could not answer the own-device watch - waiting for an edge');
    return;
  }
  const others = snapshot.devices;
  if (others.length > 0) {
    console.info(`[presence] ${others.length} other device(s) of ours online - waking the waiters`);
    fireOwnDeviceWaiters(null);
  }
}

/** A `presence.own.edge`: one device of the account went up or down. Only an UP edge wakes a waiter. */
export function applyOwnDeviceEdge(deviceId: string, online: boolean): void {
  if (!online) return;
  console.info('[presence] one of our other devices came online - waking the waiters');
  fireOwnDeviceWaiters(deviceId);
}

/** Isolated per listener: one throwing subscriber must not swallow the notification for the rest. */
function notifyCameOnline(userIds: string[]): void {
  for (const fn of cameOnlineListeners) {
    try {
      fn(userIds);
    } catch (err) {
      console.warn('Presence listener threw', err);
    }
  }
}

/** @internal Resets module state between Vitest cases. */
export function resetPresenceForTests(): void {
  peerIdsToPoll.clear();
  watchHolds.clear();
  cameOnlineListeners.clear();
  ownDeviceWaiters.clear();
  inFlight = null;
  pushPort = null;
  pushProven = false;
  lastEdgeAt.clear();
  ticksSinceWatch = 0;
  watchScheduled = false;
  oversizeAnnounced = false;
  presenceMap.set({});
  if (_destroyInterval) {
    _destroyInterval();
    _destroyInterval = null;
  }
}

// The page's store is the receiver of the gateway's push frames (see presenceSink.ts: the service
// runs in a worker that must not import this module).
registerPresenceSink({
  attach: attachPresencePush,
  detach: detachPresencePush,
  applySnapshot: applyPresenceSnapshot,
  applyEdge: applyPresenceEdge,
  applyOwnSnapshot: applyOwnDeviceSnapshot,
  applyOwnEdge: applyOwnDeviceEdge,
});
