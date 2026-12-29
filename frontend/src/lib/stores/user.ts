import { apiFetch } from '$lib/utils/apiFetch';
import { createBatchGate, releaseAfter, type BatchRound } from '$lib/utils/batchGate';
import type { Campus, CursusEntry, Post } from '$lib/profile/miconnectProfile';
import { forgetReaderCaches, registerPerReaderCache, SharedCache } from '$lib/utils/sharedCache';
import { setCurrentUserId, setGlobalAdmin, setFeedAudience } from '$lib/stores/userState.svelte';
import { coreUrl } from '$lib/utils/apiUrl';
import { refusalOrigin, type ResponseOrigin } from '$lib/utils/apiJson';
import { refusalFromResponse } from '$lib/utils/apiRefusalError';
import { decodeTokenClaims } from '$lib/utils/jwtClaims';
import { clearLocalDrafts } from '$lib/utils/localDraftErase';
import { clearWorkspaceSnapshots } from '$lib/utils/chat/workspaceSnapshot';
import { eraseNotificationPreferenceCopies } from '$lib/notifications/preferencesSnapshot';
import { forgetStoredFeeds } from '$lib/posts/feedStoreEpoch';
import { endPeerNames } from '$lib/utils/users/peerNameDirectory';
import { forgetConversationNicknames } from '$lib/utils/users/conversationNicknames.svelte';
import { forgetGroupNameMirror } from '$lib/utils/chat/groupNameMirror';
import { forgetChannelNameMirror } from '$lib/utils/chat/channelNameMirror';
import { forgetMailFacesMirror } from '$lib/mail/mailFacesMirror';
import { forgetConversationPins } from '$lib/stores/pinStore.svelte';
import { clearConversationAnchors } from '$lib/utils/chat/scrollAnchors';
import { currentUserId as signedInUserId } from '$lib/stores/userState.svelte';
import { readmitTabCommitAccount } from '$lib/utils/chat/tabCommitStore';
import { eraseRecentSearches } from '$lib/search/recentSearches';
// The notepad envelope is the same on both sides (AES-256-GCM under a hex key
// held by its owner), so the association vault's implementation is reused rather
// than copied - one envelope, one place to get right.

export {
  currentUserId,
  globalAdminState as isGlobalAdmin,
  associationSuperAdminState as isAssociationSuperAdmin,
  contentModeratorState as isContentModerator,
  eventValidatorState as isEventValidator,
} from '$lib/stores/userState.svelte';

/** Full profile returned by the `/api/users/me` and `/api/users/:id` endpoints. */
export interface UserProfile {
  id: string;
  displayName: string | null;
  firstName: string | null;
  lastName: string | null;
  /** School entry year (used for promo grouping). */
  promo: number | null;
  /** Academic programme/track. */
  formation: string | null;
  /** MiConnect campus, cursus and posts; absent on a profile cached before WP3. */
  campus?: Campus | null;
  cursus?: CursusEntry[];
  posts?: Post[];
  /**
   * Whether the account holds its Alumni link (D44) - on the reader's OWN profile only; `null` or
   * absent is unknown, never "not linked".
   */
  alumniLinked?: boolean | null;
  /**
   * `true` on a batch answer for an Alumni duplicate waiting for its merge (D56): the same person
   * as its target, never offered by a person picker. Absent otherwise.
   */
  merging?: boolean;
  /** Media ID of the uploaded avatar, or `null` if using the generated placeholder. */
  avatarMediaId: string | null;
  bio: string | null;
  createdAt: string;
}

const USER_STORAGE_KEY = 'canari_saved_user';
/** No longer written (the OIDC sign-in carries no email); only purged, so old browsers shed it. */
const LEGACY_USER_EMAIL_KEY = 'canari_user_email';
const USER_DISPLAY_NAME_KEY = 'canari_user_display_name';
const USER_GLOBAL_ADMIN_KEY = 'canari_global_admin';
/**
 * The campus and cursus the reader's own profile last carried ({@link noteReaderSpaces}), so a
 * change is found by COMPARING two answers of the server, never by the age of a held one.
 */
const READER_SPACES_KEY = 'canari_reader_spaces';

/** Returns the persisted user ID from localStorage, or `null` if not logged in. */
export function getSavedUserId(): string | null {
  if (typeof localStorage === 'undefined') return null;
  return localStorage.getItem(USER_STORAGE_KEY);
}

/** Returns the persisted display name from localStorage, or `null` if not available. */
export function getSavedDisplayName(): string | null {
  if (typeof localStorage === 'undefined') return null;
  return localStorage.getItem(USER_DISPLAY_NAME_KEY);
}

/**
 * Persists the user's identity fields to localStorage and updates the reactive
 * Svelte 5 state so components that read `currentUserId()` or `globalAdminState()`
 * re-render immediately.
 */
export function saveUserLocally(user: { id: string; displayName?: string; admin?: boolean }): void {
  const accountChanged = localStorage.getItem(USER_STORAGE_KEY) !== user.id;
  // THE SAVED NAME BELONGS TO ONE ACCOUNT, LIKE THE VERDICTS BELOW. Two callers (the token refresh
  // and the session restore) carry no `displayName`, so after a switch the previous account's name
  // stayed in storage, and `getUserDisplayNameSync` then cached it AGAINST THE NEW ID: the composer's
  // avatar read "Avatar de <previous user>" while the picker beside it said the right name
  // (iPhone, 2026-10-07). Dropped at the switch, so no reader can mistake it for the new owner's.
  if (accountChanged) localStorage.removeItem(USER_DISPLAY_NAME_KEY);
  // The previous account's campus is no baseline for this one: everything is forgotten below anyway.
  if (accountChanged) localStorage.removeItem(READER_SPACES_KEY);
  if (user.displayName) localStorage.setItem(USER_DISPLAY_NAME_KEY, user.displayName);
  localStorage.setItem(USER_GLOBAL_ADMIN_KEY, user.admin ? 'true' : 'false');
  // A REMEMBERED VERDICT BELONGS TO ONE ACCOUNT. Anything derived from the previous session's
  // `/api/users/me` is about somebody else the moment the id changes, so it is forgotten HERE
  // rather than left to expire - the whole point of persisting it is that it outlives a reload.
  if (accountChanged) {
    setFeedAudience(null);
    forgetReaderCaches();
    // The previous account's community list is not drawn under this one's name (F1).
    clearWorkspaceSnapshots();
    // Nor are its notification settings left on the device (`notificationPreferences`); the new
    // account's own copy, if it signed in here before, is the one kept.
    eraseNotificationPreferenceCopies(user.id);
    // Nor the words it searched (`search/recentSearches.ts`).
    eraseRecentSearches(user.id);
    // Nor is any stored feed page written before the switch (`$lib/posts/feedStoreEpoch`).
    forgetStoredFeeds('change of account');
    // Nor the names the previous account's device had resolved (`peerNameDirectory.ts`).
    endPeerNames('change of account');
  }
  localStorage.setItem(USER_STORAGE_KEY, user.id);
  setGlobalAdmin(!!user.admin);
  // A SIGN-IN IN THIS DOCUMENT - its own signed-in account changes to this one - is what readmits an
  // account whose tab-commit store a wipe closed (here or in another tab). A refresh of the account
  // this document already names is not one: a stale tab still names the account another tab wiped.
  if (signedInUserId() !== user.id) readmitTabCommitAccount(user.id);
  setCurrentUserId(user.id);
}

/** Why a device copy of the leaving account's names was not removed by the WebView's call. */
export type NameMirrorForgetFailure = 'forgetFailed';

/**
 * Removes the leaving account's native name copies (group names, salon names, mail faces) and
 * resolves when all three settled - it NEVER rejects: a refusal is said at WARN with a typed reason,
 * never with a name. The salon copy is also removed by Rust's own sign-out (`end_push_registration`),
 * the guarantee that does not depend on this call surviving.
 */
async function forgetNativeNameMirrors(leaving: string | null): Promise<void> {
  console.debug(`[USER] forgetNativeNameMirrors for a signed-in account: ${leaving !== null}`);
  if (!leaving) return;
  const reason: NameMirrorForgetFailure = 'forgetFailed';
  const one = async (what: string, forget: (id: string) => Promise<void>): Promise<void> => {
    try {
      await forget(leaving);
    } catch (e) {
      console.warn(
        `[USER] sign-out: the native ${what} copy was not removed (${reason}): ${String(e).slice(0, 120)}`
      );
    }
  };
  await Promise.all([
    // The device's copy of its group names (sealed names, slice B) leaves with the account.
    one('group names', forgetGroupNameMirror),
    // And the salon names it keeps for a salon push title (sealed community state, E2c).
    one('salon names', forgetChannelNameMirror),
    // And the sealed map of which mail senders are members (Android's new-mail notice).
    one('mail faces', forgetMailFacesMirror),
  ]);
}

/**
 * Removes all persisted user data from localStorage and resets reactive state to logged-out.
 *
 * Returns the promise of the native copies' removal: the sign-out AWAITS it (`auth.ts`) while every
 * other caller may ignore it - it never rejects.
 */
export function clearUserLocally(options: { keepOwedMail?: boolean } = {}): Promise<void> {
  localStorage.removeItem(USER_STORAGE_KEY);
  localStorage.removeItem(LEGACY_USER_EMAIL_KEY);
  localStorage.removeItem(USER_DISPLAY_NAME_KEY);
  localStorage.removeItem(USER_GLOBAL_ADMIN_KEY);
  localStorage.removeItem(READER_SPACES_KEY);
  setGlobalAdmin(false);
  setFeedAudience(null);
  forgetReaderCaches();
  // A SIGN-OUT ENDS THE SAVED COMMUNITY LIST, "Rester connecte" or not: that option keeps the
  // device key, which costs a PIN to rebuild, while this list costs nothing but the first listing
  // after the next sign-in - a moment that needs the network anyway (wiki: community-open-budget).
  clearWorkspaceSnapshots();
  // What the account was typing and no server holds (`localDraft.ts`, `mailLocalDraft.ts`) is the
  // leaving account's: it never waits on a shared install for the next one.
  // The school mail's outbox is kept by an end nobody chose (`ClearAuthOptions.keepOwedMail`).
  clearLocalDrafts({ keepOwedMail: options.keepOwedMail });
  // And the device copies of the notification settings, every account's - by prefix, so a sign-out
  // the store never saw bound (during a sign-in, behind the PIN gate) still erases them.
  eraseNotificationPreferenceCopies();
  // The stored feed pages end with it, by the same rule and in the same call: their epoch goes now,
  // their sealed bytes at the next read or write of the account's store (`feedStoreEpoch.ts`).
  forgetStoredFeeds('sign-out');
  // And the remembered peer names with it, in memory now and by the same epoch on disk.
  endPeerNames('sign-out');
  // Where the reader stood in each conversation (kept for a return from a profile) ends with it.
  clearConversationAnchors();
  // The nickname registers too: names other members set, text about people that a sign-out must
  // not leave on a shared install (review of #3177).
  const leaving = signedInUserId();
  // And the pin registers, by the same rule: the history bundles restate them after the next
  // sign-in.
  if (leaving) {
    forgetConversationNicknames(leaving);
    forgetConversationPins(leaving);
  }
  // The native name copies: group names, salon names (a salon push title), mail faces.
  const mirrorsForgotten = forgetNativeNameMirrors(leaving);
  // And the words it last searched (`search/recentSearches.ts`): a search is the member's own. By
  // prefix, like the notification copies above, so a sign-out that never saw the bound account
  // (behind the PIN gate, during a sign-in) still leaves none on a shared install.
  eraseRecentSearches();
  setCurrentUserId(null);
  return mirrorsForgotten;
}

/**
 * Thrown when a profile endpoint answers with an error status.
 *
 * The status is carried as a field because callers act on it: `+layout.ts` redirects to the login
 * page on a confirmed 404 and on nothing else. It used to read `(404)` back out of the sentence,
 * which made the redirect depend on the wording of an error message.
 */
export class UserProfileFetchError extends Error {
  constructor(
    readonly status: number,
    /**
     * WHO ANSWERED (`refusalOrigin`: Nest's error envelope or a contract refusal code). A 404 is an account's absence only when core-service's JSON
     * says it; an edge's or a portal's "Not Found" page says nothing about the account. A status
     * synthesized from a parsed answer (the batch's absence) is the gateway's by construction.
     */
    readonly origin: ResponseOrigin = 'gateway'
  ) {
    super(`Failed to fetch user profile (${status}, ${origin})`);
    this.name = 'UserProfileFetchError';
  }
}

/**
 * The server NAMED this id as a deleted account (`deleted` in the batch answer): a typed answer
 * carrying no name, because none is kept. It is a 404 to every caller that only asks "is it
 * absent" (`isAbsentUserError`), and the one thing a renderer may add is the deleted-account label.
 */
export class DeletedAccountError extends UserProfileFetchError {
  constructor() {
    super(404);
    this.name = 'DeletedAccountError';
  }
}

/**
 * The server said this string is NOT an account id (`malformed` in the batch answer): the caller
 * asked about something no account could have. A DEFECT of the caller, never an answer about an
 * account - so it is not an absence (`isAbsentUserError` is false), is not labelled deleted, and
 * `displayName` logs it at warn like any failed lookup.
 */
export class MalformedUserIdError extends UserProfileFetchError {
  constructor() {
    super(400);
    this.name = 'MalformedUserIdError';
  }
}

/** `true` when the server answered that this account is deleted (see `DeletedAccountError`). */
export function isDeletedAccountError(e: unknown): boolean {
  return e instanceof DeletedAccountError;
}

/**
 * `true` when the refusal MEANS there is no such user, rather than that we could not go and ask.
 *
 * A 404 from this endpoint is an ANSWER - the account never existed, or was deleted, and neither
 * is a condition that a retry can change. Everything else (a throw with no response at all, a 5xx,
 * a 401 that the refresh path handles) is a failure to ASK, and only those are worth asking again.
 *
 * Classified HERE, at the throw, as a type - the two dispositions differ at three call sites, and a
 * distinction carried in prose is one exactly one of them would make.
 */
export function isAbsentUserError(e: unknown): boolean {
  return e instanceof UserProfileFetchError && e.status === 404 && e.origin === 'gateway';
}

async function requestMyProfile(): Promise<UserProfile> {
  const res = await apiFetch(`${coreUrl()}/api/users/me`);
  if (!res.ok) {
    throw new UserProfileFetchError(res.status, await refusalOrigin(res));
  }
  return (await res.json()) as UserProfile;
}

/**
 * The caller's own profile, shared for `MY_PROFILE_TTL_MS` and deduplicated while in flight.
 *
 * WHY IT IS CACHED AT ALL, when `fetchUserProfile` already was and this one was not. Its three
 * callers are all on interactive paths - the feed audience gate, opening a post, and the profile
 * screen - and none of them needs a reading fresher than the others. Without this, tapping the Fil
 * tab, then a post, then back cost three identical `GET /api/users/me`, each one a full round trip
 * ahead of any paint. The window matches `profileCache`'s, for the same reason: it is long enough
 * to cover one navigation burst and short enough that nobody reasons about staleness.
 *
 * EVERY FAILURE EVICTS, unlike the by-id cache. A 404 there is an answer - that account does not
 * exist - and can be held. A 404 here would mean the caller's own account vanished mid-session,
 * which is not a steady state worth remembering.
 */
const myProfile = new SharedCache<UserProfile>(30_000, { perReader: true });

/** Fetches the authenticated user's own profile from the core service. */
export function fetchMyProfile(): Promise<UserProfile> {
  return myProfile.load('me', async () => {
    const profile = await requestMyProfile();
    noteReaderSpaces(profile);
    return profile;
  });
}

/** The part of a profile the reader's SPACES are computed from (D16), as one comparable string. */
export function readerSpacesFingerprint(profile: {
  campus?: Campus | null;
  cursus?: CursusEntry[];
}): string {
  const cursus = (profile.cursus ?? [])
    .map((c) => `${c.formation}:${c.promo}`)
    .sort()
    .join(',');
  return `${profile.campus ?? ''}|${cursus}`;
}

/**
 * Records the campus and cursus the reader's own profile carries, and FORGETS EVERYTHING HELD ABOUT
 * THE READER ({@link forgetReaderCaches}) when they differ from the ones last recorded.
 *
 * WHY: the directory, the shop, the partnerships and the agenda are scoped by the reader's spaces
 * (D16, D37), and the caches holding them are per reader - so a campus or cursus changed by an
 * admin's correction, or by MiConnect between two sessions, would be drawn with the old campus until
 * each cache expired. The decision is made from DURABLE STATE (the last recorded value), never from
 * a clock: an unchanged profile forgets nothing, and the first reading of an account only records.
 */
export function noteReaderSpaces(profile: {
  campus?: Campus | null;
  cursus?: CursusEntry[];
}): void {
  if (typeof localStorage === 'undefined') return;
  const next = readerSpacesFingerprint(profile);
  const previous = localStorage.getItem(READER_SPACES_KEY);
  localStorage.setItem(READER_SPACES_KEY, next);
  if (previous === null || previous === next) return;
  console.log('[USER] campus or cursus changed: forgetting what was held about the reader');
  forgetReaderCaches();
}

/**
 * Forgets the cached own-profile, or replaces it with one the caller already holds.
 *
 * `updateMyProfile` hands back the row the server just wrote, so the edit path SEEDS rather than
 * evicts: dropping it would make the very next read pay a round trip to learn what the response in
 * hand already said.
 */
export function invalidateMyProfile(profile?: UserProfile): void {
  if (profile) myProfile.put('me', profile);
  else myProfile.invalidate();
}

/** In-flight / short-lived cache for user profiles. TTL: 30 s. Deduplicates simultaneous fetches. */
const profileCache = new Map<string, { promise: Promise<UserProfile>; expiresAt: number }>();

/**
 * The most ids one `GET /api/users/batch` may carry. Mirrors `MAX_PROFILE_BATCH` in
 * `apps/core-service/src/users/users.controller.ts`, which REFUSES a longer list - chunking here is
 * what keeps that refusal unreachable, and a chunk is a request, never a truncation.
 */
const PROFILE_BATCH_MAX = 100;

/**
 * Ids this session has already had a profile answer for. Read only by the batch's log line, which
 * says how many ids of a request are ASKED AGAIN (the cache expired) rather than asked for the first
 * time - the two causes of a restore's `users/batch` chatter call for different fixes (a window bound
 * to the restore, or a longer-lived answer), and only this count tells them apart.
 */
const profileIdsAnswered = new Set<string>();

type ProfileWaiter = { resolve: (p: UserProfile) => void; reject: (e: unknown) => void };

/**
 * The one gate every profile read goes through: ids asked in one turn travel together, ids asked
 * while a round is out leave together when it lands ({@link createBatchGate}).
 */
const profileGate = createBatchGate<ProfileWaiter>({
  name: 'users/batch',
  flush: (batch, round) => flushProfileBatch(batch, round),
  onFlushFailure: (waiter, e) => waiter.reject(e),
});
// A reader change frees the gate and aborts the bodies still being read (their callers reject, uncached).
registerPerReaderCache(() => profileGate.reset());

/**
 * Issues one request per chunk of `ids` and settles every waiting caller from its answer.
 *
 * An id the server NAMES in `deleted` is an ANSWER - that account is gone - so it rejects with a
 * `DeletedAccountError` (a 404 to every existing classification, `isAbsentUserError`). An answer
 * with no `deleted` field is an older server's, where absence is the plain 404. A transport failure rejects every
 * id in the chunk with what actually went wrong, which is not an answer and is not cached.
 */
async function flushProfileBatch(
  batch: Map<string, ProfileWaiter[]>,
  round: BatchRound
): Promise<void> {
  const ids = [...batch.keys()];
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += PROFILE_BATCH_MAX) {
    chunks.push(ids.slice(i, i + PROFILE_BATCH_MAX));
  }
  const headSeen = releaseAfter(round, chunks.length);
  // In parallel: a second chunk is a second request, never a second round trip waiting on the first.
  await Promise.all(
    chunks.map(async (chunk) => {
      const again = chunk.filter((id) => profileIdsAnswered.has(id)).length;
      console.debug(
        `[USER] profile batch: ${chunk.length} id(s), ${again} asked again after the cache expired`
      );
      try {
        let res: Response;
        try {
          res = await apiFetch(
            `${coreUrl()}/api/users/batch?ids=${chunk.map(encodeURIComponent).join(',')}`,
            { signal: round.signal }
          );
        } finally {
          // The head is in (or the request failed): the gate is free, the body is read outside it.
          headSeen();
        }
        if (!res.ok) throw new UserProfileFetchError(res.status, await refusalOrigin(res));
        const { users, deleted, malformed } = (await res.json()) as {
          users: UserProfile[];
          deleted?: string[];
          malformed?: string[];
        };
        // LEGACY SHIM (docs/wiki/legacy-compatibility.md, "The profile batch without `deleted`"):
        // a server older than 2026-10-18 has no `deleted` field and answers an unknown id by its
        // ABSENCE. That absence is the old answer, not a breach - a plain 404, cached, quiet.
        const legacyAnswer = deleted === undefined;
        if (legacyAnswer) {
          console.debug(
            '[USER] batch answer has no `deleted` field (older server) - absence = 404'
          );
        }
        const deletedIds = new Set(deleted ?? []);
        const malformedIds = new Set(malformed ?? []);
        const byId = new Map(users.map((u) => [u.id, u]));
        for (const id of chunk) {
          const profile = byId.get(id);
          if (profile) profileIdsAnswered.add(id);
          for (const waiter of batch.get(id) ?? []) {
            if (profile) waiter.resolve(profile);
            else if (deletedIds.has(id)) waiter.reject(new DeletedAccountError());
            else if (malformedIds.has(id)) waiter.reject(new MalformedUserIdError());
            else if (legacyAnswer) waiter.reject(new UserProfileFetchError(404));
            else {
              // Neither a profile nor a deletion from a server that SENDS `deleted`: it broke its
              // contract, which is not an answer about this account and must not be cached as one.
              console.error('[USER] batch answer names neither a profile nor a deletion', { id });
              waiter.reject(new UserProfileFetchError(502));
            }
          }
        }
      } catch (e) {
        for (const id of chunk) for (const waiter of batch.get(id) ?? []) waiter.reject(e);
      }
    })
  );
}

/**
 * Registers `userId` in the batch that goes out on the next microtask.
 *
 * ONE TURN OF THE EVENT LOOP IS THE WINDOW, and it is a window rather than a clock: everything
 * asked for in the same turn travels together, and nothing waits on a duration anybody could get
 * wrong. A longer window would coalesce more and would have to be justified in milliseconds against
 * a latency nobody controls; this one is justified by the event loop and is exact.
 *
 * WHAT IT IS WORTH, MEASURED RATHER THAN ASSUMED. The production trace of 2026-09-15 shows 19
 * conversation tiles each resolving its peer, and they do NOT all mount in one flush: the console
 * emits them in six bursts of three-ish, roughly 450 ms apart, because a tile appears as its
 * conversation's history replay finishes. So this alone turns 19 requests into 6, not into 1. It
 * becomes 1 exactly when the tiles do mount together, which is what the startup work is moving
 * towards - and the coalescer needs no revisiting when they do. No call site changes either way.
 */
function enqueueProfileFetch(userId: string): Promise<UserProfile> {
  return new Promise<UserProfile>((resolve, reject) => {
    profileGate.enqueue(userId, { resolve, reject });
  });
}

/** Fetches the public profile of another user by their Canari user ID. */
export function fetchUserProfile(userId: string): Promise<UserProfile> {
  const now = Date.now();
  const cached = profileCache.get(userId);
  if (cached && cached.expiresAt > now) return cached.promise;

  const promise = enqueueProfileFetch(userId);

  // Cache the promise so concurrent callers share the in-flight request.
  //
  // A REFUSAL THAT ANSWERS THE QUESTION STAYS CACHED FOR THE SAME TTL AS AN ANSWER THAT SUCCEEDED.
  // This used to evict on every rejection, "so the next caller retries rather than receiving the
  // same cached error" - true of a network drop, and meaningless for a 404: the user does not
  // exist, and asking a second time within thirty seconds cannot make one. Measured on the local
  // estate 2026-09-04: one channel message mentioning an absent account produced three identical
  // `GET /api/users/<id> -> 404` in a single check, one per mount of the mention chip. Only a
  // failure to ASK is evicted.
  profileCache.set(userId, { promise, expiresAt: now + 30_000 });
  promise.catch((e) => {
    // Only the entry THIS call wrote: a later fetch may already have replaced it.
    if (!isAbsentUserError(e) && profileCache.get(userId)?.promise === promise) {
      profileCache.delete(userId);
    }
  });
  return promise;
}

/** Searches users by display name (case-insensitive). Returns up to 10 results. */
export async function searchUsers(
  q: string
): Promise<Array<{ id: string; displayName: string | null }>> {
  if (!q.trim()) return [];
  const res = await apiFetch(`${coreUrl()}/api/users/search?q=${encodeURIComponent(q)}`);
  if (!res.ok) return [];
  return (await res.json()) as Array<{ id: string; displayName: string | null }>;
}

// `userExists` stood here with no caller anywhere in the repository. It was the same conflation
// this file has just been taught to avoid, in its purest form - `catch { return false }` reports
// "there is no such user" for a network that was merely down - so it is deleted rather than
// repaired: a predicate whose every consumer is imaginary cannot be measured against one.

/** Updates the authenticated user's mutable profile fields (bio and/or avatar). */
export async function updateMyProfile(data: {
  bio?: string;
  avatarMediaId?: string;
}): Promise<UserProfile> {
  const res = await apiFetch(`${coreUrl()}/api/users/me`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    // Typed, so the owed-writes base can tell a verdict (400) from a server that is down (5xx).
    throw await refusalFromResponse(res, `update profile refused (${res.status})`);
  }
  const profile = (await res.json()) as UserProfile;
  invalidateMyProfile(profile);
  noteReaderSpaces(profile);
  return profile;
}

/**
 * Permanently deletes the authenticated user's account and all associated data.
 * Throws if the server returns a non-204 response.
 * The caller is responsible for clearing local auth state and redirecting to /login.
 *
 * @returns the `sub` of the access token the server ACCEPTED for the delete - the account that is
 *   actually gone, which is not necessarily the one the page shows (another tab may have signed in
 *   as someone else meanwhile). `null` when the token names nobody readable.
 */
export async function deleteMyAccount(): Promise<{ deletedSubject: string | null }> {
  let bearer: string | null = null;
  const res = await apiFetch(`${coreUrl()}/api/users/me`, {
    method: 'DELETE',
    onAuthorization: (token) => (bearer = token),
  });
  if (res.status !== 204) {
    throw new Error(`Account deletion failed (${res.status})`);
  }
  const sub = bearer ? decodeTokenClaims(bearer)?.sub : undefined;
  return { deletedSubject: typeof sub === 'string' && sub ? sub : null };
}
