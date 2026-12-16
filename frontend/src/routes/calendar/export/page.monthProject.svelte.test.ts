// @vitest-environment happy-dom
/**
 * A PUBLISH FREEZES THE MONTH IT WAS ASKED FOR (review of #4342, M1 and M2). Pinned:
 * - while a publish renders, the month and space controls are disabled, and a navigation attempted
 *   anyway changes nothing - the files are published for the month and spaces of the click;
 * - every space is ticked by default, unticking one reloads the month for the rest and makes the
 *   draft unsaved, and a save that would merge other projects says so (owner, 2026-12-16);
 * - a saved photo that could not be decrypted is SHOWN as a failure and refuses the publish, never
 *   a sheet frozen without it.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { DEFAULT_EXPORT_OPTIONS } from '$lib/utils/calendarExport';

const SPACE = { id: 'space-1', formation: 'ICM', campus: 'saint-etienne' };
const SPACE_B = { id: 'space-2', formation: 'FISE', campus: 'gardanne' };
const PHOTO = {
  mediaId: 'p'.repeat(32),
  key: 'a'.repeat(64),
  iv: 'b'.repeat(24),
  mimeType: 'image/jpeg',
  size: 10,
};

const mocks = vi.hoisted(() => ({
  render: vi.fn(),
  publishMonth: vi.fn(),
  getMonthEditorState: vi.fn(),
  sheetPhotoDataUrl: vi.fn(),
  uploadSheetMedia: vi.fn(),
}));

vi.mock('$app/state', () => ({
  page: { url: new URL('https://canari.test/calendar/export?month=2026-11'), state: {} },
}));
vi.mock('$lib/stores/user', () => ({
  isGlobalAdmin: () => true,
  isAssociationSuperAdmin: () => false,
  fetchMyProfile: () => Promise.resolve(null),
}));
vi.mock('$lib/associations/api', async (orig) => ({
  ...(await orig<typeof import('$lib/associations/api')>()),
  listAggregatedCalendarFeed: () => Promise.resolve([]),
  ensureAssociationSuperAdmin: () => Promise.resolve(true),
  listMonthSpaces: () => Promise.resolve([SPACE, SPACE_B]),
  listSavedMonths: () => Promise.resolve([]),
  listMonthSheetEvents: () => Promise.resolve([]),
  getMonthEditorState: mocks.getMonthEditorState,
  publishMonth: mocks.publishMonth,
}));
vi.mock('$lib/utils/calendarExport', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/calendarExport')>()),
  renderCalendarMonthFiles: mocks.render,
}));
vi.mock('$lib/calendar/monthMedia', () => ({
  sheetPhotoDataUrl: mocks.sheetPhotoDataUrl,
  uploadSheetMedia: mocks.uploadSheetMedia,
}));

import Page from './+page.svelte';

/** A saved month covering `spaces`, its photo `photo`. */
function savedState(
  month: string,
  photo: typeof PHOTO | null = null,
  spaces: (typeof SPACE)[] = [SPACE, SPACE_B],
  absorbs = 0
) {
  return {
    spaces,
    absorbs,
    month,
    project: {
      id: `project-${month}`,
      month,
      settings: { ...DEFAULT_EXPORT_OPTIONS },
      photo,
      updatedAt: '2026-11-01T00:00:00.000Z',
      spaceIds: spaces.map((s) => s.id),
    },
    prefill: null,
    publication: null,
  };
}

const mounted: (() => void)[] = [];
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
  Object.values(mocks).forEach((f) => f.mockReset());
});

async function settle(n = 8) {
  for (let i = 0; i < n; i++) await tick();
  flushSync();
}

async function render() {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(Page, { target });
  mounted.push(() => void unmount(app));
  await settle();
}

const publishButton = () =>
  document.querySelector<HTMLButtonElement>('[data-testid="month-publish"]')!;
const nextButton = () =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${m.calendar_next_month()}"]`)!;

describe('a month publish', { timeout: 30_000 }, () => {
  it('publishes the month and spaces of the click, whatever is attempted while it renders', async () => {
    mocks.getMonthEditorState.mockImplementation((_spaces: string[], month: string) =>
      Promise.resolve(savedState(month))
    );
    let finishRender!: (files: { pdf: Blob; png: Blob }) => void;
    mocks.render.mockImplementation(() => new Promise((resolve) => (finishRender = resolve)));
    mocks.uploadSheetMedia.mockImplementation((_blob: Blob, name: string) =>
      Promise.resolve({
        ...PHOTO,
        mediaId: name.endsWith('.pdf') ? 'd'.repeat(32) : 'e'.repeat(32),
      })
    );
    mocks.publishMonth.mockImplementation((_spaces: string[], month: string) =>
      Promise.resolve(savedState(month))
    );
    await render();

    expect(publishButton().disabled).toBe(false);
    publishButton().click();
    await settle();
    expect(mocks.render).toHaveBeenCalledTimes(1);

    // The render is pending: the month cannot be left, and an attempt anyway moves nothing.
    expect(nextButton().disabled).toBe(true);
    nextButton().dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await settle();
    expect(mocks.getMonthEditorState).not.toHaveBeenCalledWith([SPACE.id, SPACE_B.id], '2026-12');

    finishRender({
      pdf: new Blob(['%PDF'], { type: 'application/pdf' }),
      png: new Blob(['png'], { type: 'image/png' }),
    });
    await settle(12);

    await vi.waitFor(() => expect(mocks.publishMonth).toHaveBeenCalledTimes(1));
    const [spaceIds, month, files] = mocks.publishMonth.mock.calls[0];
    expect(spaceIds).toEqual([SPACE.id, SPACE_B.id]);
    expect(month).toBe('2026-11');
    expect(files.pdf.mediaId).toBe('d'.repeat(32));
    expect(files.png.mediaId).toBe('e'.repeat(32));
    await vi.waitFor(() => expect(nextButton().disabled).toBe(false));
  });

  it('shows a photo that could not be decrypted, and refuses to publish without it', async () => {
    mocks.getMonthEditorState.mockImplementation((_spaces: string[], month: string) =>
      Promise.resolve(savedState(month, PHOTO))
    );
    mocks.sheetPhotoDataUrl.mockRejectedValue(new Error('decryption failed'));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await render();

    expect(
      document.querySelector('[data-testid="month-photo-load-failed"]')?.textContent?.trim()
    ).toBe(m.calendar_month_photo_load_failed());
    expect(publishButton().disabled).toBe(true);
    publishButton().dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await settle();
    expect(mocks.render).not.toHaveBeenCalled();
    expect(mocks.publishMonth).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });

  it('ticks every space by default, and unticking one reloads the month for the rest', async () => {
    mocks.getMonthEditorState.mockImplementation((ids: string[], month: string) =>
      Promise.resolve(ids.length === 2 ? savedState(month) : savedState(month, null, [SPACE], 0))
    );
    await render();
    const box = (id: string) =>
      document.querySelector<HTMLInputElement>(`[data-testid="month-space-${id}"]`)!;
    expect(box(SPACE.id).checked).toBe(true);
    expect(box(SPACE_B.id).checked).toBe(true);
    expect(mocks.getMonthEditorState).toHaveBeenLastCalledWith([SPACE.id, SPACE_B.id], '2026-11');

    box(SPACE_B.id).click();
    await settle(12);
    // The new set is asked as such, the one remaining space cannot be unticked, and the saved
    // project (which covers both) no longer matches what is ticked: the draft is unsaved.
    expect(mocks.getMonthEditorState).toHaveBeenLastCalledWith([SPACE.id], '2026-11');
    box(SPACE.id).click();
    await settle();
    expect(box(SPACE.id).checked).toBe(true);
  });

  it('says how many other projects a save would merge', async () => {
    mocks.getMonthEditorState.mockImplementation((_ids: string[], month: string) =>
      Promise.resolve(savedState(month, null, [SPACE, SPACE_B], 2))
    );
    await render();
    expect(document.querySelector('[data-testid="month-absorbs"]')?.textContent).toContain(
      m.calendar_month_absorbs_warning({ count: 2 })
    );
  });
});
