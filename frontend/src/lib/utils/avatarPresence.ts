import { apiFetch } from '$lib/utils/apiFetch';
import { coreUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';
import { registerPerReaderCache } from '$lib/utils/sharedCache';

/**
 * Whether a user has a profile photo, asked for a whole list at once - so a face without one is
 * never requested at all.
 *
 * WHY IT EXISTS (Mi 9T, 2026-10-13): a salon open requested the avatar of every member and learned
 * that a member has no photo by being refused - 37 `404`s in one walk, 25 of them in one open, each
 * a `Failed to load resource` line the page cannot silence. The gallery holds the fact, and
 * `GET /api/users/avatar-presence` states it for up to 100 ids in one answer (durable rule: never
 * learn by failing what a fact could have told you).
 *
 * WHAT IT COSTS: a face this session has never seen waits for that one answer before its own
 * request - one round trip, during which the initials are drawn anyway. A face seen once is
 * answered from {@link known} with no request.
 *
 * Remembered for the reader's session, like the absences in `userAvatarCache.ts` and for the same
 * reason: a photo added in MiGallery shows on the next load of the app, the cost that file already
 * accepts. `null` (the gallery could not say, or a server without the route) is NEVER remembered:
 * it is not an answer about anybody's photo, and the caller then requests the avatar as before.
 */
const known = new Map<string, boolean>();

/**
 * The answer still on the wire for each id, so a face asked for while its batch is in flight JOINS
 * that request instead of opening a second one.
 *
 * WHY (dev, 2026-11-10, 500 ms RTT): a cold start sent `avatar-presence` for the SAME two ids five
 * times within 30 ms - the conversation tiles and the members list mount in separate turns of the
 * event loop, so each turn opened its own batch while the first was unanswered, and on the thin
 * link the four repeats were answered one after another, 0.6 s apart. {@link known} only helps once
 * an answer is IN; this map covers the round trip before it. The entry lives exactly as long as the
 * request (no clock), and is dropped with the reader like {@link known}.
 */
const asking = new Map<string, Promise<boolean | null>>();

/**
 * Bumped when the reader changes, so an answer asked for the previous reader is handed to the
 * callers who waited for it but never written into {@link known} for the next one.
 */
let readerGeneration = 0;

registerPerReaderCache(() => {
  known.clear();
  asking.clear();
  readerGeneration++;
});

/** Mirrors `MAX_PROFILE_BATCH` in `apps/core-service/src/users/users.controller.ts`. */
const PRESENCE_BATCH_MAX = 100;

type Waiter = (hasPhoto: boolean | null) => void;
let pendingBatch: Map<string, Waiter[]> | null = null;

/**
 * What this session ALREADY knows of `userId`'s photo, with no request: `true`, `false`, or
 * `undefined` when no answer is in yet. For a caller that must not wait (the share shortcuts'
 * publish at a departure) and only wants the fact if it is there.
 */
export function knownAvatarPresence(userId: string): boolean | undefined {
  return known.get(userId);
}

/**
 * Drops what this session remembers of `userId`'s photo, so the next ask goes to the server again.
 * For the one reader who KNOWS it changed: the member who just chose their own photo.
 */
export function forgetAvatarPresence(userId: string): void {
  Log.d('AvatarPresence', 'presence of the signed-in member forgotten after a change of photo');
  known.delete(userId);
  asking.delete(userId);
}

/**
 * Whether `userId` has a photo: `true`, `false`, or `null` when nobody could say.
 *
 * Every id asked in the same turn of the event loop travels in one request (the window
 * `stores/user.ts` uses for profiles, and for its reason: a window, not a clock).
 */
export function avatarPhotoPresence(userId: string): Promise<boolean | null> {
  const remembered = known.get(userId);
  if (remembered !== undefined) return Promise.resolve(remembered);
  const inFlight = asking.get(userId);
  if (inFlight) return inFlight;
  const answer = enqueuePresence(userId);
  asking.set(userId, answer);
  // The answer never rejects (every waiter is resolved, `null` included), so the entry is dropped
  // exactly when it is in - and only if it is still this one (a reader change may have replaced it).
  void answer.then(() => {
    if (asking.get(userId) === answer) asking.delete(userId);
  });
  return answer;
}

/** Registers `userId` in the batch that leaves on the next microtask. */
function enqueuePresence(userId: string): Promise<boolean | null> {
  return new Promise<boolean | null>((resolve) => {
    if (!pendingBatch) {
      const batch = new Map<string, Waiter[]>();
      pendingBatch = batch;
      queueMicrotask(() => {
        pendingBatch = null;
        void flushPresenceBatch(batch);
      });
    }
    const waiters = pendingBatch.get(userId);
    if (waiters) waiters.push(resolve);
    else pendingBatch.set(userId, [resolve]);
  });
}

/** One request per chunk of the batch; every waiter is settled, whatever happened. */
async function flushPresenceBatch(batch: Map<string, Waiter[]>): Promise<void> {
  const generation = readerGeneration;
  const ids = [...batch.keys()];
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += PRESENCE_BATCH_MAX) {
    chunks.push(ids.slice(i, i + PRESENCE_BATCH_MAX));
  }
  await Promise.all(
    chunks.map(async (chunk) => {
      const answer = await askPresence(chunk);
      for (const id of chunk) {
        const hasPhoto = answer === null ? null : answer.has(id);
        if (hasPhoto !== null && generation === readerGeneration) known.set(id, hasPhoto);
        for (const resolve of batch.get(id) ?? []) resolve(hasPhoto);
      }
    })
  );
}

/** The ids of `chunk` that have a photo, or `null` when the answer is not one. Never throws. */
async function askPresence(chunk: string[]): Promise<Set<string> | null> {
  try {
    const res = await apiFetch(
      `${coreUrl()}/api/users/avatar-presence?ids=${chunk.map(encodeURIComponent).join(',')}`
    );
    if (!res.ok) {
      // A server before this route routes it as a profile id and answers 404; nothing to learn.
      Log.d(
        'AvatarPresence',
        `HTTP ${res.status} for ${chunk.length} id(s) - each avatar is asked`
      );
      return null;
    }
    const { withPhoto } = (await res.json()) as { withPhoto?: unknown };
    if (!Array.isArray(withPhoto)) {
      Log.d(
        'AvatarPresence',
        `the gallery could not say for ${chunk.length} id(s) - each avatar is asked`
      );
      return null;
    }
    const present = new Set(withPhoto.filter((id): id is string => typeof id === 'string'));
    Log.d(
      'AvatarPresence',
      `${chunk.length - present.size} of ${chunk.length} have no photo - not requested`
    );
    return present;
  } catch (e) {
    Log.d(
      'AvatarPresence',
      `could not ask for ${chunk.length} id(s): ${String(e)} - each avatar is asked`
    );
    return null;
  }
}
