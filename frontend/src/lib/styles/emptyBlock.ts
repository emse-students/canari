/**
 * THE SCANNER BEHIND THE EMPTY-STATE GUARD (`emptyStateGuard.test.ts`): which hand-drawn "nothing
 * here" blocks does a Svelte file contain.
 *
 * An empty state is ONE component, `shared/EmptyState.svelte` (an icon, a title, one line, an optional
 * `ui/Button`; tones for success, cancelled and error). A block counts as hand-drawn when it is a
 * centred tag, padded, that renders a message whose key says "empty" (`_empty`, `_none`, `no_...`,
 * `nothing`), or a centred dashed-border block (the old card form of the same thing).
 *
 * Test-only: no runtime code reads its own source.
 */
import { withoutAnyComments } from './markupSources';

/** A message key that says there is nothing to show. */
const EMPTY_KEY = /^(?:[a-z0-9_]*_)?(?:empty|none|nothing)(?:_[a-z0-9_]*)?$|(?:^|_)no_[a-z0-9_]+$/;

/** An opening tag whose class list is centred text with padding, followed by an empty message. */
const CENTRED_MESSAGE =
  /<(?:p|div|span)\b[^>]*\bclass="[^"]*\btext-center\b[^"]*"[^>]*>\s*\{m\.([a-z0-9_]+)\(\)\}/g;

/**
 * A centred block drawn with a dashed border: the card form of an empty list. A block that is an
 * `alert` is a FAILURE placeholder (a media that did not load, drawn inside its fixed bubble), not
 * an empty list, and is not counted.
 */
const DASHED_BLOCK =
  /<div\b(?![^>]*\brole="alert")[^>]*\bclass="[^"]*\bborder-dashed\b[^"]*\btext-center\b[^"]*"/g;

/** The count of hand-drawn empty blocks in one file's text. */
export function emptyBlocksIn(text: string): number {
  const source = withoutAnyComments(text);
  let count = 0;
  for (const match of source.matchAll(CENTRED_MESSAGE)) {
    if (EMPTY_KEY.test(match[1])) count += 1;
  }
  count += (source.match(DASHED_BLOCK) ?? []).length;
  return count;
}
