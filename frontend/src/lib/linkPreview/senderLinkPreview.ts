import { apiFetch } from '$lib/utils/apiFetch';
import { deliveryUrl } from '$lib/utils/apiUrl';
import { extractFirstUrl, isGifUrl } from '$lib/utils/chat/messageDisplay';
import { isInAppHref } from '$lib/utils/publicAppUrl';
import { compressImage, MediaService } from '$lib/media';
import { getToken } from '$lib/stores/auth';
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
 * means an old message, whose reader still fetches. The wait is BOUNDED: a slow site must not hold
 * a message back, and a message with a card that never came is still a message.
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
 * The preview of `text`'s first link, to seal into the message, or `undefined` when there is nothing
 * to preview (no link, a GIF, an in-app link) - in which case the message carries no field at all.
 * For a link whose page the relay could not read, `{ url }` alone: "none made".
 */
export async function resolveSenderLinkPreview(
  text: string,
  log: (line: string) => void
): Promise<LinkPreviewRef | undefined> {
  const url = extractFirstUrl(text);
  if (!url || !isPreviewable(url)) return undefined;
  log(`[LINK_PREVIEW_SEND] resolving the preview of ${hostOf(url)}`);

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), PREVIEW_BUDGET_MS);
  try {
    const res = await apiFetch(
      `${deliveryUrl()}/api/mls/link-preview?url=${encodeURIComponent(url)}`,
      {
        signal: abort.signal,
      }
    );
    if (!res.ok) {
      log(
        `[LINK_PREVIEW_SEND] the relay could not read the page: status ${res.status} - none made`
      );
      return { url };
    }
    const page = (await res.json()) as RelayedPreview;
    const image = page.image ? await sealedCover(page.image, abort.signal, log) : undefined;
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
    clearTimeout(timer);
  }
}
