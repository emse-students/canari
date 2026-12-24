// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { goto } = vi.hoisted(() => ({ goto: vi.fn(() => Promise.resolve()) }));
vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));

import { MENU_SECTIONS } from './dashboardSections';
import { backAtRootFromNative, initMenuBack, menuBackTarget, MENU_PATH } from './menuBack';

beforeEach(() => {
  goto.mockClear();
});

/** Every static destination the Menu's table links to (the owner's list: Agenda, Associations...). */
const MENU_ENTRY_PATHS = [
  '/profile',
  '/calendar',
  '/timetable',
  '/associations',
  '/lists',
  '/institutions',
  '/directory',
  '/shop',
  '/forms',
  '/bookings',
  '/games',
  '/canaquiz',
  '/vss/referents',
  '/admin',
  '/live-reports',
  '/settings',
  '/documents',
];

describe('the Back of a screen reached from the Menu', () => {
  it.each(MENU_ENTRY_PATHS)('%s returns to the Menu', (path) => {
    expect(menuBackTarget(path)).toBe(MENU_PATH);
  });

  it('holds for the pages below an entry, and a managed organisation under its edit route', () => {
    expect(menuBackTarget('/calendar/')).toBe(MENU_PATH);
    expect(menuBackTarget('/associations/demo/edit/danger')).toBe(MENU_PATH);
    expect(menuBackTarget('/lists/demo/edit')).toBe(MENU_PATH);
    expect(menuBackTarget('/shop/checkout')).toBe(MENU_PATH);
  });

  it('is derived from the Menu table, so no row can be left out of the rule', () => {
    for (const path of MENU_ENTRY_PATHS) {
      expect(MENU_SECTIONS.has(path.split('/')[1])).toBe(true);
    }
  });

  it('leaves the tab roots and the Menu itself to the ordinary root behaviour', () => {
    for (const path of ['/posts', '/communities', '/chat', '/mail', '/dashboard', '/', '/login']) {
      expect(menuBackTarget(path)).toBeNull();
    }
  });

  it('replaces the screen with the Menu and tells the native layer it took the Back', () => {
    expect(backAtRootFromNative('/calendar')).toBe(true);
    expect(goto).toHaveBeenCalledWith(MENU_PATH, { replaceState: true });
  });

  it('lets the app leave from a tab root, navigating nowhere', () => {
    expect(backAtRootFromNative('/chat')).toBe(false);
    expect(goto).not.toHaveBeenCalled();
  });

  it('registers the native hook and removes it again', () => {
    const host = window as unknown as Record<string, unknown>;
    const teardown = initMenuBack();
    expect(typeof host.__canariBackAtRoot).toBe('function');
    teardown();
    expect(host.__canariBackAtRoot).toBeUndefined();
  });
});
