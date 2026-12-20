import { apiFetch } from '$lib/utils/apiFetch';
import { coreUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';
import { registerPerReaderCache } from '$lib/utils/sharedCache';
import { createBatchGate, releaseAfter, type BatchRound } from '$lib/utils/batchGate';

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
 * The version each photo is on, as the SAME presence answer stated it - so learning it costs no
 * request. It belongs to the entry of {@link known} it came with and leaves with it: a face whose
 * bytes the avatar cache drops (idle past its warm window) forgets its version, the next mount asks
 * presence again - one batched request for the whole list, where the revalidations were one each -
 * and a changed photo has a new version, hence a new URL. A face with no version here (an older
 * server or gallery) is requested as before, revalidating.
 */
const versions = new Map<string, string>();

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

/**
 * Per id, how many times its presence was forgotten. A round already out when `forgetAvatarPresence`
 * ran asked BEFORE the change, so its answer is handed to its waiters but never written over the
 * fresher state.
 */
const forgotten = new Map<string, number>();

registerPerReaderCache(() => {
  known.clear();
  versions.clear();
  asking.clear();
  readerGeneration++;
  presenceGate.reset();
});

/** Mirrors `MAX_PROFILE_BATCH` in `apps/core-service/src/users/users.controller.ts`. */
const PRESENCE_BATCH_MAX = 100;

type Waiter = (hasPhoto: boolean | null) => void;

/**
 * The one gate every presence read goes through: ids asked in one turn travel together, ids asked
 * while a round is out leave together when it lands (owner web log 1.12.0: nine requests in one
 * boot; {@link createBatchGate}). A round never throws: every waiter gets `null` ("nobody could say").
 */
const presenceGate = createBatchGate<Waiter>({
  name: 'avatar-presence',
  flush: (batch, round) => flushPresenceBatch(batch, round),
  onFlushFailure: (waiter) => waiter(null),
});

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
  versions.delete(userId);
  asking.delete(userId);
  forgotten.set(userId, (forgotten.get(userId) ?? 0) + 1);
}

/**
 * The version of `userId`'s photo this session was told with the presence answer, or undefined when
 * none was (never asked, no photo, or a server that states none).
 */
export function knownAvatarVersion(userId: string): string | undefined {
  return versions.get(userId);
}

/**
 * Forgets what is known of a face WITH its version, so the next mount asks presence again and learns
 * the photo's CURRENT version. Called when the face's bytes leave the avatar cache: nothing else
 * could tell this session the photo changed. A face with no held version is left alone (a "no photo"
 * answer is the absence set's business, which lives until the page does).
 */
export function forgetAvatarVersion(userId: string): void {
  if (!versions.has(userId)) return;
  Log.d(
    'AvatarPresence',
    `version of ${userId.slice(0, 8)} forgotten with its bytes - asked again on the next mount`
  );
  versions.delete(userId);
  known.delete(userId);
  forgotten.set(userId, (forgotten.get(userId) ?? 0) + 1);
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

/** Registers `userId` in the batch that leaves next. */
function enqueuePresence(userId: string): Promise<boolean | null> {
  return new Promise<boolean | null>((resolve) => presenceGate.enqueue(userId, resolve));
}

/** One request per chunk of the batch; every waiter is settled, whatever happened. */
async function flushPresenceBatch(batch: Map<string, Waiter[]>, round: BatchRound): Promise<void> {
  const generation = readerGeneration;
  const ids = [...batch.keys()];
  const forgottenAtSend = new Map(ids.map((id) => [id, forgotten.get(id) ?? 0]));
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += PRESENCE_BATCH_MAX) {
    chunks.push(ids.slice(i, i + PRESENCE_BATCH_MAX));
  }
  const headSeen = releaseAfter(round, chunks.length);
  await Promise.all(
    chunks.map(async (chunk) => {
      const answer = await askPresence(chunk, round.signal, headSeen);
      for (const id of chunk) {
        const hasPhoto = answer === null ? null : answer.present.has(id);
        if (
          hasPhoto !== null &&
          generation === readerGeneration &&
          (forgotten.get(id) ?? 0) === forgottenAtSend.get(id)
        ) {
          known.set(id, hasPhoto);
          // The version is replaced or removed with every answer: a photo changed or withdrawn
          // since the last one must not keep the old URL.
          const version = answer?.versions.get(id);
          if (hasPhoto && version !== undefined) versions.set(id, version);
          else versions.delete(id);
        }
        for (const resolve of batch.get(id) ?? []) resolve(hasPhoto);
      }
    })
  );
}

/** What one presence answer said: who has a photo, and the version of each photo when stated. */
interface PresenceAnswer {
  present: Set<string>;
  versions: Map<string, string>;
}

/** The ids of `chunk` that have a photo (and their versions), or `null` when the answer is not one. Never throws. */
async function askPresence(
  chunk: string[],
  signal: AbortSignal,
  headSeen: () => void
): Promise<PresenceAnswer | null> {
  try {
    let res: Response;
    try {
      res = await apiFetch(
        `${coreUrl()}/api/users/avatar-presence?ids=${chunk.map(encodeURIComponent).join(',')}`,
        { signal }
      );
    } finally {
      // The head is in (or the request failed): the gate is free, the body is read outside it.
      headSeen();
    }
    if (!res.ok) {
      // A server before this route routes it as a profile id and answers 404; nothing to learn.
      Log.d(
        'AvatarPresence',
        `HTTP ${res.status} for ${chunk.length} id(s) - each avatar is asked`
      );
      return null;
    }
    const { withPhoto, versions: stated } = (await res.json()) as {
      withPhoto?: unknown;
      versions?: unknown;
    };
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
    // Versions are optional and untrusted: only 16 lowercase hex for an id that has a photo is kept
    // (`avatarUrl` checks the shape again before it reaches a URL). An older server states none.
    const versions = new Map<string, string>();
    if (stated && typeof stated === 'object' && !Array.isArray(stated)) {
      for (const [id, v] of Object.entries(stated)) {
        if (present.has(id) && typeof v === 'string' && /^[0-9a-f]{16}$/.test(v))
          versions.set(id, v);
      }
    }
    return { present, versions };
  } catch (e) {
    Log.d(
      'AvatarPresence',
      `could not ask for ${chunk.length} id(s): ${String(e)} - each avatar is asked`
    );
    return null;
  }
}
