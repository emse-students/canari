import {
  currentUserId,
  fetchUserProfile,
  getSavedDisplayName,
  isAbsentUserError,
  isDeletedAccountError,
  MalformedUserIdError,
} from '$lib/stores/user';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { RequestDeadlineError } from '$lib/utils/requestDeadline';
import { m } from '$lib/paraglide/messages';
import type { ConversationType } from '$lib/types';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
// The sentinel is imported rather than restated: that a notice carries this sender id, and that no
// display name resolves for it, are one fact. This file held a private second copy of it.
import { SYSTEM_SENDER_ID } from '$lib/utils/chat/messageUtils';
import { noteAbsentUser } from './absentUsers';
import { nameFromColumns } from './nameFromColumns';
import { noteDeletedAccount, noteResolvedName } from './nameMirror';
import { noteRosterIdentity } from './rosterIdentity';
import { forgetPeerName, notePeerName, readPeerName } from './peerNameDirectory';
import { notificationNicknameScope, visibleNickname } from './conversationNicknames.svelte';

const displayNameCache = new Map<string, string>();
/**
 * What the lookups answered, REACTIVE, and read on a MISS only: a row drawn as pending re-reads when
 * the answer lands, whether it is a name, "Deleted account" or a profile naming nobody. Written from
 * the lookup's own callbacks, never from a sync read, which runs inside `$derived`.
 */
const answered = new SvelteMap<string, string>();
/** Bumped at a reconnect: a row still pending re-reads, and its component asks again. */
const linkSpell = new SvelteMap<'n', number>([['n', 0]]);
const inFlight = new Map<string, Promise<string | null>>();
const failedAt = new Map<string, number>();

/** The structured `firstName` column of each resolved profile, for the places that name a person already on screen. */
// REACTIVE, because a first name arrives AFTER the full name was already drawn: a `$derived` reading
// `getUserFirstNameSync` must recompute when the profile lands, and a plain Map notifies nobody.
const firstNameCache = new SvelteMap<string, string>();
/**
 * Ids whose profile was fetched at least once (answer or 404), so a name that was SEEDED without a
 * first name costs exactly one fetch to learn it - and a person with no `firstName` column costs one,
 * not one per call.
 */
const profileAsked = new SvelteSet<string>();
/** Set once the first malformed-id lookup of the session has been said. */
let malformedSaid = false;

const FAILURE_BACKOFF_MS = 2 * 60 * 1000;

/**
 * THE DENOMINATOR. A count of failures is not a rate, and only a rate can decide anything.
 *
 * The accusing `catch` below was added on 2026-08-16 because the symptom - nine of ten sidebar rows
 * reading "Utilisateur inconnu" for twenty seconds, twice, on both platforms - had reached a run log
 * with no line anywhere to explain it. It made the failures VISIBLE, and visible was still not
 * countable: one warn per lost name says nothing about whether that was one lookup in three or one
 * in three hundred, and those two answers argue for opposite things about `FAILURE_BACKOFF_MS`.
 *
 * A lookup that never reaches the network - a cache hit, the current user, the `system` sender, a
 * lookup already suppressed by the backoff - is NOT in the denominator. The question is how often a
 * fetch that was actually attempted came back a failure; folding cache hits in would drive the rate
 * towards zero exactly as the cache warmed, which is a measure of the cache rather than of the
 * fault.
 *
 * These live in the module rather than in a store because they are read at exactly one place: the
 * accusation itself. Nothing branches on them, so nothing can go wrong when they are wrong.
 */
let lookupsAttempted = 0;
let lookupsFailed = 0;
/** A lookup got NO ANSWER since the last reconnect, and that was said - once per spell. */
let noAnswerSaid = false;

/**
 * What the counters say right now, as a sentence.
 *
 * Exported so a test can read it and a debug surface can print it without either one reaching into
 * module state - and so the one place that formats this is the same in both.
 */
export function displayNameLookupStats(): {
  attempted: number;
  failed: number;
  failureRate: number;
} {
  return {
    attempted: lookupsAttempted,
    failed: lookupsFailed,
    failureRate: lookupsAttempted === 0 ? 0 : lookupsFailed / lookupsAttempted,
  };
}

/**
 * A FAILURE RECORDED WHILE THE NETWORK WAS DOWN IS EVIDENCE ABOUT THE NETWORK, NOT ABOUT THE USER.
 *
 * `failedAt` answers "did this lookup fail", and `shouldSkipRetry` reads it as "will this lookup
 * fail" - two different questions, and regaining connectivity refutes the second one outright. Until
 * this listener existed, one blip anonymised every affected row for the FULL two minutes even though
 * the link was back within seconds: measured 2026-08-16, where a deliberate radio outage left the
 * phone logging `failed to lookup address information` for every profile fetch, and the sidebar then
 * read "Utilisateur inconnu" on 9 of 10 rows well after the radios returned.
 *
 * A SHORTER TIMER WOULD NOT HAVE BEEN THE FIX - it would only have made the same wrong answer
 * shorter. The backoff still earns its keep against a server that is genuinely refusing, which is the
 * case it was written for; what it may not do is outlive the condition it recorded.
 */
connectivity.onReconnect(() => {
  noAnswerSaid = false;
  if (failedAt.size === 0) return;
  // After `failedAt` is cleared below: the effects this wakes run in a later microtask.
  linkSpell.set('n', (linkSpell.get('n') ?? 0) + 1);
  console.log(
    `[DISPLAYNAME] connectivity returned - retrying ${failedAt.size} suppressed lookup(s)`
  );
  failedAt.clear();
});

function normalizeUserId(userId: string): string {
  return userId.trim().toLowerCase();
}

function shouldSkipRetry(userId: string): boolean {
  const ts = failedAt.get(userId);
  return typeof ts === 'number' && Date.now() - ts < FAILURE_BACKOFF_MS;
}

/** Whether a profile carries any of the three columns {@link formatProfileDisplayName} names from. */
function profileHasName(profile: {
  firstName?: string | null;
  lastName?: string | null;
  displayName?: string | null;
}): boolean {
  return Boolean(
    profile.firstName?.trim() || profile.lastName?.trim() || profile.displayName?.trim()
  );
}

/**
 * The name a person is called, from the three columns that could carry one.
 *
 * THE PRECEDENCE IS `firstName lastName` FIRST, AND IT IS NOW THE SAME ON THE SERVERS.
 * Both chat-delivery-service and social-service preferred `displayName` until 2026-09-22, so the
 * same account could be titled one way in a push notification and another way in the screen that
 * notification opened - reported by the user on 2026-09-18. The pair wins because it is the
 * STRUCTURED identity: {@link getUserInitials}, the trombinoscope's sort and the `firstNameOnly`
 * chat label are all derived from it, so preferring anything else names a person one way and
 * abbreviates them another. `displayName` is Authentik's free-form `name` claim.
 *
 * The contract is `libs/contracts/user-display-name.cases.json` and this function is asserted
 * against it by `displayName.contract.test.ts`, as are the two server copies. Exported for that
 * test and for the callers that already hold a profile and must not seed the cache with a name
 * built some other way.
 *
 * The unknown-user LABEL is this implementation's own answer to "the row carries no name", which
 * the contract deliberately does not pin: a server returns '' or the raw id, and neither is
 * something a person should read.
 */
export function formatProfileDisplayName(profile: {
  firstName?: string | null;
  lastName?: string | null;
  displayName?: string | null;
}): string {
  return nameFromColumns(profile) || m.user_unknown_label();
}

/**
 * Seeds the display-name cache with an already-known name (e.g. from a search result),
 * so subsequent sync reads show the name instantly instead of the raw user ID.
 *
 * A caller holding the STRUCTURED `firstName` passes it too: the name and the first name are two
 * columns of one row, and seeding only the first used to leave {@link getUserFirstNameSync} on the
 * full name for good, because {@link resolveUserDisplayName} answers from the name cache. A caller
 * with only a bare display name omits it - the resolver then fetches the profile once.
 */
export function seedUserDisplayName(userId: string, name: string, firstName?: string | null): void {
  const normalized = normalizeUserId(userId);
  const trimmed = name.trim();
  if (trimmed) {
    displayNameCache.set(normalized, trimmed);
    // The phone's own copy of names, for a mention banner drawn natively (WP-MENTION-NAME), and of
    // first names, for an unnamed group's push drawn while the app is dead.
    noteResolvedName(normalized, trimmed, firstName);
    notePeerName(currentUserId(), normalized, trimmed);
  }
  const first = firstName?.trim();
  if (first) firstNameCache.set(normalized, first);
}

/**
 * Returns an already-known display name, or `null` when nothing is known yet.
 *
 * Unlike {@link getUserDisplayNameSync}, this never invents a placeholder. Callers that
 * persist the result - system message text is stored server-side and can never be
 * re-resolved - must be able to tell "not resolved yet" from a real name, otherwise they
 * bake the "unknown user" label into content that outlives the cache miss.
 */
export function peekUserDisplayName(userId: string): string | null {
  const normalized = normalizeUserId(userId);

  const cached = displayNameCache.get(normalized);
  if (cached) return cached;

  if (currentUserId()?.toLowerCase() === normalized) {
    const me = getSavedDisplayName()?.trim();
    if (me) {
      displayNameCache.set(normalized, me);
      return me;
    }
  }

  // THE LOCAL SOURCE, BEFORE ANY ROUND TRIP: a name this device resolved in an earlier launch. Not
  // put in `displayNameCache`, so `resolveUserDisplayName` still asks the server and refreshes it.
  return readPeerName(currentUserId(), normalized);
}

/**
 * The given name of a resolved profile, read from its `firstName` column - never cut out of the
 * full name, which breaks on compound given names. `fallback` (the full name the caller holds) is
 * what answers until the profile has been fetched, or when it carries no first name.
 *
 * `scope` is the conversation the name is drawn in (see {@link getUserDisplayNameSync}): a nickname
 * set there replaces the first name too, since it replaces the person's name as a whole.
 */
export function getUserFirstNameSync(userId: string, fallback: string, scope?: string): string {
  return visibleNickname(scope, userId) ?? firstNameCache.get(normalizeUserId(userId)) ?? fallback;
}

/**
 * The name to draw for `userId`, from what is already known - never a fetch.
 *
 * **`scope` IS THE CONVERSATION THE NAME IS DRAWN IN, AND THE ONLY DOOR A NICKNAME HAS.** A nickname
 * set in a DM, a group or a community ("Modifier les pseudos") overrides the profile name THERE and
 * nowhere else (`conversationNicknames.svelte.ts`): a caller drawing inside a conversation - or a
 * NOTIFICATION about it (owner, 2026-11-14) - passes its scope; a caller drawing anywhere else - a
 * profile, a picker, a stored notice - passes none and gets the profile name. No call site reads a
 * nickname itself.
 */
export function getUserDisplayNameSync(userId: string, fallback?: string, scope?: string): string {
  const nickname = visibleNickname(scope, userId);
  if (nickname) return nickname;
  const normalized = normalizeUserId(userId);
  const cached = displayNameCache.get(normalized);
  if (cached) return cached;

  if (currentUserId()?.toLowerCase() === normalized) {
    const me = getSavedDisplayName();
    if (me?.trim()) {
      const value = me.trim();
      displayNameCache.set(normalized, value);
      return value;
    }
  }

  // The directory of earlier launches answers before the caller's fallback or the label (see
  // `peerNameDirectory.ts`): a cold start on a slow link names its rows on the first frame.
  const remembered = readPeerName(currentUserId(), normalized);
  if (remembered) return remembered;

  // NOTHING KNOWN YET: this read subscribes the caller to the answer and to the next reconnect.
  linkSpell.get('n');
  const landed = answered.get(normalized);
  if (landed) return landed;

  // A FAILED LOOKUP MAY NOT OVERRULE A NAME THE CALLER ALREADY HAS. There used to be a branch here
  // returning the label during the backoff window, whose stated purpose - "don't flicker between the
  // raw ID and the label" - was already served by the line below, which never returns an id either.
  // What it actually did was DIFFERENT: it dropped the caller's `fallback`. So a conversation row
  // that knew perfectly well whose it was rendered as "Utilisateur inconnu" for two minutes because
  // one unrelated profile fetch had failed. Not knowing a name is not the same as knowing there is
  // none, and only the second may erase what the caller brought.
  return fallback?.trim() || m.user_unknown_label();
}

/**
 * The name to put on a NOTIFICATION for a message from `senderId`, and the one fallback that is
 * not a guess.
 *
 * A CONVERSATION'S NAME IS NOT A PERSON'S, AND `name` IS THE ONE FIELD THAT CAN BE NEITHER.
 * `notifyInbound` passed `convo.name` to {@link getUserDisplayNameSync} as the fallback, and on a
 * COLD START that fallback always wins: the display-name cache is empty, the message is being
 * replayed into an app that has just launched, and nothing has resolved anybody yet. For a DM
 * `convo.name` is the MLS group key `me::peer`, so the notification was titled with a handle -
 * the second half of `G2`, reported 2026-09-18 as *"on a le slug au lieu du prenom"*. It reads as
 * an unrelated glitch and is the same launch.
 *
 * `contactName` is documented as the peer's username for a DM and the group's display name for a
 * group, so it is never a key - which makes it the right fallback for a DM and a HONEST one for a
 * group, where the banner names the group anyway and the alternative is a handle. `name` is only
 * reached where the conversation is not a DM, the one shape in which it cannot be `me::peer`.
 *
 * THE SENDER'S NICKNAME IN THAT CONVERSATION WINS (owner, 2026-11-14: *"comme sur Messenger, tous
 * les pseudos"*, reversing the 2026-11-08 rule that kept nicknames out of every notification).
 * `conversationKey` is what the notification is about; its scope ({@link notificationNicknameScope}:
 * the group itself, or a salon's community) is handed to the one resolver, so the screen and the
 * notification apply the same block rule. The native push path applies it to the copy
 * `nicknameMirror.ts` keeps (`libs/contracts/notification-nickname.cases.json`).
 */
export function notificationSenderName(
  senderId: string,
  conversationKey: string,
  convo: { name: string; contactName: string; conversationType?: ConversationType }
): string {
  const fallback =
    convo.contactName?.trim() || (convo.conversationType === 'direct' ? '' : convo.name?.trim());
  const scope = notificationNicknameScope(conversationKey, convo.conversationType) ?? undefined;
  return getUserDisplayNameSync(senderId, fallback, scope);
}

/**
 * {@link notificationSenderName} AFTER ASKING FOR THE NAME, because a cold cache is the ordinary case.
 *
 * The sync form answers from the cache, and on a conversation never opened since launch the cache
 * holds nobody: a GROUP then fell back to its own title, so the banner's sender line read the group
 * name (`NME`) where the person's belonged and the native builder, which takes "group name equals
 * sender name" for a DM, drew no group shape at all (Pixel 6a, prod 1.2.7, 2026-10). The name is
 * fetched once per sender (the resolver caches it and backs off on failure), and a lookup that still
 * leaves only the conversation's title is ACCUSED rather than silently shown.
 */
export async function resolveNotificationSenderName(
  senderId: string,
  conversationKey: string,
  convo: { name: string; contactName: string; conversationType?: ConversationType }
): Promise<string> {
  // A nickname in that conversation names the sender without any profile lookup.
  const scope = notificationNicknameScope(conversationKey, convo.conversationType);
  const nickname = visibleNickname(scope, senderId);
  if (nickname) {
    console.debug(
      `[NOTIF] sender ${senderId.slice(0, 8)} named by their nickname in this conversation`
    );
    return nickname;
  }
  if (peekUserDisplayName(senderId) === null) {
    await resolveUserDisplayName(senderId);
  }
  if (convo.conversationType !== 'direct' && peekUserDisplayName(senderId) === null) {
    // A lookup that keeps failing (backoff, a refused profile) would otherwise title EVERY message of
    // that one member with the group's name, and the native builder reads "group name == sender
    // name" as a DM. The unknown-user label is honest; the group title is a different person.
    console.warn(
      `[NOTIF] No display name for sender ${senderId} after a lookup - the banner says "${m.user_unknown_label()}" rather than naming the conversation as its sender`
    );
    return m.user_unknown_label();
  }
  return notificationSenderName(senderId, conversationKey, convo);
}

/**
 * The name for a ROSTER ROW THAT ALREADY CARRIES ITS OWN NAME COLUMNS.
 *
 * Four screens wrote this by hand and every one of them was wrong in the same way:
 * `getUserDisplayNameSync(id) || member.displayName?.trim() || member.userId`. The first call never
 * returns a falsy value - it answers with the unknown-user label when it knows nothing - so the two
 * fallbacks behind it were unreachable and an association's member list read "Utilisateur inconnu"
 * on a cold load, with the roster's own name sitting unused in the row beside it. The parameter
 * this needed has existed all along: {@link getUserDisplayNameSync} takes a `fallback` precisely so
 * that not knowing a name cannot erase one the caller brought.
 *
 * The cache still wins, which is what those call sites meant: it is warm on an SPA navigation and
 * it holds what the profile endpoint actually returned. The row is what answers when it is not.
 */
export function rosterDisplayName(member: {
  userId: string;
  displayName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}): string {
  return getUserDisplayNameSync(member.userId, formatProfileDisplayName(member));
}

export async function resolveUserDisplayName(userId: string): Promise<string | null> {
  const normalized = normalizeUserId(userId);

  // Not a user: no name to resolve, and a fetch could only 404. Null, not the "unknown user"
  // label - a system message is rendered from its event, never from a sender name.
  if (normalized === SYSTEM_SENDER_ID) return null;

  // NOR IS THE ABSENCE OF ONE. A caller writing `authorId ?? ''` is stating that there is no user
  // here; `GET /api/users/` cannot turn that into a name and was 404ing once per mount. Null for the
  // same reason as above - the caller's own fallback label is the answer, and it already has it.
  if (!normalized) return null;

  const cached = displayNameCache.get(normalized);
  // A name seeded without its first name is not "resolved" for the one reader that needs the first
  // name: fetch the profile ONCE for it. The name stays the answer if that fetch cannot improve it.
  const needsFirstName =
    !!cached && !firstNameCache.has(normalized) && !profileAsked.has(normalized);
  if (cached && !needsFirstName) return cached;
  if (shouldSkipRetry(normalized)) return cached ?? null;

  if (inFlight.has(normalized)) {
    return inFlight.get(normalized)!.then((v) => v ?? cached ?? null);
  }

  // Counted HERE rather than at the top of the function: everything above this line returned
  // without asking the network, and a lookup that never left is not a lookup that could fail.
  lookupsAttempted += 1;

  // THE ACCOUNT THE LOOKUP WAS ASKED FOR, taken before the fetch: a name that lands after a
  // switch of account must not be filed under the account that is on screen by then.
  const askedFor = currentUserId();
  const promise = fetchUserProfile(normalized)
    .then((profile) => {
      const value = formatProfileDisplayName(profile);
      profileAsked.add(normalized);
      noteRosterIdentity(normalized, profile);
      // WHAT THIS CONDITION MEANT AND WHAT IT DOES ARE NOT THE SAME. It asks "is the result
      // different from the raw user id", which was written against this function's doc comment
      // ("firstName+lastName > displayName > id") - and the function returns the LABEL, never the
      // id. So the test is true for every profile that has ever been fetched, and the branch below
      // it has never run. Left as an explicit ANSWER rather than a repair: a profile that really
      // carries no name is a definitive result and caching the label for it is correct (the spec
      // pins exactly that). The dead `failedAt.set` is gone because a resolved fetch is not a
      // failure, whatever the profile turned out to contain.
      displayNameCache.set(normalized, value);
      answered.set(normalized, value);
      // Mirrored only when the profile carries a name: the unknown-user LABEL is this app's word
      // for "no name", and a banner would print it as if it were one (WP-MENTION-NAME).
      if (profileHasName(profile)) {
        noteResolvedName(normalized, value, profile.firstName);
        notePeerName(askedFor, normalized, value);
      }
      const first = profile.firstName?.trim();
      if (first) firstNameCache.set(normalized, first);
      failedAt.delete(normalized);
      return value;
    })
    .catch((e) => {
      // A REFUSAL THAT ANSWERS THE QUESTION IS NOT A FAILURE TO ASK IT, AND ONLY ONE OF THEM IS
      // WORTH ASKING AGAIN. This file says twice, in two other docblocks, that not knowing a name
      // is not the same as knowing there is none - and until this branch existed it had no way to
      // write the second down. A 404 went into `failedAt` beside a dead radio and inherited all
      // three of that entry's properties, every one of them wrong for it: a two-minute expiry after
      // which the app asks again for an account that will never exist, an accusing `warn` for
      // something that did not fail, and a place in the failure RATE that exists to decide whether
      // the backoff is earning its keep. `connectivity.onReconnect` then CLEARED it, so regaining
      // the network provoked a fresh round of the same 404s.
      //
      // The answer goes into the ordinary cache rather than into a second structure, because that
      // is exactly what the cache holds: the best name for this id. For an account that does not
      // exist the best name IS the unknown-user label - the same answer `formatProfileDisplayName`
      // already returns for a profile that exists and carries no name - so every reader, sync or
      // async, peek or resolve, needs no new case, and the chip stops rendering a bare `@`. It is
      // permanent for the session on purpose: nothing that happens later turns a deleted account
      // back into a name, so there is nothing here for a timer or a reconnect to revise.
      //
      // Measured on the local estate 2026-09-04: one channel message mentioning an absent account
      // re-fetched its profile once per chip mount, in every check that opened that conversation.
      if (isAbsentUserError(e)) {
        profileAsked.add(normalized);
        noteAbsentUser(normalized);
        // The server says this account does not exist: no native banner may name it again, seeded
        // name or not (WP-MENTION-NAME) - the phone's copy drops it, and a banner says "someone".
        noteDeletedAccount(normalized);
        // Nor may the directory keep drawing it from the device.
        forgetPeerName(askedFor, normalized);
        // A seeded name outranks the label: the 404 here was only a first-name lookup.
        if (cached) return cached;
        const label = isDeletedAccountError(e) ? m.user_deleted_label() : m.user_unknown_label();
        console.log(
          `[DISPLAYNAME] no such user - the server answered it is gone, so this id renders as ` +
            `"${label}" for the rest of the session and is not asked for again`,
          { userId: normalized }
        );
        displayNameCache.set(normalized, label);
        answered.set(normalized, label);
        failedAt.delete(normalized);
        return label;
      }
      // A STRING NO ACCOUNT CAN HAVE IS NEVER GOING TO BECOME ONE (the server's `malformed`, by the
      // mint rule). It is a defect of whoever asked, so it is neither "deleted" (no noteDeletedAccount,
      // no label claiming a deletion) nor a failure to ask (no backoff: a timer would only re-ask a
      // question whose answer cannot change, and each ask would print the string - a person's name when
      // a payload carried names instead of ids). Settled for the session in the ordinary cache, said
      // ONCE per session with no value in the line.
      if (e instanceof MalformedUserIdError) {
        profileAsked.add(normalized);
        if (!malformedSaid) {
          malformedSaid = true;
          console.warn(
            `[DISPLAYNAME] a lookup asked for something that is not an account id (length ${normalized.length}) - ` +
              `a caller handed over a name or a sentence instead of an id; it renders as "unknown" for the ` +
              `session and is not asked for again`
          );
        }
        if (cached) return cached;
        const label = m.user_unknown_label();
        displayNameCache.set(normalized, label);
        answered.set(normalized, label);
        failedAt.delete(normalized);
        return label;
      }
      // NO ANSWER IS NOT A FAILED LOOKUP OF THIS USER. The accusation below promises "for the next
      // 120s with no retry", which is false for a transport failure - the reconnect listener above
      // clears the backoff the moment the server answers - and it printed once per user: six lines
      // on the Mi 9T's offline cold start (2026-10-15), each counting into a rate that exists to
      // judge a REFUSING server. Said once per spell instead, with what actually happens.
      // BY THE TRANSPORT TYPES ONLY - `TransportFailureError` (typed at the throw by `trackedFetch`,
      // `refresh` and the Tauri fetch) or a deadline - never by `TypeError` at large, which a
      // programming bug throws too and which must keep its accusation below.
      if (e instanceof TransportFailureError || e instanceof RequestDeadlineError) {
        failedAt.set(normalized, Date.now());
        if (!noAnswerSaid) {
          noAnswerSaid = true;
          console.warn(
            `[DISPLAYNAME] profile lookups get no answer (${String(e)}) - an uncached name renders ` +
              `as "unknown" until the server answers again, then every such lookup is asked again`
          );
        }
        return cached ?? null;
      }
      // THE ONLY PLACE THAT KNOWS A NAME WAS LOST, AND IT USED TO SAY NOTHING. This file had no
      // logging at all, so a fallback that anonymises a conversation row could not be counted and
      // its rate against the population was unknown - which is how "9 of 10 rows read Utilisateur
      // inconnu" reached a run log with no matching line anywhere to explain it (2026-08-16, both
      // platforms). It ACCUSES because it is a fallback, not a path: one failure here hides this
      // user's name everywhere for FAILURE_BACKOFF_MS, without a single retry, and the previous
      // instance of this symptom survived for months because reloading hid it.
      lookupsFailed += 1;
      // The rate rides ON the accusation, so one line answers both "did a name get lost" and "how
      // often does that happen here" - the second is what decides whether a two-minute suppression
      // with no retry has a case, and it is unanswerable from a log of bare events.
      const stats = displayNameLookupStats();
      console.warn(
        `[DISPLAYNAME] profile fetch failed - this user renders as "unknown" for the next ${
          FAILURE_BACKOFF_MS / 1000
        }s with no retry (${stats.failed}/${stats.attempted} lookups failed this session, ${(
          stats.failureRate * 100
        ).toFixed(1)}%)`,
        { userId: normalized, error: e }
      );
      failedAt.set(normalized, Date.now());
      if (cached) return cached;
      // NULL, NOT THE LABEL - "I could not find out" is what happened, and it is already what this
      // function returns for every other unresolved case (the system sender, the backoff window).
      // Returning the label instead made a failure indistinguishable from an answer, and all
      // twenty-six call sites are written as `if (resolved) use it`: every one of them therefore
      // OVERWROTE a name it already had with "Utilisateur inconnu" on the first failed fetch, and
      // then stopped doing so for the rest of the backoff - the same event rendering two different
      // ways depending on how recently it had happened. Rendering the label is the caller's
      // decision and `getUserDisplayNameSync` already makes it.
      return null;
    })
    .finally(() => {
      inFlight.delete(normalized);
    });

  inFlight.set(normalized, promise);
  return promise;
}

/**
 * Resolves display names for multiple IDs concurrently.
 * Returns a getter function (id) => name for building system message text.
 *
 * Uses {@link peekUserDisplayName} rather than {@link getUserDisplayNameSync}: the latter
 * answers with the "unknown user" label on a cache miss, which is indistinguishable from a
 * real name and would short-circuit the fetch below for every user except the caller.
 */
export async function resolveDisplayNames(ids: string[]): Promise<(id: string) => string> {
  const map = new Map<string, string>();
  await Promise.all(
    ids.map(async (id) => {
      const norm = normalizeUserId(id);
      const known = peekUserDisplayName(norm);
      if (known) {
        map.set(norm, known);
        return;
      }
      const resolved = await resolveUserDisplayName(norm);
      // `null` now also covers a fetch that FAILED, which used to arrive here as the label. Keeping
      // the id is the decision this function already made for the other unresolved cases, and its
      // reason holds for this one too: the text built here is STORED, so a label baked into it
      // outlives the outage that produced it, while an id can still be resolved by a later reader.
      map.set(norm, resolved ?? id);
    })
  );
  return (id: string) => map.get(normalizeUserId(id)) ?? id;
}

/**
 * The name of `id` from what this device already holds, or the id itself - NEVER A ROUND TRIP.
 *
 * For a sentence that is STORED and drawn where no request may be awaited: the archive walk draws a
 * notice while its page's row mark stands, and a mark never spans a request (rows before ratchet,
 * docs/wiki/frontend/modules/chat.md). A miss keeps the id, the decision {@link resolveDisplayNames}
 * already makes for a failed lookup, so the hex-id pass names it once the row is stored
 * (`retroactivelyResolveHexIds`) and a notice's renderer names it from the ids the row carries.
 */
export function knownDisplayNameOrId(id: string): string {
  return peekUserDisplayName(id) ?? id;
}

/**
 * Get user initials for avatar placeholder.
 * Priority: (firstName initial + lastName initial) > firstName initial > lastName initial > first letter of displayName/id
 */
export function getUserInitials(
  userId: string,
  profile?: {
    firstName?: string | null;
    lastName?: string | null;
    displayName?: string | null;
    id?: string;
  }
): string {
  const p = profile || { id: userId };
  const first = p.firstName?.trim().charAt(0)?.toUpperCase() || '';
  const last = p.lastName?.trim().charAt(0)?.toUpperCase() || '';

  if (first && last) {
    return first + last;
  }
  if (first) {
    return first;
  }
  if (last) {
    return last;
  }

  const display = (p.displayName?.trim() || '?').charAt(0).toUpperCase();
  return display;
}
