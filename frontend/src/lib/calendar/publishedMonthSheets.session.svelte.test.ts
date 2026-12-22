// @vitest-environment happy-dom
/**
 * THE PUBLISHED SHEETS ARE ASKED ONLY WITH A SESSION (review of #4342): the route has no anonymous
 * answer, so an anonymous `/calendar` must not fire it - and a signed-in reader still gets the
 * sheets once published. The menu sections then NAME every space and offer a PDF and a PNG.
 */
import { monthSpacesLabel } from '$lib/calendar/monthProject';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, tick } from 'svelte';

const mocks = vi.hoisted(() => ({
  listPublishedMonthSheets: vi.fn(),
  downloadPublishedMonthSheet: vi.fn(),
  savedUserId: { value: null as string | null },
}));

vi.mock('$lib/stores/user', () => ({ getSavedUserId: () => mocks.savedUserId.value }));
vi.mock('$lib/associations/api', () => ({
  listPublishedMonthSheets: mocks.listPublishedMonthSheets,
  downloadPublishedMonthSheet: mocks.downloadPublishedMonthSheet,
}));

import { PublishedMonthSheets } from './publishedMonthSheets.svelte';
import { downloadSections, EXPORT_KEY, sheetKey } from './calendarMenuSections';

const ref = { mediaId: 'a', key: 'k', iv: 'i', mimeType: 'application/pdf', size: 1 };
const sheet = (id: string, spaces: { formation: string; campus: string }[]) => ({
  id,
  month: '2026-11',
  spaces,
  formation: spaces[0].formation,
  campus: spaces[0].campus,
  publishedAt: '2026-11-01T00:00:00.000Z',
  pdf: ref,
  png: { ...ref, mediaId: 'b' },
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((f) => f());
  mocks.listPublishedMonthSheets.mockReset();
  mocks.downloadPublishedMonthSheet.mockReset();
});

async function load(): Promise<PublishedMonthSheets> {
  let controller!: PublishedMonthSheets;
  cleanups.push(
    $effect.root(() => {
      controller = new PublishedMonthSheets(() => new Date(2026, 10, 5));
    })
  );
  for (let i = 0; i < 6; i++) await tick();
  flushSync();
  return controller;
}

describe('the published month sheets', () => {
  it('are not asked without a session', async () => {
    mocks.savedUserId.value = null;
    const c = await load();
    expect(mocks.listPublishedMonthSheets).not.toHaveBeenCalled();
    expect(c.sheets).toEqual([]);
  });

  it('are asked for a signed-in reader, and every space is named even alone', async () => {
    mocks.savedUserId.value = 'user-1';
    mocks.listPublishedMonthSheets.mockResolvedValue([
      sheet('pub-1', [{ formation: 'ICM', campus: 'saint-etienne' }]),
    ]);
    const c = await load();
    expect(mocks.listPublishedMonthSheets).toHaveBeenCalledWith('2026-11');
    const sections = downloadSections(c.sheets, 'novembre 2026', false);
    expect(sections).toHaveLength(1);
    expect(sections[0].title).toContain(
      monthSpacesLabel([{ formation: 'ICM', campus: 'saint-etienne' }])
    );
    expect(sections[0].items.map((i) => i.key)).toEqual([
      sheetKey('pdf', c.sheets[0]),
      sheetKey('png', c.sheets[0]),
    ]);
  });

  it('name every space of ONE sheet when several are listed', async () => {
    mocks.savedUserId.value = 'user-1';
    const spaces = [
      { formation: 'ICM', campus: 'saint-etienne' },
      { formation: 'FISE', campus: 'gardanne' },
    ];
    mocks.listPublishedMonthSheets.mockResolvedValue([
      sheet('pub-1', spaces),
      sheet('pub-2', [{ formation: 'FISC', campus: 'saint-etienne' }]),
    ]);
    const c = await load();
    const sections = downloadSections(c.sheets, 'novembre 2026', false);
    expect(sections[0].title).toContain(monthSpacesLabel(spaces));
    expect(sections[0].title).toContain(', ');
    expect(sections).toHaveLength(2);
  });

  it('offer nothing before publication, and the generator only to an officer', () => {
    expect(downloadSections([], 'novembre 2026', false)).toEqual([]);
    const officer = downloadSections([], 'novembre 2026', true);
    expect(officer).toHaveLength(1);
    expect(officer[0].items[0].key).toBe(EXPORT_KEY);
    expect(officer[0].title).toBeUndefined();
  });

  it('download one file at a time', async () => {
    mocks.savedUserId.value = 'user-1';
    mocks.listPublishedMonthSheets.mockResolvedValue([
      sheet('pub-1', [{ formation: 'ICM', campus: 'saint-etienne' }]),
    ]);
    let release!: () => void;
    mocks.downloadPublishedMonthSheet.mockReturnValue(new Promise<void>((r) => (release = r)));
    const c = await load();
    const first = c.download(c.sheets[0], 'pdf');
    await c.download(c.sheets[0], 'png');
    expect(mocks.downloadPublishedMonthSheet).toHaveBeenCalledTimes(1);
    release();
    await first;
    expect(c.downloading).toBeNull();
  });
});
