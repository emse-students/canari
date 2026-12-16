import { SvelteMap } from 'svelte/reactivity';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { apiFetch } from '$lib/utils/apiFetch';
import { deliveryUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';
import { registerPerReaderCache } from '$lib/utils/sharedCache';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { mailClassOf, normalizeMailAddress } from './eligibility';

/**
 * THE GRAVATAR OF A MAIL SENDER WHO IS NO CANARI MEMBER, ASKED OF CANARI AND NEVER OF GRAVATAR
 * (docs/wiki/mail-client.md#d14---a-non-members-gravatar-through-canaris-server-owner-2026-11-30).
 *
 * The device hashes the sender's address (SHA-256 of the trimmed, lowercased address - the key
 * Gravatar takes) and asks chat-delivery's `GET /api/mls/mail/gravatar?h=<hash>`, which asks
 * Gravatar and caches its answer. So no address leaves the device, and Gravatar never sees the
 * reader's address nor when a mail is read: it sees Canari's server and the hash.
 *
 * - ONLY A FACE ON SCREEN ASKS (`MailSenderAvatar`, near the viewport), and only once the Canari
 *   answer said "no member" - the Canari face comes first (D13).
 * - FETCHED WITH THE BEARER, NEVER AS AN `<img src>`: the route counts per account. The bytes become an
 *   object URL, revoked when forgotten.
 * - NO CLOCK. An answer - a face, or none - is held for the life of the page, keyed by the normalised
 *   address, and forgotten when the signed-in reader changes (`registerPerReaderCache`). A failure is
 *   held as "none" too, said once per status: Gravatar or the relay failing gives the initials until
 *   the next load, never a retry loop.
 * - AT MOST {@link MAX_IN_FLIGHT} REQUESTS AT ONCE: a screen of fifty rows is a queue, not a burst
 *   against the account's quota.
 * - THE SWITCH IS READ AT EVERY STEP (review of #4323): each ask carries the reader's switch, read
 *   again before the request leaves; switching OFF (`stopMailGravatarAsks`) drops the queue and
 *   aborts what is in flight, so no hash leaves the device after the gesture.
 * - NEVER A SCHOOL ADDRESS (lead, 2026-12-05, charter principle 1; D14): an `etu.emse.fr` /
 *   `emse.fr` sender's hash is never sent - `mailClassOf(address) !== null` is "no Gravatar" here,
 *   answered at once, whatever Canari said about them.
 * - A 429 (our own limiter) IS NOT AN ANSWER about the sender: nothing is held, and the face is
 *   asked again at the next EVENT that shows the quota may have room - another face asking, or
 *   another answer coming back ({@link retryEpoch}), never a timer.
 * - A 403 IS AN ANSWER ABOUT THE READER (the Mail switch is off on the server, or this account has
 *   no mail class): held for the page, nothing more is asked until the reader changes.
 */

/** Requests out at once, at most; the rest wait in order. */
export const MAX_IN_FLIGHT = 4;

/** normalised address -> an object URL of the face, or `null` when there is none. */
const faces = new SvelteMap<string, string | null>();
/** Addresses asked or waiting. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a screen
const pending = new Set<string>();
/** One ask: the address, and the reader's switch as it stands NOW (read again before sending). */
interface Ask {
  key: string;
  stillWanted: () => boolean;
}
/** Asks waiting for a free slot, in the order they were wanted. */
const queue: Ask[] = [];
let inFlight = 0;
/** Aborts the requests in flight: a forget or the switch turned off. */
let aborter = new AbortController();
/** Bumped by every forget or stop: an answer to a request sent before it is dropped. */
let generation = 0;
/** Addresses a 429 left unanswered: offered again at the next event (`retryEpoch`). */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a screen
const throttled = new Set<string>();
/**
 * Bumped when a throttled face may be asked again: a new face asked, or an answer came back. Every
 * face reads it ({@link gravatarFaceOf}), so the faces still unanswered re-run their ask.
 */
let retryEpoch = $state(0);
/** The relay refused this READER (403): nothing more is asked until the reader changes. */
let readerRefused = false;
/** The failure statuses already said in this page (a failure is a signal, said once). */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a screen
const failuresSaid = new Set<string>();

registerPerReaderCache(forgetMailGravatarFaces);
// Connectivity PROVEN again is the event that offers the faces left unasked offline.
connectivity.onReconnect(() => offerThrottled());

/**
 * The epoch an offline-deferred or throttled face waits on, read by the drawing effect ITSELF: a
 * `$derived` that stays `undefined` never wakes its effect, so the retry is an explicit dependency.
 */
export function gravatarRetryEpoch(): number {
  return retryEpoch;
}

/** Whether `address` may ever be asked about: an address outside the school domains (D14). */
function isAskable(address: string | null | undefined): address is string {
  return !!address && mailClassOf(address) === null;
}

/** Offers every face a 429 left unanswered to its next ask, if any is waiting. */
function offerThrottled(): void {
  if (throttled.size === 0) return;
  Log.d('MAIL-FACE', `${throttled.size} throttled Gravatar(s) offered again`);
  throttled.clear();
  retryEpoch++;
}

/** The lowercase hex SHA-256 of the normalised `address`: Gravatar's key, and the relay's. */
export async function gravatarHashOf(address: string): Promise<string> {
  const bytes = new TextEncoder().encode(normalizeMailAddress(address));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The Gravatar face of `address`: an object URL, `null` when it has none, `undefined` while nobody
 * has answered. Reactive.
 */
export function gravatarFaceOf(address: string | null | undefined): string | null | undefined {
  if (!isAskable(address)) return null;
  void retryEpoch;
  return faces.get(normalizeMailAddress(address));
}

/**
 * Asks for the face of `address` - a no-op when already answered, asked or waiting, or when
 * `stillWanted` (the reader's switch) says no. `stillWanted` is read again before the request leaves.
 */
export function wantGravatar(address: string | null | undefined, stillWanted: () => boolean): void {
  if (!isAskable(address) || readerRefused) return;
  const key = normalizeMailAddress(address);
  if (faces.has(key) || pending.has(key)) return;
  if (!stillWanted()) {
    Log.d('MAIL-FACE', 'a Gravatar was not asked: the switch is off');
    return;
  }
  if (connectivity.isOffline) {
    // Known offline: DEFERRED, not failed. Nothing is held; the reconnect offers it again.
    Log.d('MAIL-FACE', 'a Gravatar was not asked: offline, offered again on reconnect');
    throttled.add(key);
    return;
  }
  pending.add(key);
  throttled.delete(key);
  queue.push({ key, stillWanted });
  // A face asking is the next draw: the faces a 429 left are offered again with it.
  offerThrottled();
  Log.d('MAIL-FACE', `a Gravatar is wanted (${queue.length} waiting, ${inFlight} out)`);
  pump();
}

/** Starts queued asks while a slot is free, dropping those whose switch has turned off. */
function pump(): void {
  while (inFlight < MAX_IN_FLIGHT && queue.length > 0) {
    const ask = queue.shift()!;
    if (!ask.stillWanted()) {
      Log.d('MAIL-FACE', 'a queued Gravatar was dropped: the switch is off');
      pending.delete(ask.key);
      continue;
    }
    inFlight++;
    void askOnce(ask).finally(() => {
      inFlight--;
      pump();
    });
  }
}

async function askOnce({ key, stillWanted }: Ask): Promise<void> {
  const sentIn = generation;
  const signal = aborter.signal;
  let face: string | null = null;
  try {
    const hash = await gravatarHashOf(key);
    // The switch, read again: the hash is computed, but nothing has left the device yet.
    if (sentIn !== generation || !stillWanted()) {
      Log.d('MAIL-FACE', 'a Gravatar was not sent: switched off or forgotten meanwhile');
      if (sentIn === generation) pending.delete(key);
      return;
    }
    const res = await apiFetch(`${deliveryUrl()}/api/mls/mail/gravatar?h=${hash}`, { signal });
    if (res.status === 429) {
      // Our own limiter, not an answer about this sender: nothing held, offered again at the next
      // event (another face asking, another answer).
      sayFailure('status 429');
      if (sentIn === generation) {
        pending.delete(key);
        throttled.add(key);
      }
      return;
    }
    if (res.status === 403) {
      // An answer about the READER: the Mail switch is off on the server, or no mail class.
      if (sentIn === generation) refuseReader(key);
      return;
    }
    if (res.ok) {
      // JSON (`{ found: false }`) is the ANSWER "no Gravatar"; an image is the face. The type, not
      // the status, tells them apart: a 404 is "no such route", a failure like any other.
      if (!/json/i.test(res.headers.get('content-type') ?? '')) {
        face = URL.createObjectURL(await res.blob());
      } else {
        Log.d('MAIL-FACE', 'a sender has no Gravatar');
      }
    } else {
      // The relay or Gravatar failing, or no such route: the initials, said once per status.
      sayFailure(`status ${res.status}`);
    }
  } catch (err) {
    if (sentIn !== generation) {
      Log.d('MAIL-FACE', 'a Gravatar request was aborted: switched off or forgotten');
      return;
    }
    if (isTransportFailure(err)) {
      // No transport: no answer about this sender, and no failure of the relay. Nothing is held;
      // the face is offered again when connectivity is proven.
      Log.d('MAIL-FACE', 'a Gravatar was not answered: no transport, offered again on reconnect');
      pending.delete(key);
      throttled.add(key);
      return;
    }
    sayFailure(err instanceof Error ? err.name : 'error');
  }
  if (sentIn !== generation) {
    if (face) URL.revokeObjectURL(face);
    return;
  }
  pending.delete(key);
  faces.set(key, face);
  // An answer came back: the quota had room, so a face a 429 left may ask again.
  offerThrottled();
}

/** Holds the relay's refusal of this reader for the page: the waiting asks are dropped. */
function refuseReader(key: string): void {
  if (!readerRefused) {
    Log.w(
      'MAIL-FACE',
      'sender Gravatars refused for this reader (403) - nothing is asked again until the reader changes'
    );
  }
  readerRefused = true;
  faces.set(key, null);
  abandonAsks();
}

function sayFailure(what: string): void {
  if (failuresSaid.has(what)) return;
  failuresSaid.add(what);
  Log.w(
    'MAIL-FACE',
    `ERROR: FALLBACK to initials - a sender's Gravatar was not answered (${what}); said once`
  );
}

/** Drops every waiting ask and aborts those in flight; answers already held stay. */
function abandonAsks(): void {
  generation++;
  aborter.abort();
  aborter = new AbortController();
  pending.clear();
  queue.length = 0;
}

/**
 * The switch turned OFF: nothing waiting is sent and nothing in flight is kept
 * (`mailGravatarSwitch.svelte.ts`). The faces already held stay, unshown while the switch is off.
 */
export function stopMailGravatarAsks(): void {
  Log.i('MAIL-FACE', `Gravatar asks stopped: ${queue.length} waiting dropped, ${inFlight} aborted`);
  abandonAsks();
}

/** Forgets every face and revokes its object URL: a new reader, or a test. */
export function forgetMailGravatarFaces(): void {
  abandonAsks();
  readerRefused = false;
  throttled.clear();
  for (const url of faces.values()) if (url) URL.revokeObjectURL(url);
  faces.clear();
  failuresSaid.clear();
}
