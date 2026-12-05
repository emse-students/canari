// @vitest-environment happy-dom
/**
 * A PUBLISH FREEZES THE MONTH IT WAS ASKED FOR (review of #4342, M1 and M2). Pinned:
 * - while a publish renders, the month and space controls are disabled, and a navigation attempted
 *   anyway changes nothing - the files are published for the month and space of the click;
 * - a saved photo that could not be decrypted is SHOWN as a failure and refuses the publish, never
 *   a sheet frozen without it.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { DEFAULT_EXPORT_OPTIONS } from '$lib/utils/calendarExport';

const SPACE = { id: 'space-1', formation: 'ICM', campus: 'saint-etienne' };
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
  listMonthSpaces: () => Promise.resolve([SPACE]),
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

/** A saved month of `SPACE`, its photo `photo`. */
function savedState(month: string, photo: typeof PHOTO | null = null) {
  return {
    space: SPACE,
    month,
    project: {
      id: `project-${month}`,
      month,
      settings: { ...DEFAULT_EXPORT_OPTIONS },
      photo,
      updatedAt: '2026-11-01T00:00:00.000Z',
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
  it('publishes the month and space of the click, whatever is attempted while it renders', async () => {
    mocks.getMonthEditorState.mockImplementation((_space: string, month: string) =>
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
    mocks.publishMonth.mockImplementation((_space: string, month: string) =>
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
    expect(mocks.getMonthEditorState).not.toHaveBeenCalledWith(SPACE.id, '2026-12');

    finishRender({
      pdf: new Blob(['%PDF'], { type: 'application/pdf' }),
      png: new Blob(['png'], { type: 'image/png' }),
    });
    await settle(12);

    await vi.waitFor(() => expect(mocks.publishMonth).toHaveBeenCalledTimes(1));
    const [space, month, files] = mocks.publishMonth.mock.calls[0];
    expect(space).toBe(SPACE.id);
    expect(month).toBe('2026-11');
    expect(files.pdf.mediaId).toBe('d'.repeat(32));
    expect(files.png.mediaId).toBe('e'.repeat(32));
    await vi.waitFor(() => expect(nextButton().disabled).toBe(false));
  });

  it('shows a photo that could not be decrypted, and refuses to publish without it', async () => {
    mocks.getMonthEditorState.mockImplementation((_space: string, month: string) =>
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
});
