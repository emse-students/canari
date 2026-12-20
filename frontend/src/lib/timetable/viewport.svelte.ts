/**
 * Whether the window is wide enough for the desktop shape of the timetable (week grid, month grid,
 * pinned lesson card). Held as STATE and followed by its `change` event, since a bare `matchMedia` read
 * answers once and never updates.
 */
const DESKTOP_QUERY = '(min-width: 48rem)';

/** A reactive desktop flag; create it inside a component so the listener is removed with it. */
export function createDesktopFlag(): { readonly desktop: boolean } {
  let desktop = $state(
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(DESKTOP_QUERY).matches
      : true
  );
  $effect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(DESKTOP_QUERY);
    const onChange = (): void => {
      desktop = query.matches;
    };
    onChange();
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  });
  return {
    get desktop() {
      return desktop;
    },
  };
}
