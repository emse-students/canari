// @vitest-environment happy-dom
/**
 * THE PUBLISHED SHEETS ARE ASKED ONLY WITH A SESSION (review of #4342): the route has no anonymous
 * answer, so an anonymous `/calendar` must not fire it - and a signed-in reader still gets a button
 * once a sheet is published.
 */
import { monthSpacesLabel } from '$lib/calendar/monthProject';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const mocks = vi.hoisted(() => ({
  listPublishedMonthSheets: vi.fn(),
  savedUserId: { value: null as string | null },
}));

vi.mock('$lib/stores/user', () => ({ getSavedUserId: () => mocks.savedUserId.value }));
vi.mock('$lib/associations/api', () => ({
  listPublishedMonthSheets: mocks.listPublishedMonthSheets,
  downloadPublishedMonthSheet: vi.fn(),
}));

import PublishedMonthDownloads from './PublishedMonthDownloads.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
  mocks.listPublishedMonthSheets.mockReset();
});

async function render() {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(PublishedMonthDownloads, {
    target,
    props: { focusDate: new Date(2026, 10, 5) },
  });
  mounted.push(() => void unmount(app));
  for (let i = 0; i < 6; i++) await tick();
  flushSync();
}

describe('the published month sheets', () => {
  it('are not asked without a session', async () => {
    mocks.savedUserId.value = null;
    await render();
    expect(mocks.listPublishedMonthSheets).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="published-month-sheet"]')).toBeNull();
  });

  it('are asked, and drawn, for a signed-in reader', async () => {
    mocks.savedUserId.value = 'user-1';
    mocks.listPublishedMonthSheets.mockResolvedValue([
      {
        id: 'pub-1',
        month: '2026-11',
        spaces: [{ formation: 'ICM', campus: 'saint-etienne' }],
        formation: 'ICM',
        campus: 'saint-etienne',
        publishedAt: '2026-11-01T00:00:00.000Z',
        pdf: { mediaId: 'a', key: 'k', iv: 'i', mimeType: 'application/pdf', size: 1 },
        png: { mediaId: 'b', key: 'k', iv: 'i', mimeType: 'image/png', size: 1 },
      },
    ]);
    await render();
    expect(mocks.listPublishedMonthSheets).toHaveBeenCalledWith('2026-11');
    expect(document.querySelectorAll('[data-testid="published-month-sheet"]')).toHaveLength(1);
    // Named even alone: an admin sees every space's sheet, and must know whose this one is.
    expect(
      document.querySelector('[data-testid="published-month-sheet"] p')?.textContent
    ).toContain(monthSpacesLabel([{ formation: 'ICM', campus: 'saint-etienne' }]));
  });

  it('name every space of ONE sheet when several are listed', async () => {
    mocks.savedUserId.value = 'user-1';
    const ref = { mediaId: 'a', key: 'k', iv: 'i', mimeType: 'application/pdf', size: 1 };
    mocks.listPublishedMonthSheets.mockResolvedValue([
      {
        id: 'pub-1',
        month: '2026-11',
        spaces: [
          { formation: 'ICM', campus: 'saint-etienne' },
          { formation: 'FISE', campus: 'gardanne' },
        ],
        formation: 'ICM',
        campus: 'saint-etienne',
        publishedAt: '2026-11-01T00:00:00.000Z',
        pdf: ref,
        png: { ...ref, mediaId: 'b' },
      },
      {
        id: 'pub-2',
        month: '2026-11',
        spaces: [{ formation: 'FISC', campus: 'saint-etienne' }],
        formation: 'FISC',
        campus: 'saint-etienne',
        publishedAt: '2026-11-01T00:00:00.000Z',
        pdf: { ...ref, mediaId: 'c' },
        png: { ...ref, mediaId: 'd' },
      },
    ]);
    await render();
    const labels = [...document.querySelectorAll('[data-testid="published-month-sheet"] p')].map(
      (p) => p.textContent ?? ''
    );
    expect(labels[0]).toContain(
      monthSpacesLabel([
        { formation: 'ICM', campus: 'saint-etienne' },
        { formation: 'FISE', campus: 'gardanne' },
      ])
    );
    expect(labels[0]).toContain(', ');
  });
});
