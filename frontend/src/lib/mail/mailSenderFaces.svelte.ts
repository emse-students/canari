import { SvelteMap } from 'svelte/reactivity';
import { onBlocksChanged } from '$lib/users/blocks';
import { apiFetch } from '$lib/utils/apiFetch';
import { coreUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';
import { registerPerReaderCache } from '$lib/utils/sharedCache';
import { mailClassOf, normalizeMailAddress } from './eligibility';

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
 * - NO CLOCK. An answer - a member, or none - is held for the life of the page, keyed by the
 *   normalised address, and forgotten at the two events that can change it here: the signed-in
 *   reader changes (`registerPerReaderCache`), or the reader blocks or unblocks someone on this
 *   device (`onBlocksChanged`), after which every face on screen asks again. What it gives up: a
 *   sender who joins Canari, or a block made on another device, shows at the next load of the app.
 * - A FAILED ASK IS NOT AN ANSWER: the addresses stay unknown (initials drawn) and are asked again
 *   the next time a row needing them is drawn - never by a timer.
 * - A REFUSAL ABOUT THE READER IS HELD FOR THE PAGE (review of #4289): a 403 (this account has no
 *   mail class) or a 429 coded `MAIL_SENDERS_DAILY_CAP` says no sender of this reader gets a face
 *   from here on, so nothing more is asked until the reader changes - a block changed here does not
 *   lift it. A 429 with no code is the per-minute throttle: no answer, asked again at the next draw.
 * - `unknown: true` (the Mail switch is off on the server, or the estate has no digest key) is
 *   "cannot tell": those senders keep the initials, held like "no member".
 */

/** The code of core-service's refusal past the daily cap of distinct senders (`refusal-codes.ts`). */
export const MAIL_SENDERS_DAILY_CAP = 'MAIL_SENDERS_DAILY_CAP';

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

/** normalised address -> the member's id, or `null` when the server said "no member". */
const answers = new SvelteMap<string, string | null>();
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

registerPerReaderCache(() => {
  readerRefused = null;
  forgetMailSenderFaces();
});
onBlocksChanged(() => {
  Log.d('MAIL-FACE', 'blocks changed here - every sender is asked again');
  forgetMailSenderFaces();
});

/**
 * The Canari member `address` belongs to: their id, `null` when it is none (or not a school
 * address), `undefined` while nobody has answered yet. Reactive: a `$derived` reading it follows the
 * answer.
 */
export function canariSenderOf(address: string | null | undefined): string | null | undefined {
  if (!isAskable(address)) return null;
  void generation;
  return answers.get(normalizeMailAddress(address));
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
  const chunks: string[][] = [];
  for (let i = 0; i < fresh.length; i += MAX_ASKED_PER_REQUEST) {
    chunks.push(fresh.slice(i, i + MAX_ASKED_PER_REQUEST));
  }
  await Promise.all(chunks.map(askOnce));
}

async function askOnce(chunk: string[]): Promise<void> {
  const sentIn = generation;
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
      // An ANSWER about the reader: this account has no mail class, so no sender has a face for it.
      // Held for the page; a new reader forgets it.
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
    if (body.unknown === true) {
      Log.d('MAIL-FACE', `${chunk.length} sender(s): the server cannot tell - initials`);
      for (const a of chunk) answers.set(a, null);
      return;
    }
    const senders = body.senders ?? {};
    let matched = 0;
    for (const a of chunk) {
      // An own property only: an address the server did not name is no member, whatever a
      // prototype would answer for it.
      const id = Object.hasOwn(senders, a) ? senders[a] : undefined;
      const member = typeof id === 'string' && id.length > 0 ? id : null;
      if (member) matched++;
      answers.set(a, member);
    }
    Log.d('MAIL-FACE', `${chunk.length} sender(s) looked up, ${matched} member(s)`);
  } catch (err) {
    Log.w('MAIL-FACE', `ERROR: ${chunk.length} sender(s) not looked up (${String(err)})`);
  } finally {
    // A forget already emptied `asking`; the faces have asked again under the new generation.
    if (sentIn === generation) for (const a of chunk) asking.delete(a);
  }
}

/** Holds the server's refusal of this reader for the page, and answers `chunk` as no member. */
function refuseReader(why: 'no-class' | 'daily-cap', chunk: string[]): void {
  if (!readerRefused) {
    Log.w(
      'MAIL-FACE',
      `sender faces refused for this reader (${why}) - no sender is asked again until the reader changes`
    );
  }
  readerRefused = why;
  for (const a of chunk) answers.set(a, null);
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

/** Forgets every answer: a new reader, a block changed here, or a test. */
export function forgetMailSenderFaces(): void {
  generation++;
  answers.clear();
  queued.clear();
  asking.clear();
}
