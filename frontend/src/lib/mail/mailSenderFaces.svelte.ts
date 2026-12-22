import { SvelteMap } from 'svelte/reactivity';
import { onBlocksChanged } from '$lib/users/blocks';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { apiFetch } from '$lib/utils/apiFetch';
import { coreUrl } from '$lib/utils/apiUrl';
import { currentUserId } from '$lib/stores/userState.svelte';
import { Log } from '$lib/utils/Log';
import { registerPerReaderCache } from '$lib/utils/sharedCache';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { mailClassOf, normalizeMailAddress } from './eligibility';
import { forgetMailFaceOf, forgetMailFacesMirror, mirrorMailFaces } from './mailFacesMirror';
import {
  clearMailSenderMembers,
  forgetMailSenderMember,
  noteMailSenderMembers,
  registerMirrorGate,
} from './mailSenderMembers';
import { mailNotificationsWanted } from './mailWatchSwitch.svelte';

/**
 * WHICH SCHOOL-MAIL SENDERS ARE CANARI MEMBERS, so the Mail tab draws their Canari face
 * (docs/wiki/mail-client.md#d13---a-senders-canari-face-lead-2026-11-30).
 *
 * The server answers `POST /api/users/mail-senders` with `{ address -> user id }` for the addresses
 * that name a member the reader may see; the face itself is then the ordinary `Avatar` of that id,
 * through the app's ONE avatar cache (`userAvatarCache.ts`), so a photo the reader has seen in a chat
 * draws from memory here too.
 *
 * - ONLY SCHOOL ADDRESSES LEAVE THE DEVICE (`mailClassOf`, and no longer than the contract's bound):
 *   an outside sender cannot be a verified member, so asking about one would only tell the server
 *   who writes to the reader. A school sender DOES tell it, at the moment of the request, that this
 *   address wrote to the mailbox on screen - the cost D13 states; nothing on the server keeps it.
 * - ONLY A FACE ON SCREEN ASKS: a new-mail notice reads the answers already held and asks nothing.
 * - ONE REQUEST PER BURST: every row of a list asks in the same task, and the asks are gathered and
 *   sent once, in chunks of {@link MAX_ASKED_PER_REQUEST} (the server's bound).
 * - NO CLOCK. A MEMBER answer is held for the life of the page, keyed by the normalised address,
 *   and forgotten at the two events that can change it here: the signed-in reader changes
 *   (`registerPerReaderCache`), or the reader blocks or unblocks someone on this device
 *   (`onBlocksChanged`), after which every face on screen asks again.
 * - A NEGATIVE ANSWER ("no member", "cannot tell") IS ONLY AS OLD AS THE MAILBOX VISIT: on Android a
 *   page lives as long as the process, so a sender who joined Canari (or whose digest the nightly
 *   sync wrote) after the first answer would keep initials for days. It is dropped when a Mail
 *   screen opens and when the app returns to the foreground ({@link reaskUnmatchedMailSenders}).
 * - A FAILED ASK IS NOT AN ANSWER: the addresses stay unknown (initials drawn) and are asked again
 *   the next time a row needing them is drawn - never by a timer.
 * - A REFUSAL ABOUT THE READER IS HELD FOR THE PAGE (review of #4289): a 403 (this account has no
 *   mail class) or a 429 coded `MAIL_SENDERS_DAILY_CAP` says no sender of this reader gets a face
 *   from here on, so nothing more is asked until the reader changes - a block changed here does not
 *   lift it. A 429 with no code is the per-minute throttle: no answer, asked again at the next draw.
 * - THE NATIVE NOTICE'S MAP IS FED FROM THESE SAME ANSWERS (Android, `mailFacesMirror.ts`): the
 *   members a lookup found are written down sealed for the background watcher's notice, which asks
 *   the network nothing; a block changed here erases it.
 * - `unknown: true` (the Mail switch is off on the server, or the estate has no digest key) is
 *   "cannot tell" (`false`): those senders keep the initials, and no Gravatar is asked for them.
 */

/** The code of core-service's refusal past the daily cap of distinct senders (`refusal-codes.ts`). */
const MAIL_SENDERS_DAILY_CAP = 'MAIL_SENDERS_DAILY_CAP';

/**
 * The most addresses one request names: `maxAddressesPerRequest` of
 * `libs/contracts/mail-senders.json`, which core-service's refusal is held to as well.
 */
export const MAX_ASKED_PER_REQUEST = 50;

/**
 * The longest address ever sent (`maxAddressLength` of the same contract, RFC 5321): a longer one
 * can name no member, so it is "no member" here at once and asked of nobody.
 */
export const MAX_ASKED_ADDRESS_LENGTH = 320;

/** Whether `address` may be asked about: a school address of a possible length. */
function isAskable(address: string | null | undefined): address is string {
  return !!address && address.length <= MAX_ASKED_ADDRESS_LENGTH && mailClassOf(address) !== null;
}

/**
 * normalised address -> the member's id, `null` when the server said "no member", `false` when it
 * said it CANNOT TELL (no digest key on the estate, or a 403: this account may not ask). `false` is
 * held like an answer - it is not asked again - but it is NOT "no member": nothing is asked of any
 * third party about that sender (D14, review of #4323).
 */
const answers = new SvelteMap<string, string | null | false>();
/** Addresses waiting for the burst's request. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a screen
const queued = new Set<string>();
/** Addresses a request is out for. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a screen
const asking = new Set<string>();
let flushQueued = false;
/**
 * Why the server refused this READER, once it has (`'no-class'` or `'daily-cap'`): no sender is asked
 * about again until the reader changes. Not reactive: the faces already drawn hold their initials.
 */
let readerRefused: 'no-class' | 'daily-cap' | null = null;
/**
 * Bumped by every forget. An answer to a request sent before it is about a reader or a set of blocks
 * that no longer holds, so it is dropped; and every face reads it ({@link canariSenderOf}), so each
 * one on screen asks again at once, for the reader and the blocks that hold now.
 */
let generation = $state(0);
/** Bumped by a reconnect that finds senders deferred offline; the drawing effects read it. */
let retryEpoch = $state(0);
/** Whether a lookup was deferred offline since the last reconnect. */
let deferredOffline = false;

// The gate every mail face write asks (`mailSenderMembers.ts` says why it is registered here, from the
// Mail screen's module, and not imported by the modules a chat worker reaches).
registerMirrorGate((userId) => mailNotificationsWanted(userId));

registerPerReaderCache(() => {
  readerRefused = null;
  forgetMailSenderFaces();
});
onBlocksChanged(() => {
  Log.d('MAIL-FACE', 'blocks changed here - every sender is asked again');
  forgetMailSenderFaces();
  // The native notice's map was written under the old blocks: erased, restated as faces are asked again.
  void forgetMailFacesMirror(currentUserId());
});

/** The epoch a sender deferred offline waits on, read by the drawing effect itself. */
export function senderRetryEpoch(): number {
  return retryEpoch;
}

/** Connectivity PROVEN again offers the senders deferred offline to their next ask (reactive). */
connectivity.onReconnect(() => {
  if (!deferredOffline) return;
  deferredOffline = false;
  Log.d('MAIL-FACE', 'reconnected: the senders deferred offline are offered again');
  retryEpoch++;
});

/**
 * The Canari member `address` belongs to: their id, `null` when it is none (or not a school
 * address), `false` when Canari cannot tell, `undefined` while nobody has answered yet. Reactive: a
 * `$derived` reading it follows the answer.
 */
export function canariSenderOf(
  address: string | null | undefined
): string | null | false | undefined {
  if (!isAskable(address)) return null;
  void generation;
  const answer = answers.get(normalizeMailAddress(address));
  // A reader the server refused gets "cannot tell" for every sender, the ones never asked included.
  return answer === undefined && readerRefused ? false : answer;
}

/**
 * Asks, with the rest of this burst, which member `address` belongs to - a no-op for an address
 * already answered, already asked, or not a school address.
 */
export function wantCanariSender(address: string | null | undefined): void {
  if (!isAskable(address) || readerRefused) return;
  const key = normalizeMailAddress(address);
  if (answers.has(key) || asking.has(key)) return;
  queued.add(key);
  if (flushQueued) return;
  flushQueued = true;
  queueMicrotask(() => {
    flushQueued = false;
    const burst = [...queued];
    queued.clear();
    void askCanariSenders(burst);
  });
}

/**
 * Asks the server about every address of `addresses` that is a school address not yet answered nor
 * asked, and resolves once those answers are in (or the ask failed, logged). Never throws. Only the
 * faces drawn on screen ask (`wantCanariSender`); a new-mail notice reads the answers held and
 * never asks (`mailNotify.ts`).
 */
export async function askCanariSenders(addresses: readonly string[]): Promise<void> {
  if (readerRefused) return;
  const fresh = addresses
    .filter(isAskable)
    .map(normalizeMailAddress)
    .filter((a, i, all) => all.indexOf(a) === i && !answers.has(a) && !asking.has(a));
  if (fresh.length === 0) return;
  if (connectivity.isOffline) {
    // Known offline (the store's verdict, never `navigator.onLine` alone): the lookup is DEFERRED,
    // not failed. Nothing is held, so the next draw while reachable asks.
    deferredOffline = true;
    Log.d('MAIL-FACE', `${fresh.length} sender(s) not looked up - offline, asked at the next draw`);
    return;
  }
  const chunks: string[][] = [];
  for (let i = 0; i < fresh.length; i += MAX_ASKED_PER_REQUEST) {
    chunks.push(fresh.slice(i, i + MAX_ASKED_PER_REQUEST));
  }
  await Promise.all(chunks.map((c) => askOnce(c)));
}

async function askOnce(chunk: string[], revalidating = false): Promise<void> {
  const sentIn = generation;
  // The reader the question is asked FOR, held now: the answer is written down for that reader or
  // for none (a sign-out between the ask and the answer must not file it under the next account).
  const reader = currentUserId();
  for (const a of chunk) asking.add(a);
  try {
    const res = await apiFetch(`${coreUrl()}/api/users/mail-senders`, {
      method: 'POST',
      body: JSON.stringify({ addresses: chunk }),
    });
    if (sentIn !== generation) {
      Log.d('MAIL-FACE', `${chunk.length} answer(s) dropped - asked before a forget`);
      return;
    }
    if (res.status === 403) {
      // An ANSWER about the reader, and "cannot tell", not "no member": this account has no mail
      // class, so Canari says nothing of any sender. Held for the page; a new reader forgets it.
      refuseReader('no-class', chunk);
      return;
    }
    if (res.status === 429 && (await refusalCodeOf(res)) === MAIL_SENDERS_DAILY_CAP) {
      refuseReader('daily-cap', chunk);
      return;
    }
    if (!res.ok) {
      Log.w('MAIL-FACE', `ERROR: ${chunk.length} sender(s) not looked up (status ${res.status})`);
      return;
    }
    const body = (await res.json()) as { senders?: Record<string, unknown>; unknown?: unknown };
    if (body.unknown === true && revalidating) {
      // "Cannot tell" about a sender already matched: what was known stays, nothing is removed.
      Log.d(
        'MAIL-FACE',
        `${chunk.length} held member(s): the server cannot tell now - kept as they were`
      );
      return;
    }
    if (body.unknown === true) {
      // The Mail switch is off on the server, or the estate cannot match anybody (no digest key):
      // "cannot tell" for every sender asked - never "no member", so no Gravatar is asked either.
      Log.d('MAIL-FACE', `${chunk.length} sender(s): the server cannot tell - initials`);
      for (const a of chunk) answers.set(a, false);
      return;
    }
    if (sentIn !== generation) {
      // The generation moved while the body was read (a block changed or the reader left): the
      // check above ran before this await, so it is repeated here, before anything is applied.
      Log.d('MAIL-FACE', `${chunk.length} answer(s) dropped - a forget came while reading them`);
      return;
    }
    const senders = body.senders ?? {};
    let matched = 0;
    const members: Record<string, string> = {};
    const removed: string[] = [];
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local bookkeeping
    const formers = new Set<string>();
    for (const a of chunk) {
      // An own property only: an address the server did not name is no member, whatever a
      // prototype would answer for it.
      const id = Object.hasOwn(senders, a) ? senders[a] : undefined;
      const member = typeof id === 'string' && id.length > 0 ? id : null;
      if (member) {
        matched++;
        members[a] = member;
      } else {
        // "No member" (not "cannot tell", which is the `unknown` branch above): a member who
        // blocked the reader elsewhere stops drawing a face in the native notice as well.
        removed.push(a);
        const former = answers.get(a);
        if (typeof former === 'string') formers.add(former);
      }
      answers.set(a, member);
    }
    // A member who WAS matched and no longer is: their face leaves the set and, on iOS, the device -
    // but only when no OTHER held address still names them (one member, two addresses).
    const stillHeld = new Set(answers.values());
    for (const former of formers) {
      if (stillHeld.has(former)) continue;
      forgetMailSenderMember(former);
      void forgetMailFaceOf(former);
    }
    // The members this lookup found are written down for the native new-mail notice (Android),
    // from this answer alone: no second lookup (`mailFacesMirror.ts`). A "no member" answer REMOVES
    // the address from it.
    noteMailSenderMembers(Object.values(members));
    void mirrorMailFaces(reader, members, removed);
    Log.d(
      'MAIL-FACE',
      `${chunk.length} sender(s) looked up, ${matched} member(s), ${chunk.length - matched} not`
    );
  } catch (err) {
    if (isTransportFailure(err)) {
      // The link dropped under the ask: the connectivity store owns that verdict, so this is no
      // failure of the lookup - the addresses stay unknown and are asked at the next draw.
      Log.d('MAIL-FACE', `${chunk.length} sender(s) not looked up - no transport, asked again`);
    } else {
      Log.w('MAIL-FACE', `ERROR: ${chunk.length} sender(s) not looked up (${String(err)})`);
    }
  } finally {
    // A forget already emptied `asking`; the faces have asked again under the new generation.
    if (sentIn === generation) for (const a of chunk) asking.delete(a);
  }
}

/** Holds the server's refusal of this reader for the page, and answers `chunk` as cannot-tell. */
function refuseReader(why: 'no-class' | 'daily-cap', chunk: string[]): void {
  if (!readerRefused) {
    Log.w(
      'MAIL-FACE',
      `sender faces refused for this reader (${why}) - no sender is asked again until the reader changes`
    );
  }
  readerRefused = why;
  // "Cannot tell", never "no member": a refused reader asks no Gravatar either.
  for (const a of chunk) answers.set(a, false);
}

/** The `code` of a refusal's JSON body, or `null` when it carries none. */
async function refusalCodeOf(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { code?: unknown };
    return typeof body.code === 'string' ? body.code : null;
  } catch (err) {
    Log.d('MAIL-FACE', `a refusal carried no JSON body (${String(err)})`);
    return null;
  }
}

/**
 * Drops the NEGATIVE answers ("no member" `null`, "cannot tell" `false`) so every face on screen
 * asks again; members already found stay. A fact, not a clock: called when a Mail screen opens and
 * when the app returns to the foreground. A refusal about the reader (`readerRefused`) is NOT lifted.
 */
export function reaskUnmatchedMailSenders(why: string): void {
  void revalidateHeldMailSenders(why);
  let dropped = 0;
  for (const [address, answer] of answers) {
    if (answer === null || answer === false) {
      answers.delete(address);
      dropped++;
    }
  }
  if (dropped > 0) Log.d('MAIL-FACE', `${dropped} unmatched sender(s) asked again (${why})`);
}

/**
 * Asks again about the senders held as MEMBERS (a fact, not a clock: a Mail screen opens or the app
 * returns to the foreground), so a block made on another device, or a member who left, reaches this
 * page's answers and, through them, the native notice's map and the iOS faces - which a page that
 * lives for days (Android) would otherwise keep until a new process. A held answer that flips to
 * "no member" is removed (see {@link askOnce}); one that is still a member refreshes the map's
 * instant. Offline, refused or with nothing held, it asks nothing. Never throws.
 */
export async function revalidateHeldMailSenders(why: string): Promise<void> {
  if (readerRefused || connectivity.isOffline) return;
  const held: string[] = [];
  for (const [address, answer] of answers) {
    if (typeof answer === 'string' && !asking.has(address)) held.push(address);
  }
  if (held.length === 0) return;
  Log.d('MAIL-FACE', `${held.length} held member sender(s) asked again (${why})`);
  const chunks: string[][] = [];
  for (let i = 0; i < held.length; i += MAX_ASKED_PER_REQUEST) {
    chunks.push(held.slice(i, i + MAX_ASKED_PER_REQUEST));
  }
  await Promise.all(chunks.map((c) => askOnce(c, true)));
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') reaskUnmatchedMailSenders('app in the foreground');
  });
}

/** Forgets every answer: a new reader, a block changed here, or a test. */
export function forgetMailSenderFaces(): void {
  generation++;
  clearMailSenderMembers();
  answers.clear();
  queued.clear();
  asking.clear();
}
