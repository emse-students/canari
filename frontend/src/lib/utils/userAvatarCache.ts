import { Log } from '$lib/utils/Log';
import { BlobUrlPool } from '$lib/utils/blobUrlPool';
import { mirrorAvatarToNative } from '$lib/utils/avatarMirror';
import {
  avatarPhotoPresence,
  forgetAvatarPresence,
  forgetAvatarVersion,
  knownAvatarVersion,
} from '$lib/utils/avatarPresence';
import { registerPerReaderCache } from '$lib/utils/sharedCache';
import { avatarUrl, isSignedAvatarUrl, nextAvatarTokenChange } from '$lib/utils/avatarUrl';

/**
 * The Cache Storage bucket this module used to write, kept ONLY so it can be deleted.
 *
 * It held avatars keyed by `/api/users/<id>/avatar`, and `cache.match()` performs no freshness
 * check of any kind: Cache Storage is a plain key/value store and ignores `Cache-Control`
 * entirely. So the server's 24 h `max-age` governed an HTTP cache that was never consulted again,
 * and the first photo a device ever drew for a face was the photo it kept FOR EVER - the only
 * eviction being the Settings "clear media cache" button. Three devices, three first draws, three
 * different faces for the same person, indefinitely.
 *
 * A KEY NAMING A CONTENT MAY BE CACHED FOR EVER; A KEY NAMING AN IDENTITY MAY NOT. This URL names
 * a person, and the photo behind it is MiGallery's to change at any time.
 */
const RETIRED_CACHE_NAME = 'canari-user-avatars-v1';

/**
 * How long a decoded avatar outlives its last mounted holder.
 *
 * WHY A WARM WINDOW (user, 2026-10-16: a face flashed its initials on every remount in a chat or a
 * list). With a revoke on the last release, each remount paid the presence wait AND a conditional
 * request (`no-cache` + ETag: a `304` is still a full round trip) before the photo could draw. Kept
 * for a few minutes, the remount is answered from memory on the first frame.
 *
 * THE WINDOW IS THE STALENESS BOUND, and it is deliberately short: the photo is MiGallery's to
 * change and nothing here is told when it does, so a changed photo shows once its blob has been idle
 * this long (or on the next app load, or reader change). Not a fresh-for-N-minutes promise for a
 * face that is never idle: while any mount holds it, it is not revalidated - as before.
 * The presence answer now carries each photo's VERSION and the URL names it (an address with its
 * version is cached for a year), so the window is what bounds how long this session keeps a version:
 * it leaves with the bytes (`onDrop` below), and the next mount learns the current one.
 */
export const AVATAR_WARM_MS = 3 * 60 * 1000;
/** About a screen of lists' worth of faces; the idlest go first beyond it (avatars are ~5-16 KB). */
export const AVATAR_POOL_MAX_ENTRIES = 300;

/**
 * This module's own pool - the counting is shared, the STATE is not. Byte cap off: faces are tiny
 * and the entry cap is the bound.
 */
const blobs = new BlobUrlPool({
  evictDelayMs: AVATAR_WARM_MS,
  maxEntries: AVATAR_POOL_MAX_ENTRIES,
  maxBytes: Infinity,
  // THE STALENESS BOUND SURVIVES THE VERSIONED URL: a face's version leaves with its bytes, so a
  // remount after the warm window asks presence again and a changed photo has a new URL.
  onDrop: forgetAvatarVersion,
});
// Another account must never be drawn the previous reader's warm faces.
registerPerReaderCache(() => blobs.dropIdle());
/** In-progress load per user, so N simultaneous mounts cost ONE request. */
const inFlightByUser = new Map<string, Promise<AvatarDisplay>>();

/**
 * The users the server answered 404 for: there is no photo, and nobody is asked again.
 *
 * NO TIMER, BY DECISION (user, 2026-10-06; production 2026-10-04..06: 5121 of 6587 avatar requests
 * in 30 h were 404 retries). A 10-minute lifetime used to bound it, mirroring the server's own
 * `max-age`, and it was a clock deciding whether to send traffic: a wrong clock meant more requests.
 * An absence now lives until the page does, or until the signed-in reader changes
 * ({@link registerPerReaderCache} clears it) - the two events this client actually sees.
 *
 * WHAT WOULD MAKE A HELD ABSENCE WRONG: the user adds a photo. That happens in MiGallery, outside
 * Canari, and nothing here is told; the initials stay until the next load of the app, which is the
 * accepted cost. The id changing needs no event: the id is the key.
 *
 * KEYED BY USER ID, NEVER BY URL - and so is everything else in this module. The URL carries the
 * viewer's avatar token (`avatarUrl.ts`), which changes every UTC day and at every sign-in: keyed by
 * URL, one known absence (or one warm blob) would split across tokens and be asked for again.
 */
const absentUsers = new Set<string>();
registerPerReaderCache(() => absentUsers.clear());

/**
 * The users whose avatar the source could not serve (a 5xx - MiGallery behind core-service down): an
 * OUTAGE LEDGER, kept for the life of the outage and not a minute longer.
 *
 * WHY (production, 2026-11: one client sent ~446 avatar requests in one minute during a 6 s gallery
 * outage - 95 faces, ~4.7 asks each, every one a 502). A 502 is not an answer about the photo, so it
 * is never held as an absence; but with nothing held, every remount asked again and the in-flight
 * join only covered mounts that overlapped. Now the failure is remembered per user id and shared with
 * every later mount, which draws the fallback without a request.
 *
 * NO CLOCK ENDS IT. THE OUTAGE ENDS ON AN EVENT THAT PROVES OR SUGGESTS THE SOURCE IS BACK: any
 * avatar load the source ANSWERED (a photo or a 404 - from any user, since one answer says the
 * source is up), the browser's `online` or the app returning to the foreground, a navigation
 * boundary ({@link forgetAvatarOutage}, called by the root layout), or the reader changing. Until
 * one of them fires, each face asked for itself at most once.
 */
const unavailableUsers = new Set<string>();
/**
 * The ids the outage warn has been said for, KEPT ACROSS {@link forgetAvatarOutage}: one face failing
 * for ever while the others answer would otherwise clear the ledger at each answer and warn again at
 * every remount. An id leaves it only when the source answers FOR THAT ID (a photo or a 404), and a
 * new warn is said only when it is empty - so a total outage warns once, however many faces fail.
 *
 * WHAT IS NOT DONE, ON PURPOSE: a ledgered face is not probed again on every remount. That is the
 * defect (~4.7 asks per face in 6 s). A page that stays visible with no navigation, no `online`, no
 * foreground event and no other face answering therefore keeps the initials; the test that would lift
 * it is a gallery-health signal the client already receives for free (none exists today: the presence
 * answer is cached per id and cannot tell a live answer from a held one).
 */
const warnedUsers = new Set<string>();
registerPerReaderCache(() => {
  unavailableUsers.clear();
  warnedUsers.clear();
});

/**
 * Ends the outage: every face may be asked for again. Called on each event that says the source may
 * be back; says so ONCE per outage (a ledger that was already empty is not an event).
 */
export function forgetAvatarOutage(why: string): void {
  if (unavailableUsers.size === 0) return;
  Log.d('AvatarCache', `outage over (${why}): ${unavailableUsers.size} face(s) may be asked again`);
  unavailableUsers.clear();
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => forgetAvatarOutage('link back'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') forgetAvatarOutage('app in the foreground');
  });
}

/**
 * What to draw for one avatar, and where the bytes are.
 *
 * IT IS A KIND AND NOT A NULLABLE URL because the three cases lead to three different renders, and
 * the previous `string | null` collapsed two of them: a miss returned the HTTP URL, which the
 * caller then handed to an `<img>`, which asked the server AGAIN for the answer we had just been
 * given. Every face without a photo therefore cost two requests per mount, for ever - the exact
 * amplification that turns one transient upstream fault into a burst of failures rather than a line.
 */
export type AvatarDisplay =
  /** Bytes are held locally; `url` is a blob URL and must be released. */
  | { readonly kind: 'blob'; readonly url: string }
  /** Nothing was cached, but the `<img>` may fetch it itself - one request, as before. */
  | { readonly kind: 'direct'; readonly url: string }
  /** The server answered, and there is no image to show. Draw initials, ask nobody. */
  | { readonly kind: 'none' };

/** True from the first unsigned 403 until the next adoption or sign-out: the one-warn-per-episode latch. */
let unsignedEpisodeWarned = false;

/**
 * Reads one avatar from the network, or from the HTTP cache when it is still fresh.
 *
 * Refcounting is deliberately NOT done here: this promise is shared between every caller that
 * asked for the same face while it was in flight, and each of them retains the result separately.
 */
async function loadAvatar(userId: string, isRetry = false): Promise<AvatarDisplay> {
  // BUILT AT THE REQUEST, from the ONE helper: the URL carries the avatar token held right now, so a
  // token adopted while this face sat warm is the one the next load sends.
  const url = avatarUrl(userId, Date.now(), knownAvatarVersion(userId));
  // The id, cut, in every line below - never the URL, which carries the viewer's token.
  const who = userId.slice(0, 8);
  try {
    const fetched = await fetch(url, { credentials: 'include', mode: 'cors' });
    // A RESPONSE THAT IS NOT OK IS STILL AN ANSWER. Handing the same URL to an `<img>` would ask
    // the same server the same question and receive the same refusal, at the cost of a second
    // request and a second console line.
    // THE SOURCE ANSWERED (any status below 500): whatever it said, it is up again.
    // ONLY A 200 OR A 404 PROVES THE GALLERY ANSWERED ABOUT A PHOTO: a 401/403 is core-service's own
    // auth talking, and says nothing of the source behind it.
    if (fetched.status === 200 || fetched.status === 404) {
      warnedUsers.delete(userId);
      forgetAvatarOutage('the source answered');
    }
    if (!fetched.ok) {
      // ONLY A 404 IS AN ANSWER ABOUT THE PHOTO. A 502 `unavailable` says nothing about whether there
      // is one, so remembering it would turn an outage into minutes of initials.
      if (fetched.status === 404) {
        absentUsers.add(userId);
        Log.d('AvatarCache', `404 for ${who}: absent for the rest of the session`);
      } else if (fetched.status >= 500) {
        // THE SOURCE IS DOWN: remembered per user until an event ends the outage, and said ONCE per
        // outage, at warn (a gallery outage is never expected), not once per face.
        if (warnedUsers.size === 0) {
          console.warn(
            `[AvatarCache] ${fetched.status} for ${who}: avatar source unavailable - faces fall back until it answers`
          );
        }
        warnedUsers.add(userId);
        unavailableUsers.add(userId);
        return { kind: 'none' };
      } else if (fetched.status === 403 && !isRetry && !isSignedAvatarUrl(url)) {
        // NOT AN ANSWER ABOUT THE FACE: the request carried no token (cold start, or a token older
        // than yesterday), and phase 2 refuses that. RETRY EXACTLY ONCE, ON THE EVENT THAT ADOPTS A
        // TOKEN - never on a clock. TERMINATION: the retry is `isRetry`, which never retries again,
        // and each adoption wakes a waiter once; a session that never adopts one keeps the
        // initials and asks nobody (the promise stays pending, the in-flight map dedupes mounts).
        // Said at warn: the primary path (a token before the first face) failed.
        // ONE accusing warn per EPISODE (first unsigned 403 until the next adoption or sign-out),
        // not per face: a list of 50 faces in the window would otherwise say 100 lines.
        if (!unsignedEpisodeWarned) {
          unsignedEpisodeWarned = true;
          console.warn(
            `[AvatarCache] 403 for ${who} while unsigned: faces wait for a token, then retry once each`
          );
        }
        if (isSignedAvatarUrl(avatarUrl(userId))) {
          Log.d('AvatarCache', `token adopted meanwhile: retrying ${who} once, signed`);
          return loadAvatar(userId, true);
        }
        Log.d('AvatarCache', `403 for ${who} while unsigned: parked until a token is adopted`);
        if (await nextAvatarTokenChange()) {
          unsignedEpisodeWarned = false;
          Log.d('AvatarCache', `token adopted: retrying ${who} once, signed`);
          return loadAvatar(userId, true);
        }
        unsignedEpisodeWarned = false;
        Log.d('AvatarCache', `token cleared while ${who} waited: no retry`);
        return { kind: 'none' };
      } else if (fetched.status === 403 && isRetry && !isSignedAvatarUrl(url)) {
        // The retry was itself unsigned (the adopted token is too old to be sent): not a refused
        // token, and never retried again.
        console.warn(`[AvatarCache] 403 for ${who}: an unsigned retry was refused`);
      } else if (fetched.status === 403) {
        // A REFUSED TOKEN, not an answer about the photo: the server holds this session's avatar
        // token to be wrong or its session ended. Not remembered - the next load carries whatever
        // token the next refresh adopts - and said at warn, because a 403 here is never expected (a
        // token too old to be honoured is not sent at all, `avatarUrl.ts`).
        console.warn(`[AvatarCache] 403 for ${who}: the avatar token was refused`);
      }
      return { kind: 'none' };
    }
    const blob = await fetched.blob();
    if (!blob.size) return { kind: 'none' };
    // Once per LOAD, not per mount: the notification's cache wants these bytes, and a list of
    // twenty mounts of one face shares this single load.
    void mirrorAvatarToNative(userId, blob);
    return { kind: 'blob', url: URL.createObjectURL(blob) };
  } catch (e) {
    // WE NEVER GOT AN ANSWER - not the same thing as being told there is none. A cross-origin
    // refusal is the case that matters: on the native clients the API is a different origin from
    // the app, and an `<img>` is not subject to CORS where `fetch` is, so the element can still
    // render what this function could not read. It is a different QUESTION, not a retry of this
    // one - but it is a degraded path, so it says so rather than passing silently.
    Log.d('AvatarCache', `could not read ${who}, leaving it to the element: ${String(e)}`);
    return { kind: 'direct', url };
  }
}

/**
 * Resolves one user's avatar to something displayable.
 *
 * HOW LONG AN AVATAR LIVES IS NOT DECIDED HERE, AND IS NOT DECIDED TWICE. The server states it on
 * the response itself - 24 h for an image, 10 min for an absence, `no-store` for an outage - and
 * the browser's own HTTP cache is what honours it. This function keeps nothing across sessions,
 * because a second store would need a second lifetime, and the one it used to keep had none at all
 * (see `RETIRED_CACHE_NAME`). What it does keep is a blob for the CURRENT mounts of one face, plus
 * {@link AVATAR_WARM_MS} after the last one leaves, so a directory listing the same person twenty
 * times costs one request and one decode, and a remount inside the window costs none.
 *
 * The URL is built inside the load, from {@link avatarUrl} - the caller names the PERSON, and every
 * key below is that id, so the avatar token the URL carries never splits one face in two. The bytes
 * are also handed to the Android notification's avatar cache ({@link mirrorAvatarToNative}) under
 * the same id, carried from where it is KNOWN, never parsed back out of a URL.
 *
 * @param userId whose face to draw; blank answers `none` without asking anybody
 */
export async function resolveUserAvatarDisplay(userId: string | null): Promise<AvatarDisplay> {
  const id = userId?.trim();
  if (!id) return { kind: 'none' };

  // A FACE KNOWN TO HAVE NO PHOTO COSTS NOTHING TO REMOUNT. `none` used to be dropped with the mount
  // that received it, so every conversation switch or list redraw asked again.
  if (absentUsers.has(id)) return { kind: 'none' };
  // A FACE THE SOURCE COULD NOT SERVE IS NOT ASKED AGAIN WHILE THE OUTAGE LASTS.
  if (unavailableUsers.has(id)) return { kind: 'none' };

  const held = blobs.tryRetain(id);
  if (held) return { kind: 'blob', url: held };

  // A FACE WITH NO PHOTO IS NEVER REQUESTED. Whether it has one is asked for the whole list at once
  // (`avatarPresence.ts`); a `false` is the 404 this request would have collected, known without it.
  // `null` - nobody could say - requests the avatar as before.
  if ((await avatarPhotoPresence(id)) === false) {
    absentUsers.add(id);
    return { kind: 'none' };
  }
  // Another mount of the same face may have loaded it while this one waited.
  const loadedMeanwhile = blobs.tryRetain(id);
  if (loadedMeanwhile) return { kind: 'blob', url: loadedMeanwhile };

  // ONE REQUEST FOR N SIMULTANEOUS MOUNTS. The map above cannot dedupe them - it is only written
  // once the bytes are in - so without this every face in a freshly rendered list would ask for
  // itself once per occurrence, and the HTTP cache cannot coalesce requests already in flight.
  let pending = inFlightByUser.get(id);
  if (!pending) {
    pending = loadAvatar(id);
    inFlightByUser.set(id, pending);
    void pending.finally(() => inFlightByUser.delete(id));
  }

  const loaded = await pending;
  if (loaded.kind !== 'blob') return loaded;
  return { kind: 'blob', url: blobs.retain(id, loaded.url) };
}

/**
 * Forgets everything this session holds of one face - the absence, the presence answer and the idle
 * bytes - so the next mount asks the server. Called by the member who just changed their own photo;
 * a face still mounted keeps its bytes until it remounts, which is why the caller re-keys it.
 */
export function forgetUserAvatar(userId: string): void {
  Log.d('AvatarCache', 'the signed-in member changed their photo - the held face is forgotten');
  absentUsers.delete(userId);
  unavailableUsers.delete(userId);
  forgetAvatarPresence(userId);
  blobs.dropIdle(userId);
}

/** Decrements the ref count of one user's blob; the pool revokes it once its warm window has passed. */
export function releaseUserAvatarDisplay(userId: string | null): void {
  // Trimmed exactly as the resolve side keys it, or a caller's stray space leaks a blob.
  blobs.release(userId?.trim() || null);
}

/**
 * Deletes the retired avatar bucket, once per start, on every client that still has one.
 *
 * The stale photos it holds are no longer READ by anything, but they are still bytes on a device -
 * one per face the user ever saw - and nothing else would ever reclaim them. `caches.delete` on a
 * name that is already gone resolves `false` and costs nothing, so this needs no flag recording
 * that it ran: THE ABSENCE OF THE BUCKET IS THE DURABLE STATE.
 */
export async function purgeRetiredAvatarCache(): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const existed = await caches.delete(RETIRED_CACHE_NAME);
    if (existed) Log.d('AvatarCache', `deleted the retired bucket ${RETIRED_CACHE_NAME}`);
  } catch (e) {
    // Best effort by nature: failing to reclaim old bytes must never keep faces from drawing.
    Log.d('AvatarCache', `could not delete ${RETIRED_CACHE_NAME}: ${String(e)}`);
  }
}
