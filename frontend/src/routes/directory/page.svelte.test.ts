// @vitest-environment happy-dom
/**
 * THE DIRECTORY PAGE. Pinned: nothing is asked of the server before there is a criterion; the
 * reader's own class shows first; a submit searches and a chip removes one filter and searches
 * again; an older answer arriving late never replaces a newer one; "Voir plus" appends the next
 * page without duplicates.
 */
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const search = vi.hoisted(() => vi.fn());
const listDirectory = vi.hoisted(() => vi.fn());
const listAll = vi.hoisted(() => vi.fn());

vi.mock('$app/navigation', () => ({ goto: vi.fn(), beforeNavigate: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/directory') } }));
vi.mock('$lib/stores/user', () => ({
  currentUserId: () => 'me',
  fetchMyProfile: async () => ({
    promo: 2026,
    cursus: [{ formation: 'ICM', promo: 2026 }],
  }),
}));
vi.mock('$lib/profile/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/profile/api')>()),
  searchDirectory: search,
}));
vi.mock('$lib/associations/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/associations/api')>()),
  listAssociationDirectory: listDirectory,
  listAssociations: listAll,
}));
// Rows draw an avatar and a follow control; neither is under test here.
vi.mock('$lib/components/shared/Avatar.svelte', async () => ({
  default: (await import('./stubs.svelte')).default,
}));
vi.mock('$lib/components/follows/FollowChip.svelte', async () => ({
  default: (await import('./stubs.svelte')).default,
}));
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: (id: string) => id,
}));

import Page from './+page.svelte';
import { m } from '$lib/paraglide/messages';
import { adoptTransitionAnimations } from '../../test/adoptTransitionAnimations';

afterAll(adoptTransitionAnimations());

const row = (id: string, name: string) => ({
  id,
  displayName: name,
  promo: 2026,
  formation: 'ICM',
  campus: null,
  cursus: [{ formation: 'ICM', promo: 2026 }],
  posts: [],
  bio: null,
});

const mounted: (() => void)[] = [];
async function settle() {
  for (let i = 0; i < 6; i++) {
    await tick();
    flushSync();
  }
}
/** Pretends the viewport is a phone (`true`) or a desktop (`false`) for the next render. */
function setNarrow(narrow: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: narrow,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}
async function render() {
  const app = mount(Page, { target: document.body });
  mounted.push(() => unmount(app));
  await settle();
}
const names = () =>
  [...document.querySelectorAll('[data-directory-row] a')].map((a) => a.textContent?.trim());
async function typeQuery(q: string) {
  const input = document.querySelector('input[type="search"]') as HTMLInputElement;
  input.value = q;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}
async function submitQuery(q: string) {
  await typeQuery(q);
  document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
}
const loadMoreButton = () =>
  [...document.querySelectorAll('button')].find((b) =>
    /voir plus|show more/i.test(b.textContent ?? '')
  );

/** Opens the picker whose trigger is named `label`, and chooses the option reading `option`. */
async function choose(label: string, option: string) {
  const trigger = [...document.querySelectorAll<HTMLButtonElement>('button[aria-haspopup]')].find(
    (b) => b.getAttribute('aria-label')?.startsWith(`${label} -`)
  );
  expect(trigger, `picker ${label}`).toBeDefined();
  trigger!.click();
  await settle();
  const choice = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (b) => b.textContent?.trim() === option
  );
  expect(choice, `option ${option}`).toBeDefined();
  choice!.click();
  await settle();
}
const chipKeys = () =>
  [...document.querySelectorAll('[data-directory-chip]')].map((c) =>
    c.getAttribute('data-directory-chip')
  );

beforeEach(() => {
  setNarrow(false);
  listDirectory.mockReset().mockResolvedValue([{ id: 'a1', name: 'BDE' }]);
  listAll.mockReset().mockResolvedValue([{ id: 'all1', name: 'Hidden' }]);
  search.mockReset();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('directory page', () => {
  it('shows the reader class first, without the reader, and asks nothing else', async () => {
    search.mockResolvedValue({ users: [row('me', 'Moi'), row('u1', 'Zoe')], total: 2 });
    await render();
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0][0]).toMatchObject({ promo: 2026, formation: 'ICM' });
    expect(names()).toEqual(['Zoe']);
  });

  it('never asks the server for a one-letter name', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockClear();
    await submitQuery('a');
    expect(search).not.toHaveBeenCalled();
  });

  it('searches on submit and draws the rows with a count', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockResolvedValue({ users: [row('u2', 'Alice')], total: 1 });
    await submitQuery('ali');
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'ali', limit: 30 }));
    expect(names()).toEqual(['Alice']);
  });

  it('drops an answer that is not the last one asked for', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    let releaseFirst!: (v: unknown) => void;
    search.mockReturnValueOnce(new Promise((r) => (releaseFirst = r)));
    await submitQuery('first');
    search.mockResolvedValueOnce({ users: [row('u3', 'Second')], total: 1 });
    await submitQuery('second');
    releaseFirst({ users: [row('u4', 'First')], total: 1 });
    await settle();
    expect(names()).toEqual(['Second']);
  });

  it('loads the next page by offset without duplicating a row', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockResolvedValueOnce({ users: [row('u1', 'A')], total: 2 });
    await submitQuery('ab');
    search.mockResolvedValueOnce({ users: [row('u1', 'A'), row('u2', 'B')], total: 2 });
    const more = [...document.querySelectorAll('button')].find((b) =>
      /voir plus|show more/i.test(b.textContent ?? '')
    );
    more!.click();
    await settle();
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 1 }));
    expect(names()).toEqual(['A', 'B']);
  });

  it('keeps asking for the last SUBMITTED name when the field was edited afterwards', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockResolvedValueOnce({ users: [row('u1', 'A')], total: 2 });
    await submitQuery('alice');
    await typeQuery('someone else');
    search.mockResolvedValueOnce({ users: [row('u2', 'B')], total: 2 });
    loadMoreButton()!.click();
    await settle();
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'alice', offset: 1 }));
  });

  it('keeps the list and says so under the button when "Voir plus" fails', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockResolvedValueOnce({ users: [row('u1', 'A')], total: 2 });
    await submitQuery('ab');
    search.mockRejectedValueOnce(new Error('offline'));
    loadMoreButton()!.click();
    await settle();
    expect(names()).toEqual(['A']);
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    expect(loadMoreButton()).toBeDefined();
  });

  it('never sends a name over 200 characters, and shows a hint instead', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockClear();
    await submitQuery('a'.repeat(201));
    expect(search).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('says why the list went away when the last criterion is cleared', async () => {
    search.mockResolvedValue({ users: [row('u1', 'A')], total: 1 });
    await render();
    await submitQuery('ab');
    expect(document.querySelector('[data-directory-cleared]')).toBeNull();
    await submitQuery('');
    expect(document.querySelector('[data-directory-cleared]')).not.toBeNull();
  });

  it('sends the closed formation value picked inline, and shows it as a chip', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockResolvedValue({ users: [row('u5', 'Eve')], total: 1 });
    await choose(m.directory_label_formation(), 'ISMIN');
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ formation: 'ISMIN' }));
    expect(chipKeys()).toEqual(['formation']);
    expect(names()).toEqual(['Eve']);
  });

  it('has no free-text formation field', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    expect(document.querySelector('input[type="text"]')).toBeNull();
  });

  it('picks the campus inline: a tab searches, "Tous" removes it', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    const tab = (label: string) =>
      [
        ...document.querySelectorAll<HTMLButtonElement>('[data-directory-campus] [role="tab"]'),
      ].find((b) => b.textContent?.trim() === label)!;
    tab(m.profile_campus_gardanne()).click();
    await settle();
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ campus: 'gardanne' }));
    expect(chipKeys()).toEqual(['campus']);
    tab(m.directory_filter_any()).click();
    await settle();
    expect(chipKeys()).toEqual([]);
    expect(tab(m.directory_filter_any()).getAttribute('aria-selected')).toBe('true');
  });

  it('removes one filter with its chip and every filter with "clear", keeping the name', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    await typeQuery('zo');
    await choose(m.directory_label_formation(), 'ICM');
    await choose(m.directory_label_post(), m.profile_post_alumni());
    expect(chipKeys()).toEqual(['formation', 'post']);
    document.querySelector<HTMLButtonElement>('[data-directory-chip="formation"]')!.click();
    await settle();
    expect(chipKeys()).toEqual(['post']);
    expect(search).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: 'zo', formation: undefined, post: 'ALUMNI' })
    );
    document.querySelector<HTMLButtonElement>('[data-directory-clear]')!.click();
    await settle();
    expect(chipKeys()).toEqual([]);
    expect(document.querySelector('[data-directory-clear]')).toBeNull();
    expect(search).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: 'zo', post: undefined, formation: undefined })
    );
  });

  it('draws the filters inline on a wide screen and no tray button', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    expect(document.querySelector('[data-directory-inline]')).not.toBeNull();
    expect(document.querySelector('[data-directory-filters]')).toBeNull();
  });

  it('draws the inline pickers at a fixed width, never full width (a clipped placeholder)', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    const triggers = document.querySelectorAll<HTMLElement>(
      '[data-directory-inline] button[aria-haspopup]'
    );
    expect(triggers.length).toBeGreaterThanOrEqual(3);
    for (const t of triggers) {
      expect(t.className).not.toContain('w-full');
      expect(t.className).toContain('w-40');
    }
  });

  it('draws only the campus control and a tray button on a phone, the tray holding the rest', async () => {
    setNarrow(true);
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    expect(document.querySelector('[data-directory-inline]')).toBeNull();
    expect(document.querySelector('[data-directory-campus]')).not.toBeNull();
    expect(document.querySelector('[data-directory-sheet]')).toBeNull();
    document.querySelector<HTMLButtonElement>('[data-directory-filters]')!.click();
    await settle();
    expect(document.querySelector('[data-directory-sheet]')).not.toBeNull();
    search.mockResolvedValue({ users: [], total: 0 });
    await choose(m.directory_label_formation(), 'FISA');
    const apply = [...document.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === m.directory_filters_apply()
    )!;
    apply.click();
    await settle();
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ formation: 'FISA' }));
    expect(chipKeys()).toEqual(['formation']);
  });

  it("lists the reader's directory of associations, never the whole catalogue", async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    expect(listDirectory).toHaveBeenCalledTimes(1);
    expect(listAll).not.toHaveBeenCalled();
    await choose(m.directory_label_association(), 'BDE');
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ associationId: 'a1' }));
    expect(chipKeys()).toEqual(['associationId']);
  });
});
