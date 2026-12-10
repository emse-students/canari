/**
 * Whether a keydown is the search shortcut: Ctrl/Cmd+K anywhere, or "/" while the reader is not typing
 * in a field. ONE predicate, read by the feed (which then opens the search page) and by the search
 * page (which then focuses its field), so the two can never disagree about what the shortcut is.
 */
export function isSearchShortcut(e: KeyboardEvent): boolean {
  const target = e.target as HTMLElement | null;
  const typing =
    !!target &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
  return (e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing);
}
