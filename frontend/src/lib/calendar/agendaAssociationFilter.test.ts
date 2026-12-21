// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
import {
  applyAssociationFilter,
  associationsWithEvents,
  coerceHiddenAssociations,
  eventIsShown,
  readRememberedHiddenAssociations,
  rememberHiddenAssociations,
  toggleHiddenAssociation,
} from './agendaAssociationFilter';

function ev(over: Record<string, unknown> = {}): AssociationCalendarFeedEvent {
  return {
    id: 'e',
    title: 'T',
    kind: 'event',
    presentation: 'association',
    associationId: 'a',
    associationName: 'A',
    associationSlug: 'a',
    associationColor: null,
    associationLogoUrl: null,
    coOwners: [],
    startsAt: '2026-12-01T10:00:00',
    endsAt: null,
    ...over,
  } as unknown as AssociationCalendarFeedEvent;
}

describe('which events stay under a hidden set', () => {
  it('keeps everything when nothing is hidden, and hides the owner it is told to', () => {
    const events = [ev({ id: '1' }), ev({ id: '2', associationId: 'b' })];
    expect(applyAssociationFilter(events, new Set())).toBe(events);
    expect(applyAssociationFilter(events, new Set(['a'])).map((e) => e.id)).toEqual(['2']);
  });

  it('keeps a co-owned event while ANY of its owners is shown', () => {
    const co = ev({
      coOwners: [{ associationId: 'b', name: 'B', slug: 'b', color: null, logoUrl: null }],
    });
    expect(eventIsShown(co, new Set(['a']))).toBe(true);
    expect(eventIsShown(co, new Set(['a', 'b']))).toBe(false);
  });

  it('never hides a break or a neutral Campus event', () => {
    const hidden = new Set(['a', '']);
    expect(eventIsShown(ev({ kind: 'break' }), hidden)).toBe(true);
    expect(eventIsShown(ev({ presentation: 'neutral', associationId: 'a' }), hidden)).toBe(true);
  });
});

describe('the remembered choice', () => {
  beforeEach(() => localStorage.clear());

  it('round-trips per reader and forgets when nothing is hidden', () => {
    rememberHiddenAssociations('u1', new Set(['b', 'a']));
    expect([...readRememberedHiddenAssociations('u1')].sort()).toEqual(['a', 'b']);
    expect(readRememberedHiddenAssociations('u2').size).toBe(0);
    rememberHiddenAssociations('u1', new Set());
    expect(readRememberedHiddenAssociations('u1').size).toBe(0);
    expect(localStorage.length).toBe(0);
  });

  it('treats a corrupt value as no choice', () => {
    localStorage.setItem('canari_agenda_assoc_filter:v1:u1', '{not json');
    expect(readRememberedHiddenAssociations('u1').size).toBe(0);
    localStorage.setItem('canari_agenda_assoc_filter:v1:u1', '"a"');
    expect(readRememberedHiddenAssociations('u1').size).toBe(0);
  });

  it('writes nothing without a signed-in reader', () => {
    rememberHiddenAssociations(null, new Set(['a']));
    expect(localStorage.length).toBe(0);
  });
});

describe('toggling and coercing', () => {
  it('flips one id without touching the input', () => {
    const base = new Set(['a']);
    expect([...toggleHiddenAssociation(base, 'b')].sort()).toEqual(['a', 'b']);
    expect(toggleHiddenAssociation(base, 'a').size).toBe(0);
    expect(base.size).toBe(1);
  });

  it('drops an association that is no longer offered, but keeps the choice when the list failed', () => {
    expect([...coerceHiddenAssociations(new Set(['a', 'gone']), ['a', 'b'])]).toEqual(['a']);
    expect([...coerceHiddenAssociations(new Set(['a', 'gone']), [])].sort()).toEqual(['a', 'gone']);
  });
});

describe('associationsWithEvents', () => {
  const orgs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  it('lists only associations that own or co-own an event, in order', () => {
    const events = [
      ev({ associationId: 'c' }),
      ev({ associationId: 'a', coOwners: [{ associationId: 'b', name: 'B' }] }),
    ];
    expect(associationsWithEvents(orgs, events).map((o) => o.id)).toEqual(['a', 'b', 'c']);
    expect(associationsWithEvents(orgs, [ev({ associationId: 'c' })]).map((o) => o.id)).toEqual([
      'c',
    ]);
  });

  it('is empty when nothing has events (breaks own no association)', () => {
    expect(associationsWithEvents(orgs, [])).toEqual([]);
    expect(associationsWithEvents(orgs, [ev({ kind: 'break' })])).toEqual([]);
  });
});
