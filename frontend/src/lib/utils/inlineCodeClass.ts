/**
 * THE LOOK OF INLINE CODE, shared by the posts' markdown (`PostCodespan`) and the chat bubble's
 * `code` run (`InlineFormatSpan`) so the two never drift: monospace face, a soft neutral tint,
 * the small radius and padding. The tint is a black/white alpha (never `bg-current/..`, which
 * falls back to the full text colour where `color-mix` is missing and hides the word), so it stays
 * readable on a received bubble, an own (accent) bubble and in both themes. No text colour is set:
 * the code inherits its container's ink.
 */
export const INLINE_CODE_CLASS =
  'rounded-md bg-black/[0.06] px-1.5 py-0.5 font-mono text-[0.88em] dark:bg-white/10';
