import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BACKDROP_SECTIONS,
  PLAIN_PREFIXES,
  backdropOf,
  hasReadingSurfaces,
  type BackdropSection,
} from './backdropSection';

/** [path, tint, reading]: every route family of the app, the tint it wears and whether its cards are translucent. */
const WEARS: readonly (readonly [string, BackdropSection, boolean])[] = [
  ['/posts', 'feed', true],
  ['/posts/123', 'feed', true],
  ['/post/123', 'feed', true],
  ['/lives/abc', 'feed', true],
  ['/live-reports', 'feed', false],
  ['/calendar', 'agenda', true],
  ['/calendar/export', 'agenda', false],
  ['/events', 'agenda', true],
  ['/timetable', 'agenda', true],
  ['/chat', 'chat', false],
  ['/g/join/tok', 'chat', false],
  ['/communities', 'communities', false],
  ['/c/join/tok', 'communities', false],
  ['/associations', 'communities', true],
  ['/associations/bde', 'communities', true],
  ['/associations/bde/posts', 'communities', true],
  ['/associations/bde/calendar', 'communities', true],
  ['/associations/bde/members', 'communities', false],
  ['/lists/slug/members', 'neutral', false],
  ['/lists/slug', 'neutral', true],
  ['/associations/new', 'communities', false],
  ['/associations/bde/edit/general', 'communities', false],
  ['/institutions', 'communities', true],
  ['/institutions/new', 'communities', false],
  ['/mail', 'mail', false],
  ['/mail/abc', 'mail', false],
  ['/games', 'games', true],
  ['/games/play/minesweeper', 'games', true],
  ['/canaquiz', 'quiz', true],
  ['/canaquiz/game/7', 'quiz', true],
  ['/canaquiz/game/7/results', 'quiz', true],
  ['/canaquiz/new', 'quiz', false],
  ['/canaquiz/9/edit', 'quiz', false],
  ['/canaquiz/9/launch', 'quiz', false],
  ['/settings', 'settings', true],
  ['/settings/security', 'settings', true],
  ['/shop', 'shop', true],
  ['/account/purchases', 'shop', true],
  ['/notifications', 'neutral', true],
  ['/notifications/requests', 'neutral', true],
  ['/dashboard', 'neutral', true],
  ['/profile', 'neutral', true],
  ['/profile/me/bio', 'neutral', false],
  ['/profile/me/birthday', 'neutral', false],
  ['/profile/u1/posts', 'neutral', true],
  ['/search', 'neutral', true],
  ['/help/lydia-pro', 'neutral', true],
  ['/directory', 'neutral', true],
  ['/documents', 'neutral', true],
  ['/lists', 'neutral', true],
  ['/lists/new', 'neutral', false],
  ['/lists/slug/edit', 'neutral', false],
  ['/forms', 'neutral', false],
  ['/forms/create', 'neutral', false],
  ['/forms/12', 'neutral', false],
  ['/bookings', 'neutral', false],
  ['/bookings/spaces/3/manage', 'neutral', false],
  ['/admin', 'neutral', false],
  ['/admin/users', 'neutral', false],
];

describe('the backdrop a page wears', () => {
  it.each(WEARS)('%s wears %s (reading: %s)', (path, section, reading) => {
    expect(backdropOf(path)).toEqual({ section, reading });
  });

  it.each([
    '/',
    '/login',
    '/auth/callback',
    '/legal/privacy',
    '/camera',
    '/f/abc',
    '/f/abc/receipt',
    '/q',
    '/vss',
    '/vss/referents/3/team',
    '/dev/canaquiz',
    '/app-shell',
    '/robots.txt',
    '/sitemap.xml',
    '/.well-known/assetlinks.json',
  ])('%s stays plain', (path) => {
    expect(backdropOf(path)).toBeNull();
  });

  it('does not match a path that merely starts with a prefix', () => {
    for (const path of ['/shopping', '/chatter', '/postscript', '/cart', '/games2', '/formsx']) {
      expect(backdropOf(path)).toBeNull();
    }
  });

  it('treats a dynamic id as a read page, and a bare work word as opaque (fails safe)', () => {
    // Ids are UUIDs, numbers or slugs: never one of the work words, so a real page is never opaque by accident.
    expect(backdropOf('/associations/3f2a9c1e-7b64-4d0a-9f1c-2a5e8d7b6c40')?.reading).toBe(true);
    expect(backdropOf('/posts/42')?.reading).toBe(true);
    // A slug that WAS a work word would only make its page opaque, never unreadable.
    expect(backdropOf('/associations/edit')).toEqual({ section: 'communities', reading: false });
  });

  it('reaches every tint from some route', () => {
    const reached = new Set(WEARS.map(([path]) => backdropOf(path)?.section));
    expect([...reached].sort()).toEqual([...BACKDROP_SECTIONS].sort());
  });

  it('decides every route directory of the app: a tint or plain, never forgotten', () => {
    const routes = join(__dirname, '../../routes');
    const dirs = readdirSync(routes, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => `/${e.name}`);
    expect(dirs.length).toBeGreaterThan(20);
    for (const dir of dirs) {
      const decided = backdropOf(dir) !== null || PLAIN_PREFIXES.includes(dir);
      expect(decided, `${dir} is in neither the backdrop table nor PLAIN_PREFIXES`).toBe(true);
    }
  });
});

describe('which pages have translucent surfaces', () => {
  it('keeps Discussions, Communities and Mail opaque, and the pages one reads translucent', () => {
    for (const path of ['/chat', '/communities', '/mail']) {
      expect(hasReadingSurfaces(backdropOf(path))).toBe(false);
    }
    for (const path of ['/posts', '/calendar', '/notifications', '/profile', '/lives/1']) {
      expect(hasReadingSurfaces(backdropOf(path))).toBe(true);
    }
    expect(hasReadingSurfaces(null)).toBe(false);
  });

  it('keeps forms, bookings, admin and every create/edit page opaque', () => {
    for (const path of ['/forms/3', '/bookings', '/admin/users', '/lists/new', '/canaquiz/new']) {
      expect(hasReadingSurfaces(backdropOf(path))).toBe(false);
    }
  });
});
