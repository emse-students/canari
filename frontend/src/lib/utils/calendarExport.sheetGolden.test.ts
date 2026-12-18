// @vitest-environment happy-dom
/**
 * THE PDF SHEET DID NOT MOVE WHEN THE AGENDA SCREEN WAS REDESIGNED (owner, 2026-12-18: "the PDF is
 * the reference, do not change its output").
 *
 * The screen grid and the sheet share their LAYOUT LOGIC (`daySlotLayout`, `fitEventText`,
 * `dayOccupancy`) and keep two markups. Redesigning the screen must not reach the sheet, so the
 * sheet's HTML for a fixed month, built with every shared helper, is pinned by its SHA-256. The
 * digest was taken from the sheet of `origin/main` BEFORE the redesign; if a change to a shared
 * helper moves the sheet on purpose, this digest is replaced in the same pull request, deliberately.
 */
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssociationCalendarFeedEvent } from '$lib/associations/api';

vi.mock('$lib/associations/api', () => ({
  associationLogoSrc: (url: string | null | undefined) => (url ? `https://media.test${url}` : null),
}));

import { setLocale } from '$lib/paraglide/runtime';
import { buildPreviewInnerHtml } from './calendarExport';

/** A feed row with the fields the sheet reads; the rest is irrelevant to the markup. */
function event(
  id: string,
  title: string,
  startsAt: string,
  endsAt: string | null,
  extra: Partial<AssociationCalendarFeedEvent> = {}
): AssociationCalendarFeedEvent {
  return {
    id,
    title,
    description: null,
    startsAt,
    endsAt,
    kind: 'event',
    presentation: 'association',
    status: 'validated',
    coOwners: [],
    associationId: 'assoc-a',
    associationName: 'Club A',
    associationSlug: 'club-a',
    associationColor: '#3b82f6',
    associationLogoUrl: '/api/media/public/logo-a',
    ...extra,
  } as unknown as AssociationCalendarFeedEvent;
}

const EVENTS = [
  event('e1', 'Soiree jeux', '2026-12-03T18:00:00', '2026-12-03T22:00:00'),
  event('e2', 'Atelier matin', '2026-12-08T09:00:00', '2026-12-08T11:00:00', {
    associationId: 'assoc-b',
    associationName: 'Club B',
    associationColor: '#ef4444',
    associationLogoUrl: null,
  }),
  event('e3', 'Tournoi', '2026-12-12T08:00:00', '2026-12-13T20:00:00', {
    coOwners: [
      { associationId: 'assoc-c', name: 'Club C', slug: 'club-c', color: '#16a34a', logoUrl: null },
    ] as never,
  }),
  event('e4', 'Un', '2026-12-15T10:00:00', null),
  event('e5', 'Deux', '2026-12-15T14:00:00', null),
  event('e6', 'Trois', '2026-12-15T16:00:00', null),
  event('e7', 'Quatre', '2026-12-15T18:00:00', null),
  event('e8', 'Vacances', '2026-12-21T00:00:00', '2026-12-25T23:00:00', { kind: 'break' }),
];

/** The sheet's digest, taken on origin/main before the agenda redesign. */
const SHEET_SHA256 = '1e94a130df3b7b3a4f067b83fe03043b2154f526c4e21c399488f2d8114d3cb2';

describe('the PDF sheet', () => {
  beforeEach(() => setLocale('fr', { reload: false }));

  it('is byte-identical to the one built before the agenda redesign', () => {
    const html = buildPreviewInnerHtml(EVENTS, 2026, 11);
    const digest = createHash('sha256').update(html).digest('hex');
    expect(html.length).toBeGreaterThan(5000);
    expect(digest).toBe(SHEET_SHA256);
  });
});
