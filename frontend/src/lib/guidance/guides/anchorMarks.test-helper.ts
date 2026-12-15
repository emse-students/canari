/**
 * Shared by the hint tests: does a source mark a guide anchor? A control is marked either by the
 * action (`use:guideAnchor={'x'}`) or, on a component such as `ui/Button` where actions are not
 * allowed, by the attachment (`{@attach fromAction(guideAnchor, () => 'x')}`). Spacing and the quote
 * style are not part of the contract, so neither spelling is matched character for character.
 */
const QUOTE = '[\'"`]';

/** Escape a literal for use inside a RegExp. */
function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whether `source` marks a control with the literal anchor `anchor`, in either spelling. */
export function marksAnchor(source: string, anchor: string): boolean {
  const a = `${QUOTE}${escapeRe(anchor)}${QUOTE}`;
  return new RegExp(
    `fromAction\\(\\s*guideAnchor\\s*,\\s*\\(\\)\\s*=>\\s*${a}\\s*,?\\s*\\)|use:guideAnchor=\\{\\s*${a}\\s*\\}`
  ).test(source);
}

/** Whether `source` marks the feed tabs from the one template `posts.tab.${tab.feed}`. */
export function marksPerTabAnchor(source: string): boolean {
  return /fromAction\(\s*guideAnchor\s*,\s*\(\)\s*=>\s*`posts\.tab\.\$\{\s*tab\.feed\s*\}`\s*,?\s*\)|use:guideAnchor=\{\s*`posts\.tab\.\$\{\s*tab\.feed\s*\}`\s*\}/.test(
    source
  );
}

/** Whether `source` names `anchor` as a quoted literal, whichever quote and whichever marker form. */
export function namesAnchor(source: string, anchor: string): boolean {
  return new RegExp(`${QUOTE}${escapeRe(anchor)}${QUOTE}`).test(source);
}
