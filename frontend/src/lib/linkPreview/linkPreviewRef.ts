import type { MediaRef } from '$lib/media';

/**
 * The preview of a link as the SENDER's device made it and sealed into the message
 * (`TextMsg.link_preview`, owner, 2026-12-30: readers fetch nothing, so no server learns who read
 * which link). Kept in the envelope, the outbox payload and the salon ledger as plain JSON.
 *
 * `url` alone, with no title, description or image, is the sender saying "I could not fetch one":
 * the card then draws the bare address and nobody fetches. A message with NO preview field is an old
 * one (or a build that does not write it), and its reader still asks for the preview itself.
 */
export interface LinkPreviewRef {
  /** The link this preview is OF. A card ignores it when the message's first link differs. */
  url: string;
  title?: string;
  description?: string;
  siteName?: string;
  /** The cover picture, an encrypted attachment like any other; its key is the one in this ref. */
  image?: MediaRef;
}

/** Whether the sender made a preview at all (`false`: a bare "could not fetch" marker). */
export function hasPreviewContent(preview: LinkPreviewRef): boolean {
  return Boolean(preview.title || preview.description || preview.siteName || preview.image);
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/**
 * A stored or received value read back as a {@link LinkPreviewRef}, or `undefined` when it is not
 * one. Every field is checked: the value comes from JSON on disk or from a peer's message, and a
 * malformed one must degrade to "no preview field" rather than throw inside a render.
 */
export function parseLinkPreviewRef(raw: unknown): LinkPreviewRef | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (!isText(r.url)) return undefined;
  const image = r.image as Record<string, unknown> | undefined;
  const validImage =
    image &&
    typeof image === 'object' &&
    isText(image.mediaId) &&
    isText(image.key) &&
    isText(image.iv) &&
    typeof image.mimeType === 'string' &&
    typeof image.size === 'number';
  return {
    url: r.url,
    ...(isText(r.title) ? { title: r.title } : {}),
    ...(isText(r.description) ? { description: r.description } : {}),
    ...(isText(r.siteName) ? { siteName: r.siteName } : {}),
    ...(validImage ? { image: image as unknown as MediaRef } : {}),
  };
}
