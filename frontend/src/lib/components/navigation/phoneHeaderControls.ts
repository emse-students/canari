/** One control of the phone header's right-hand group. */
export type PhoneHeaderControl = 'compose' | 'bell' | 'search' | 'launcher' | 'avatar';

/**
 * THE ONE RULE FOR THE PHONE HEADER'S ICONS (owner, 2026-12-09): the same GLOBAL set on every tab -
 * the notifications bell, the launcher grid, the avatar - plus the EXTRAS of the place. The home
 * feed has no row of its own, so it adds "+" (publish) and the magnifier to the header; every other
 * tab keeps its own actions in its own row. The order is the draw order, left to right.
 *
 * @param pathname the current route path
 */
export function phoneHeaderControls(pathname: string): PhoneHeaderControl[] {
  const onPosts = pathname.startsWith('/posts');
  return [
    ...(onPosts ? (['compose'] as const) : []),
    'bell',
    ...(onPosts ? (['search'] as const) : []),
    'launcher',
    'avatar',
  ];
}
