// @vitest-environment happy-dom
/**
 * THE PENCIL AND THE BIN ARE TWO RIGHTS (owner, 2026-11-15, decision 8 of `moderation-authority.md`):
 * a validator or the platform admin regulates (delete) and never rewrites (edit), so the modal draws
 * each from its own served flag.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
import { setLocale } from '$lib/paraglide/runtime';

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
vi.mock('$lib/associations/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/associations/api')>()),
  listEventCoOrganisers: vi.fn(async () => []),
  getPostLinkedToCalendarEvent: vi.fn(async () => null),
}));

import CalendarEventDetailModal from './CalendarEventDetailModal.svelte';

const mounted: ReturnType<typeof mount>[] = [];

beforeEach(() => {
  setLocale('en', { reload: false });
});

afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
});

const event = {
  id: 'ev-2',
  associationId: 'assoc-1',
  title: 'Gala',
  description: null,
  startsAt: '2026-05-13T12:00:00.000Z',
  endsAt: null,
  kind: 'event',
  presentation: 'own',
  status: 'validated',
  coOwners: [],
  associationName: 'Club',
  associationSlug: 'club',
  associationColor: null,
  associationLogoUrl: null,
} as unknown as AssociationCalendarFeedEvent;

function draw(canEdit: boolean, canDelete: boolean) {
  mounted.push(
    mount(CalendarEventDetailModal, {
      target: document.body,
      props: {
        open: true,
        event,
        canEdit,
        canDelete,
        onClose: () => {},
        onEdit: () => {},
        onDelete: () => {},
      },
    })
  );
  flushSync();
  const labels = Array.from(document.querySelectorAll('button')).map((b) => b.textContent?.trim());
  return { edit: labels.includes('Edit'), del: labels.includes('Delete') };
}

describe('CalendarEventDetailModal - the pencil apart from the bin', () => {
  it('draws only the bin for a regulator', () => {
    expect(draw(false, true)).toEqual({ edit: false, del: true });
  });

  it('draws both for the organiser own member', () => {
    expect(draw(true, true)).toEqual({ edit: true, del: true });
  });

  it('draws neither for a reader', () => {
    expect(draw(false, false)).toEqual({ edit: false, del: false });
  });
});
