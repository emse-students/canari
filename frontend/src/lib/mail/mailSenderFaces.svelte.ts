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
 * - ONLY SCHOOL ADDRESSES LEAVE THE DEVICE (`mailClassOf`): an outside sender cannot be a verified
 *   member, so asking about one would only tell the server who writes to the reader.
 * - ONE REQUEST PER BURST: every row of a list asks in the same task, and the asks are gathered and
 *   sent once, in chunks of {@link MAX_ASKED_PER_REQUEST} (the server's bound).
 * - NO CLOCK. An answer - a member, or none - is held for the life of the page, keyed by the
 *   normalised address, and forgotten at the two events that can change it here: the signed-in
 *   reader changes (`registerPerReaderCache`), or the reader blocks or unblocks someone on this
 *   device (`onBlocksChanged`), after which every face on screen asks again. What it gives up: a
 *   sender who joins Canari, or a block made on another device, shows at the next load of the app.
 * - A FAILED ASK IS NOT AN ANSWER: the addresses stay unknown (initials drawn) and are asked again
 *   the next time a row needing them is drawn - never by a timer.
 */

/** The most addresses one request names (`MAX_MAIL_SENDERS` in core-service's users controller). */
export const MAX_ASKED_PER_REQUEST = 50;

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
 * Bumped by every forget. An answer to a request sent before it is about a reader or a set of blocks
 * that no longer holds, so it is dropped; and every face reads it ({@link canariSenderOf}), so each
 * one on screen asks again at once, for the reader and the blocks that hold now.
 */
let generation = $state(0);

registerPerReaderCache(forgetMailSenderFaces);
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
  if (!address || mailClassOf(address) === null) return null;
  void generation;
  return answers.get(normalizeMailAddress(address));
}

/**
 * Asks, with the rest of this burst, which member `address` belongs to - a no-op for an address
 * already answered, already asked, or not a school address.
 */
export function wantCanariSender(address: string | null | undefined): void {
  if (!address || mailClassOf(address) === null) return;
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
 * asked, and resolves once those answers are in (or the ask failed, logged). Never throws. The
 * notifications await it so a new mail's banner can carry the sender's face.
 */
export async function askCanariSenders(addresses: readonly string[]): Promise<void> {
  const fresh = addresses
    .filter((a) => mailClassOf(a) !== null)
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
      // An ANSWER: this account has no mail class, so no sender has a face for it. Held like any
      // other answer; a new reader forgets it.
      Log.w('MAIL-FACE', `${chunk.length} sender(s) refused: this account has no mail class`);
      for (const a of chunk) answers.set(a, null);
      return;
    }
    if (!res.ok) {
      Log.w('MAIL-FACE', `ERROR: ${chunk.length} sender(s) not looked up (status ${res.status})`);
      return;
    }
    const body = (await res.json()) as { senders?: Record<string, unknown> };
    const senders = body.senders ?? {};
    let matched = 0;
    for (const a of chunk) {
      const id = senders[a];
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

/** Forgets every answer: a new reader, a block changed here, or a test. */
export function forgetMailSenderFaces(): void {
  generation++;
  answers.clear();
  queued.clear();
  asking.clear();
}
