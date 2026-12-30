import { apiFetch } from '$lib/utils/apiFetch';
import { deliveryUrl } from '$lib/utils/apiUrl';
import { extractFirstUrl, isGifUrl } from '$lib/utils/chat/messageDisplay';
import { isInAppHref } from '$lib/utils/publicAppUrl';
import { proxiedPreviewImageUrl } from '$lib/utils/previewImageProxy';
import { ensurePreviewTicket } from '$lib/utils/previewTicket.svelte';
import type { LinkPreviewRef } from './linkPreviewRef';

/**
 * THE SENDER'S HALF OF A LINK PREVIEW (owner, 2026-12-30: "the server sees less"; the Signal model).
 *
 * Until now every reader of a message asked `mls/link-preview` for the card of its first link, so
 * the service learned, per reader and per read, which link each person looked at. Now the SENDER's
 * device asks once, through the same relay (which a link must reach somehow: a phone cannot read
 * a page's markup across origins), and seals the answer into the message: title, description and
 * the cover picture as an ordinary encrypted attachment whose key rides inside the message. A reader
 * fetches nothing and draws the card offline.
 *
 * A preview the sender could not make is `{ url }` alone - "none made" - and never absent: absent
 * means an old message, whose reader still fetches.
 *
 * THE SEND NEVER WAITS FOR THE NETWORK (the Signal way). The fetch starts at COMPOSE time, debounced
 * on the first external link of the draft (`notifyComposeText`); the latest link wins and a superseded
 * fetch is aborted. At send, `sealedPreviewForSend` takes whatever is ready, synchronously: a finished
 * preview is sealed, anything else - still pending, failed, never started (a forward, a notification
 * quick reply) - is the bare `{ url }` marker.
 */

/** The whole resolution (page, then cover) may take this long before the message goes without one. */
export const PREVIEW_BUDGET_MS = 6000;

/** The cover is re-encoded to fit a card, never sent at the page's size. */
const COVER_MAX_PX = 640;
const COVER_QUALITY = 0.8;

/** The page's preview as the relay answers it. */
interface RelayedPreview {
  title?: string;
  description?: string;
  image?: string;
  siteName?: string;
}

/**
 * Whether a link is previewed by the sender at all: an external page link. A GIF has its own embed,
 * and a link into Canari draws its card from Canari's own API (a post, an association), not from a
 * foreign page - neither goes to the page relay.
 */
export function isPreviewable(url: string): boolean {
  return !isGifUrl(url) && !isInAppHref(url);
}

/**
 * Fetches the cover through the image relay and seals it as an encrypted attachment. Returns
 * nothing when the page has no picture or any step fails (each failure is logged): the card then
 * draws its globe, which is a card, not an error.
 */
async function sealedCover(
  imageUrl: string,
  signal: AbortSignal,
  log: (line: string) => void
): Promise<LinkPreviewRef['image']> {
  try {
    // Loaded here, not at the top: the composer imports this module for every keystroke, and the media
    // and session stacks are paid only by a draft that actually carries a link with a cover.
    const [{ compressImage, MediaService }, { getToken }] = await Promise.all([
      import('$lib/media'),
      import('$lib/stores/auth'),
    ]);
    await ensurePreviewTicket();
    const relayed = proxiedPreviewImageUrl(imageUrl);
    if (!relayed) {
      log('[LINK_PREVIEW_SEND] no image ticket - the preview goes without its cover');
      return undefined;
    }
    const res = await fetch(relayed, { signal });
    if (!res.ok) {
      log(`[LINK_PREVIEW_SEND] cover refused by the relay: status ${res.status}`);
      return undefined;
    }
    const blob = await res.blob();
    if (!blob.type.startsWith('image/')) {
      log(`[LINK_PREVIEW_SEND] cover is not an image (${blob.type || 'no type'}) - dropped`);
      return undefined;
    }
    const cleaned = await compressImage(
      new File([blob], 'preview', { type: blob.type }),
      COVER_MAX_PX,
      COVER_MAX_PX,
      COVER_QUALITY
    );
    const ref = await new MediaService().encryptAndUpload(
      cleaned.file,
      await getToken(),
      { width: cleaned.width, height: cleaned.height },
      'ephemeral'
    );
    return ref;
  } catch (error) {
    log(`[LINK_PREVIEW_SEND] cover not sealed: ${String(error).slice(0, 120)}`);
    return undefined;
  }
}

/** The host of a link for a log line, never its path or query. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return 'unparseable';
  }
}

/**
 * How long a typed link rests before its preview is fetched. It only spares the relay a request per
 * keystroke: a link pasted then deleted, or half-typed and left for a moment, IS sent to the relay,
 * which is why the privacy policy says the address leaves "while you type a link, even if you do not
 * send it".
 */
export const COMPOSE_DEBOUNCE_MS = 600;

/**
 * Finished previews kept for a send that follows the clearing of the composer. The map is keyed by
 * LINK, not by conversation: a ready preview is reused by any send of that link within the last few,
 * in whatever conversation - so two conversations can carry the same sealed cover (same blob, same
 * key), each inside its own encrypted message. Only the sender's own messages ever hold it.
 */
const READY_KEPT = 5;

interface ComposeEntry {
  state: 'pending' | 'ready';
  ref?: LinkPreviewRef;
  abort: AbortController;
}

const entries = new Map<string, ComposeEntry>();
let wantedUrl: string | null = null;
let debounce: ReturnType<typeof setTimeout> | null = null;

/** The first link of `text` a preview is made of, or null. */
function previewableLink(text: string): string | null {
  const url = extractFirstUrl(text);
  return url && isPreviewable(url) ? url : null;
}

/** Makes the preview of one link: the relay for the page, then the sealed cover. Never throws. */
async function makePreview(
  url: string,
  signal: AbortSignal,
  log: (line: string) => void
): Promise<LinkPreviewRef> {
  log(`[LINK_PREVIEW_SEND] resolving the preview of ${hostOf(url)}`);
  const budget = setTimeout(() => entryAbort(url), PREVIEW_BUDGET_MS);
  try {
    const res = await apiFetch(
      `${deliveryUrl()}/api/mls/link-preview?url=${encodeURIComponent(url)}`,
      { signal }
    );
    if (!res.ok) {
      log(
        `[LINK_PREVIEW_SEND] the relay could not read the page: status ${res.status} - none made`
      );
      return { url };
    }
    const page = (await res.json()) as RelayedPreview;
    const image = page.image ? await sealedCover(page.image, signal, log) : undefined;
    return {
      url,
      ...(page.title ? { title: page.title } : {}),
      ...(page.description ? { description: page.description } : {}),
      ...(page.siteName ? { siteName: page.siteName } : {}),
      ...(image ? { image } : {}),
    };
  } catch (error) {
    log(`[LINK_PREVIEW_SEND] preview not made (${String(error).slice(0, 120)}) - none made`);
    return { url };
  } finally {
    clearTimeout(budget);
  }
}

function entryAbort(url: string): void {
  entries.get(url)?.abort.abort();
}

/** Keeps the newest finished previews only; a pending one is never evicted here. */
function trimReady(): void {
  const ready = [...entries].filter(([, e]) => e.state === 'ready');
  for (const [url] of ready.slice(0, Math.max(0, ready.length - READY_KEPT))) entries.delete(url);
}

function startFetch(url: string, log: (line: string) => void): void {
  const entry: ComposeEntry = { state: 'pending', abort: new AbortController() };
  entries.set(url, entry);
  void makePreview(url, entry.abort.signal, log).then((ref) => {
    if (entry.abort.signal.aborted || entries.get(url) !== entry) {
      // Superseded or timed out: nothing is kept, the send will use the bare marker.
      if (entries.get(url) === entry) entries.delete(url);
      return;
    }
    entry.state = 'ready';
    entry.ref = ref;
    trimReady();
  });
}

/**
 * Told by the composer on every change of the draft. Starts the preview of the draft's first external
 * link after a rest of `COMPOSE_DEBOUNCE_MS`; the latest link wins, so a pending fetch for another
 * link is aborted at once. A draft with no link (or an emptied composer) just cancels what is pending.
 */
export function notifyComposeText(text: string, log: (line: string) => void): void {
  const url = previewableLink(text);
  if (url === wantedUrl) return;
  wantedUrl = url;
  if (debounce) clearTimeout(debounce);
  debounce = null;
  for (const [other, entry] of entries) {
    if (other !== url && entry.state === 'pending') {
      log(`[LINK_PREVIEW_SEND] superseded, fetch of ${hostOf(other)} cancelled`);
      entry.abort.abort();
      entries.delete(other);
    }
  }
  if (!url || entries.has(url)) return;
  debounce = setTimeout(() => {
    debounce = null;
    if (wantedUrl === url && !entries.has(url)) startFetch(url, log);
  }, COMPOSE_DEBOUNCE_MS);
}

/**
 * The preview to seal into `text`, read SYNCHRONOUSLY - the send never awaits the network for it.
 * No external link: `undefined` (the message carries no field at all). A finished preview of that
 * link: it. Anything else - pending, failed, never started: the bare `{ url }` marker, "none made".
 */
export function sealedPreviewForSend(
  text: string,
  log: (line: string) => void
): LinkPreviewRef | undefined {
  const url = previewableLink(text);
  if (!url) return undefined;
  const entry = entries.get(url);
  if (entry?.state === 'ready' && entry.ref) {
    log(`[LINK_PREVIEW_SEND] sealing the ready preview of ${hostOf(url)}`);
    return entry.ref;
  }
  log(`[LINK_PREVIEW_SEND] preview of ${hostOf(url)} not ready at send - bare marker`);
  return { url };
}

/** Forgets everything (sign-out, tests). */
export function resetComposePreviews(): void {
  if (debounce) clearTimeout(debounce);
  debounce = null;
  for (const entry of entries.values()) entry.abort.abort();
  entries.clear();
  wantedUrl = null;
}
