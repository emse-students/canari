import { describe, expect, it } from 'vitest';
import { setLocale } from '$lib/paraglide/runtime';
import { SETTINGS_SECTIONS } from '$lib/settings/settingsSections';
import { PROFILE_SECTIONS } from '$lib/profile/profileSections';
import { m } from '$lib/paraglide/messages';
import { parseCanariLinkTarget } from './canariLinkPreviewFormat';
import { SITE } from '$lib/seo/site';
import { isNeutralRoute, routeIconFor, routeNameFor } from './canariLinkRoutes';

/**
 * EVERY PAGE OF THE APP HAS A CARD (owner, 2026-12-17: a link to a minesweeper player drew
 * "Canari / Lien"): this walks the ROUTE TREE, so a page added tomorrow fails here until it is
 * either an entity with a card, or named (a title in `resolveSeoForPath` and a section icon in
 * `canariLinkRoutes.ts`), or listed below with the reason it deserves neither.
 */
const ROUTE_FILES = Object.keys(import.meta.glob('/src/routes/**/+page.svelte'));
const ID = '00000000-0000-4000-8000-000000000001';

/** The route as the address bar writes it: groups gone, parameters filled, optional ones dropped. */
function sampleAddress(file: string): string {
  const route = file
    .slice('/src/routes'.length, -'/+page.svelte'.length)
    .replace(/\/\([^/]+\)/g, '')
    .replace(/\/\[\[[^/]+\]\]/g, '');
  const filled = route
    .replace('/settings/[section]', `/settings/${SETTINGS_SECTIONS[0]}`)
    .replace('/profile/me/[section]', `/profile/me/${PROFILE_SECTIONS[0]}`)
    .replace(/\[[^/]+\]/g, ID);
  return filled || '/';
}

/**
 * The pages that may keep the generic card, each with the reason. A route listed here that gets a
 * name is a stale entry and fails too, so the list can only shrink.
 */
const GENERIC_ON_PURPOSE: Record<string, string> = {};

describe('every page of the route tree has a card', () => {
  setLocale('fr', { reload: false });

  it('walks a route tree that is not empty', () => {
    expect(ROUTE_FILES.length).toBeGreaterThan(60);
  });

  it.each(ROUTE_FILES.map((file) => [sampleAddress(file)] as const))(
    '%s is an entity card or a named page with its section icon',
    (path) => {
      const target = parseCanariLinkTarget(`https://canari.emse.fr${path}`);
      expect(target, path).not.toBeNull();
      if (target?.kind !== 'route') return;
      const named = target.label !== m.link_label_generic();
      if (GENERIC_ON_PURPOSE[path]) {
        expect(named, `${path} is listed as generic but is named: delete the entry`).toBe(false);
        return;
      }
      expect(named, `${path} falls to "Lien": name it in resolveSeoForPath`).toBe(true);
      // A page that must look like nothing is the brand with no glyph, never a section card.
      if (isNeutralRoute(path)) {
        expect(target.label, path).toBe(SITE.name);
        expect(target.icon, path).toBeNull();
        return;
      }
      expect(
        target.icon,
        `${path} has no section icon: add its prefix to SECTION_ICONS`
      ).not.toBeNull();
    }
  );

  it('every reason for staying generic is written', () => {
    for (const [path, reason] of Object.entries(GENERIC_ON_PURPOSE)) {
      expect(reason.length, path).toBeGreaterThan(10);
    }
  });

  it('names a page in both languages, never empty', () => {
    for (const locale of ['fr', 'en'] as const) {
      setLocale(locale, { reload: false });
      for (const file of ROUTE_FILES) {
        const path = sampleAddress(file);
        const target = parseCanariLinkTarget(`https://canari.emse.fr${path}`);
        if (target?.kind === 'route') {
          expect(target.label.trim().length, `${locale} ${path}`).toBeGreaterThan(0);
        }
      }
    }
    setLocale('fr', { reload: false });
  });
});

describe('what each entity address reads as', () => {
  const at = (path: string) => parseCanariLinkTarget(`https://canari.emse.fr${path}`);

  it('names the minesweeper pages, the agenda event, a live and a booking space', () => {
    expect(at(`/games/player/${ID}`)).toEqual({ kind: 'game-player', userId: ID });
    expect(at(`/games/replay/${ID}`)).toEqual({ kind: 'game-score', scoreId: ID, view: 'replay' });
    expect(at(`/games/profile/${ID}`)).toEqual({
      kind: 'game-score',
      scoreId: ID,
      view: 'profile',
    });
    expect(at(`/calendar?event=${ID}`)).toEqual({ kind: 'calendar-event', eventId: ID });
    expect(at(`/lives/${ID}`)).toEqual({ kind: 'live', liveId: ID });
    expect(at(`/bookings/spaces/${ID}`)).toEqual({ kind: 'booking-space', spaceId: ID });
  });

  it('draws the plain agenda for a calendar link naming no readable event', () => {
    for (const path of ['/calendar', '/calendar?event=', '/calendar?event=not-an-id']) {
      const target = at(path);
      expect(target?.kind, path).toBe('route');
    }
  });

  it('keeps the manager screens of a space and an association out of the entity cards', () => {
    expect(at(`/bookings/spaces/${ID}/manage`)?.kind).toBe('route');
    expect(at(`/bookings/spaces/${ID}/edit`)?.kind).toBe('route');
    expect(at('/associations/bde/edit')?.kind).toBe('route');
    expect(at('/associations/bde/calendar')).toEqual({ kind: 'association', slug: 'bde' });
  });

  it('gives the reporting scheme and the bureau live lines no icon and the brand name', () => {
    for (const path of ['/vss', `/vss/${ID}`, '/vss/follow-up', '/live-reports']) {
      expect(routeIconFor(path), path).toBeNull();
      expect(routeNameFor(path), path).toBe(SITE.name);
      const target = at(path);
      expect(target, path).toMatchObject({ kind: 'route', label: SITE.name, icon: null });
    }
  });

  it('keeps a space or a score with a malformed id out of the entity cards', () => {
    expect(at('/bookings/spaces/not-an-id')?.kind).toBe('route');
    expect(at('/games/replay/not-an-id')?.kind).toBe('route');
    expect(at('/games/profile/not-an-id')?.kind).toBe('route');
  });

  it('gives a page its section icon and its name', () => {
    expect(routeIconFor('/games')).toBe('gamepad');
    expect(routeNameFor('/games')).toBe('Jeux');
    expect(routeIconFor('/nothing-here')).toBeNull();
    expect(routeNameFor('/nothing-here')).toBeNull();
  });
});
