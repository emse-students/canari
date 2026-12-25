// @vitest-environment happy-dom
/**
 * ONE SESSION OF A SERIES (owner, 2026-12-24): the detail says what happened to it (changed, a move
 * waiting for the BDE, a move refused) and offers the session editor only to who may rewrite the
 * event, on a host that can reload; the editor sends the difference from the series and closes.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
import { setLocale } from '$lib/paraglide/runtime';

const api = vi.hoisted(() => ({
  setCalendarOccurrence: vi.fn(),
  clearCalendarOccurrence: vi.fn(),
}));

vi.mock('$lib/associations/api', async (orig) => {
  const actual = await orig<typeof import('$lib/associations/api')>();
  return {
    ...actual,
    listEventCoOrganisers: vi.fn().mockResolvedValue([]),
    getPostLinkedToCalendarEvent: vi.fn().mockResolvedValue(null),
    setCalendarOccurrence: api.setCalendarOccurrence,
    clearCalendarOccurrence: api.clearCalendarOccurrence,
  };
});

// The modal reads the participation state and the reminder default (#5334): mocked, as the
// neighbouring modal tests do, so no test dials the network (the no-real-network guard).
vi.mock('$lib/calendar/eventParticipation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/calendar/eventParticipation')>()),
  getReminderDefault: vi.fn(async () => ({ reminderMinutes: null })),
  getParticipationState: vi.fn(async () => ({
    mode: 'none',
    limit: null,
    count: 0,
    full: false,
    joined: false,
    reminderMinutes: null,
    defaultReminderMinutes: null,
    canSeeList: false,
    over: false,
    linkedFormId: null,
  })),
}));

import CalendarEventDetailModal from './CalendarEventDetailModal.svelte';

// happy-dom's Web Animations reject when cancelled (the modal's leave transition): a stand-in whose
// animation never finishes keeps the leaving modal in the DOM, as a real browser does for its fade.
Element.prototype.animate = (() => ({
  cancel() {},
  finished: new Promise(() => {}),
  onfinish: null,
})) as unknown as typeof Element.prototype.animate;

const mounted: ReturnType<typeof mount>[] = [];

beforeEach(() => {
  setLocale('en', { reload: false });
  api.setCalendarOccurrence.mockReset().mockResolvedValue({});
  api.clearCalendarOccurrence.mockReset().mockResolvedValue({ restored: true });
});

afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
});

const session = (over: Record<string, unknown> = {}) =>
  ({
    id: 'ev-1',
    associationId: 'assoc-1',
    title: 'Theatre',
    description: null,
    startsAt: '2026-10-26T17:00:00.000Z',
    endsAt: '2026-10-26T19:00:00.000Z',
    kind: 'event',
    presentation: 'association',
    status: 'validated',
    coOwners: [],
    associationName: 'BDA',
    associationSlug: 'bda',
    associationColor: null,
    associationLogoUrl: null,
    recurrence: { weekdays: [1], intervalWeeks: 1, until: '2026-12-14' },
    occurrenceKey: 't1793030400000',
    originalStartsAt: '2026-10-26T17:00:00.000Z',
    series: {
      startsAt: '2026-10-19T16:00:00.000Z',
      endsAt: '2026-10-19T18:00:00.000Z',
      title: 'Theatre',
      description: null,
    },
    ...over,
  }) as unknown as AssociationCalendarFeedEvent;

function open(event: AssociationCalendarFeedEvent, props: Record<string, unknown> = {}) {
  mounted.push(
    mount(CalendarEventDetailModal, {
      target: document.body,
      props: { open: true, event, onClose: () => {}, ...props },
    })
  );
  flushSync();
}

describe('the session detail', () => {
  it('offers the session editor to a writer on a host that reloads', () => {
    open(session(), { canEdit: true, onOccurrenceChanged: () => {} });
    expect(document.querySelector('[data-occurrence-edit]')).not.toBeNull();
  });

  it('never offers it to a reader, or to a host that cannot reload', () => {
    open(session(), { canEdit: false, onOccurrenceChanged: () => {} });
    expect(document.querySelector('[data-occurrence-edit]')).toBeNull();
    document.body.innerHTML = '';
    open(session(), { canEdit: true });
    expect(document.querySelector('[data-occurrence-edit]')).toBeNull();
  });

  it('says a move waits for the BDE, or was refused with its reason, or that the session changed', () => {
    open(session({ movePending: true }));
    expect(document.querySelector('[data-occurrence-move-pending]')?.textContent).toContain(
      "BDE's approval"
    );
    document.body.innerHTML = '';
    open(session({ moveRejected: true, moveRejectionReason: 'room taken' }));
    expect(document.querySelector('[data-occurrence-move-rejected]')?.textContent).toContain(
      'room taken'
    );
    document.body.innerHTML = '';
    open(session({ occurrenceChanged: true }));
    expect(document.querySelector('[data-occurrence-changed]')).not.toBeNull();
  });
});

describe('the session editor', () => {
  async function openEditor(onChanged: () => void) {
    open(session({ occurrenceChanged: true }), { canEdit: true, onOccurrenceChanged: onChanged });
    (document.querySelector('[data-occurrence-edit]') as HTMLElement).click();
    flushSync();
  }

  it('cancelling a session sends the scope and the cancel, then reloads the host', async () => {
    const changed = vi.fn();
    await openEditor(changed);
    expect(document.querySelector('[data-occurrence-form]')).not.toBeNull();
    const cancel = [...document.querySelectorAll('[data-occurrence-form] button')].find((b) =>
      b.textContent?.includes('Cancel this session')
    ) as HTMLElement;
    cancel.click();
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    expect(api.setCalendarOccurrence).toHaveBeenCalledWith('assoc-1', 'ev-1', 't1793030400000', {
      scope: 'one',
      cancelled: true,
    });
  });

  it('a changed session can be restored as the series says', async () => {
    const changed = vi.fn();
    await openEditor(changed);
    const restore = [...document.querySelectorAll('[data-occurrence-form] button')].find((b) =>
      b.textContent?.includes('Restore as planned')
    ) as HTMLElement;
    restore.click();
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    expect(api.clearCalendarOccurrence).toHaveBeenCalledWith(
      'assoc-1',
      'ev-1',
      't1793030400000',
      'one'
    );
  });

  it('says a move of a validated series needs the BDE, before it is sent', async () => {
    await openEditor(() => {});
    expect(document.querySelector('[data-occurrence-move-note]')).not.toBeNull();
  });
});
