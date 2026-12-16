// @vitest-environment happy-dom
/**
 * THE DIRECTORY PAGE (Google Contacts shape). Pinned: nothing is asked of the server before there is
 * a criterion; the reader's own class shows first; every page is asked in A-Z order and drawn in
 * letter sections that survive paging; the side bar jumps to a letter, loading on when it is not
 * there yet; the list/grid choice is remembered; the filter chips are one family and search at
 * once; a tap opens the contact card; an older answer arriving late never replaces a newer one.
 */
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { settleUntilStable } from '../../test/flush';

const search = vi.hoisted(() => vi.fn());
const listDirectory = vi.hoisted(() => vi.fn());
const listAll = vi.hoisted(() => vi.fn());
const openDm = vi.hoisted(() => vi.fn(() => true));

vi.mock('$app/navigation', () => ({ goto: vi.fn(), beforeNavigate: vi.fn() }));
vi.mock('$app/paths', () => ({
  resolve: (p: string, params?: { id: string }) => (params ? p.replace('[id]', params.id) : p),
}));
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/directory') } }));
vi.mock('$lib/stores/user', () => ({
  currentUserId: () => 'me',
  getSavedUserId: () => 'me',
  fetchMyProfile: async () => ({
    promo: 2026,
    cursus: [{ formation: 'ICM', promo: 2026 }],
  }),
}));
vi.mock('$lib/utils/chat/openDirectMessage', () => ({ openDirectMessage: openDm }));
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
import { LETTER_TARGET_PX, MAX_JUMP_PAGES } from '$lib/directory/grouping';
import { SERVER_PACE_MS } from '$lib/search/pacing';
import { campusLabel } from '$lib/profile/miconnectProfile';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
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
async function render() {
  const app = mount(Page, { target: document.body });
  mounted.push(() => unmount(app));
  await settle();
}
/** The names drawn in the list or grid, in document order. */
const names = () =>
  [
    ...document.querySelectorAll(
      '[data-directory-row] span.font-semibold, [data-directory-card] span.font-semibold'
    ),
  ].map((a) => a.textContent?.trim());
const sections = () =>
  [...document.querySelectorAll('[data-directory-section]')].map((s) => ({
    letter: s.getAttribute('data-directory-section'),
    names: [...s.querySelectorAll('span.font-semibold')].map((n) => n.textContent?.trim()),
  }));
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

/** Opens the chip `key`'s menu and chooses the option reading `option`. */
async function choose(key: string, option: string) {
  const trigger = document.querySelector<HTMLButtonElement>(
    `[data-directory-chip="${key}"] button[aria-haspopup]`
  );
  expect(trigger, `chip ${key}`).not.toBeNull();
  trigger!.click();
  await settle();
  const choice = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (b) => b.textContent?.trim() === option
  );
  expect(choice, `option ${option}`).toBeDefined();
  choice!.click();
  await settle();
  // Let the closing menu's outro run out before the next one opens (a happy-dom animation): wait
  // until the open options stop changing, never a fixed sleep.
  await settleUntilStable(() => document.querySelectorAll('[role="option"]').length, 8);
  await settle();
}
const activeChips = () =>
  [...document.querySelectorAll('[data-directory-chip][data-active]')].map((c) =>
    c.getAttribute('data-directory-chip')
  );
const letterButton = (l: string) =>
  document.querySelector<HTMLButtonElement>(`[data-directory-letter="${l}"]`)!;
const viewButton = (v: string) =>
  document.querySelector<HTMLButtonElement>(`[data-directory-view="${v}"]`)!;

/** The window height the side bar sizes itself on (happy-dom has no layout of its own). */
function setViewportHeight(px: number) {
  Object.defineProperty(window, 'innerHeight', { value: px, configurable: true, writable: true });
  window.dispatchEvent(new Event('resize'));
}

beforeEach(() => {
  setViewportHeight(2000);
  localStorage.clear();
  openDm.mockClear();
  listDirectory.mockReset().mockResolvedValue([{ id: 'a1', name: 'BDE' }]);
  listAll.mockReset().mockResolvedValue([{ id: 'all1', name: 'Hidden' }]);
  search.mockReset();
  Element.prototype.scrollIntoView = vi.fn();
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

  it('searches on submit in A-Z order and draws the rows with a count', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockResolvedValue({ users: [row('u2', 'Alice')], total: 1 });
    await submitQuery('ali');
    expect(search).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: 'ali', limit: 30, sort: 'name' })
    );
    expect(names()).toEqual(['Alice']);
  });

  describe('the name filters while typing (owner, 2026-12-15)', () => {
    // Only the timers are faked, and only once the page is up: ticks and promises stay real.
    const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    afterEach(() => vi.useRealTimers());
    const pause = async (ms = SERVER_PACE_MS) => {
      await vi.advanceTimersByTimeAsync(ms);
      await settle();
    };

    it('asks nothing while the typing goes on, then ONE search for the last words once it pauses', async () => {
      search.mockResolvedValue({ users: [row('u1', 'Zoe')], total: 1 });
      await render();
      search.mockClear();
      fakeTimers();
      await typeQuery('al');
      await pause(SERVER_PACE_MS - 1);
      await typeQuery('alp');
      await pause(SERVER_PACE_MS - 1);
      await typeQuery('alpha');
      await pause(SERVER_PACE_MS - 1);
      expect(search).not.toHaveBeenCalled();
      search.mockResolvedValue({ users: [row('u2', 'Alphonse')], total: 1 });
      await pause(1);
      expect(search).toHaveBeenCalledTimes(1);
      expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'alpha' }));
      expect(names()).toEqual(['Alphonse']);
    });

    it('Enter asks at once and the pause that was running never asks a second time', async () => {
      search.mockResolvedValue({ users: [row('u1', 'Zoe')], total: 1 });
      await render();
      search.mockClear();
      fakeTimers();
      await typeQuery('alpha');
      document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await settle();
      expect(search).toHaveBeenCalledTimes(1);
      await pause(SERVER_PACE_MS * 3);
      expect(search).toHaveBeenCalledTimes(1);
    });

    it('a slow answer to an older paced query never replaces the newer one', async () => {
      search.mockResolvedValue({ users: [], total: 0 });
      await render();
      fakeTimers();
      let releaseFirst!: (v: unknown) => void;
      search.mockReturnValueOnce(new Promise((r) => (releaseFirst = r)));
      await typeQuery('first');
      await pause();
      search.mockResolvedValueOnce({ users: [row('u3', 'Second')], total: 1 });
      await typeQuery('second');
      await pause();
      releaseFirst({ users: [row('u4', 'First')], total: 1 });
      await settle();
      expect(names()).toEqual(['Second']);
    });

    it('a one-letter name clears the list without asking, and an emptied field clears it too', async () => {
      search.mockResolvedValue({ users: [row('u1', 'Zoe')], total: 1 });
      await render();
      fakeTimers();
      search.mockResolvedValue({ users: [row('u2', 'Alphonse')], total: 1 });
      await typeQuery('alpha');
      await pause();
      expect(names()).toEqual(['Alphonse']);
      search.mockClear();
      await typeQuery('a');
      await pause();
      // No other criterion in force: nothing is asked, the name's results go away (the reader's
      // class comes back as the suggestions).
      expect(search).not.toHaveBeenCalled();
      expect(names()).toEqual(['Zoe']);
    });

    it('with a chip active, a first letter or a space re-runs nothing', async () => {
      search.mockResolvedValue({ users: [row('u1', 'Zoe')], total: 1 });
      await render();
      fakeTimers();
      await choose('campus', m.profile_campus_gardanne());
      search.mockClear();
      await typeQuery('a');
      await pause(SERVER_PACE_MS * 3);
      await typeQuery('a ');
      await pause(SERVER_PACE_MS * 3);
      expect(search).not.toHaveBeenCalled();
    });

    it('picking a chip mid-pause asks once, with the typed name, and the pause never asks again', async () => {
      search.mockResolvedValue({ users: [row('u1', 'Zoe')], total: 1 });
      await render();
      fakeTimers();
      search.mockClear();
      await typeQuery('alpha');
      await pause(SERVER_PACE_MS - 1);
      await choose('campus', m.profile_campus_gardanne());
      expect(search).toHaveBeenCalledTimes(1);
      expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'alpha' }));
      await pause(SERVER_PACE_MS * 3);
      expect(search).toHaveBeenCalledTimes(1);
    });

    it('an over-long name waits for the reader: no paced request', async () => {
      search.mockResolvedValue({ users: [], total: 0 });
      await render();
      search.mockClear();
      fakeTimers();
      await typeQuery('a'.repeat(201));
      await pause(SERVER_PACE_MS * 3);
      expect(search).not.toHaveBeenCalled();
    });
  });

  it('draws its own muted clear cross, which empties the name and shows the unfiltered list again', async () => {
    search.mockResolvedValue({ users: [row('u1', 'Zoe')], total: 1 });
    await render();
    expect(document.querySelector('[data-directory-query-clear]')).toBeNull();
    search.mockResolvedValue({ users: [row('u2', 'Alphonse')], total: 1 });
    await submitQuery('alpha');
    const cross = document.querySelector('[data-directory-query-clear]') as HTMLButtonElement;
    expect(cross.className).toContain('text-text-muted');
    search.mockClear();
    search.mockResolvedValue({ users: [row('u1', 'Zoe')], total: 1 });
    cross.click();
    await settle();
    expect((document.querySelector('input[type="search"]') as HTMLInputElement).value).toBe('');
    expect(names()).toEqual(['Zoe']);
    // Focus returns to the field (the cross unmounted itself).
    expect(document.activeElement).toBe(document.querySelector('input[type="search"]'));
  });

  it('clearing a typed but unsubmitted draft asks the server nothing', async () => {
    search.mockResolvedValue({ users: [row('u1', 'Zoe')], total: 1 });
    await render();
    search.mockClear();
    await typeQuery('alpha');
    (document.querySelector('[data-directory-query-clear]') as HTMLButtonElement).click();
    await settle();
    expect(search).not.toHaveBeenCalled();
    expect((document.querySelector('input[type="search"]') as HTMLInputElement).value).toBe('');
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
    loadMoreButton()!.click();
    await settle();
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 1, sort: 'name' }));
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

  it("lists the reader's directory of associations, never the whole catalogue", async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    expect(listDirectory).toHaveBeenCalledTimes(1);
    expect(listAll).not.toHaveBeenCalled();
    await choose('associationId', 'BDE');
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ associationId: 'a1' }));
    expect(activeChips()).toEqual(['associationId']);
  });
});

describe('directory page: A-Z sections', () => {
  it('draws letter sections in alphabet order, accents folded, others last', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockResolvedValue({
      users: [row('u1', 'Alice'), row('u2', 'Amel'), row('u3', 'Émile'), row('u4', '42')],
      total: 4,
    });
    await submitQuery('xx');
    expect(sections()).toEqual([
      { letter: 'A', names: ['Alice', 'Amel'] },
      { letter: 'E', names: ['Émile'] },
      { letter: '#', names: ['42'] },
    ]);
  });

  it('puts a later page into the section it belongs to', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockResolvedValueOnce({ users: [row('u1', 'Alice')], total: 2 });
    await submitQuery('xx');
    search.mockResolvedValueOnce({ users: [row('u2', 'Amel')], total: 2 });
    loadMoreButton()!.click();
    await settle();
    expect(sections()).toEqual([{ letter: 'A', names: ['Alice', 'Amel'] }]);
  });

  it('labels the side bar letters, disables the empty ones and scrolls to a present one', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockResolvedValue({ users: [row('u1', 'Alice'), row('u2', 'Zoe')], total: 2 });
    await submitQuery('xx');
    expect(document.querySelectorAll('[data-directory-letter]')).toHaveLength(26);
    expect(letterButton('A').getAttribute('aria-label')).toBe(
      m.directory_letter_jump({ letter: 'A' })
    );
    expect(letterButton('B').disabled).toBe(true);
    expect(letterButton('Z').disabled).toBe(false);
    search.mockClear();
    letterButton('Z').click();
    await settle();
    expect(search).not.toHaveBeenCalled();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('loads on until a letter not reached yet appears, then scrolls to it', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockResolvedValueOnce({ users: [row('u1', 'Alice')], total: 3 });
    await submitQuery('xx');
    expect(letterButton('M').disabled).toBe(false);
    search.mockClear();
    search
      .mockResolvedValueOnce({ users: [row('u2', 'Bob')], total: 3 })
      .mockResolvedValueOnce({ users: [row('u3', 'Marie')], total: 3 });
    letterButton('M').click();
    await settle();
    expect(search).toHaveBeenCalledTimes(2);
    expect(search).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 2, limit: 50, sort: 'name' })
    );
    expect(sections().map((s) => s.letter)).toEqual(['A', 'B', 'M']);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('stops a jump at its page cap and says so, instead of walking the whole directory', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockResolvedValueOnce({ users: [row('u0', 'Alice')], total: 5000 });
    await submitQuery('xx');
    search.mockClear();
    let n = 0;
    search.mockImplementation(async () => ({ users: [row(`p${n}`, `Bob${n++}`)], total: 5000 }));
    letterButton('Z').click();
    for (let i = 0; i < MAX_JUMP_PAGES + 2; i++) await settle();
    expect(search).toHaveBeenCalledTimes(MAX_JUMP_PAGES);
    expect(document.querySelector('[data-directory-jump-note]')?.textContent).toContain('Z');
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });

  it('abandons a jump when a filter change replaces the search under it', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockResolvedValueOnce({ users: [row('u1', 'Alice')], total: 3 });
    await submitQuery('xx');
    search.mockClear();
    let release: (v: unknown) => void = () => {};
    search.mockImplementationOnce(() => new Promise((r) => (release = r)));
    letterButton('M').click();
    await settle();
    expect(search).toHaveBeenCalledTimes(1);
    // The new search HAS an M section: only the cancelled jump could scroll to it.
    search.mockResolvedValueOnce({ users: [row('u9', 'Max')], total: 1 });
    await choose('campus', campusLabel('gardanne'));
    vi.mocked(Element.prototype.scrollIntoView).mockClear();
    release({ users: [row('u3', 'Marie')], total: 3 });
    await settle();
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
    expect(sections().map((s) => s.letter)).toEqual(['M']);
  });

  it('does not rule out a letter just because the first page arrived out of order', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockResolvedValueOnce({ users: [row('u1', 'Zoe'), row('u2', 'Alice')], total: 5 });
    await submitQuery('xx');
    expect(letterButton('M').disabled).toBe(false);
    expect(letterButton('B').disabled).toBe(false);
  });

  it('collapses the side bar to every other letter, each target 44px, on a short screen', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockResolvedValue({ users: [row('u1', 'Alice'), row('u2', 'Zoe')], total: 2 });
    await submitQuery('xx');
    expect(document.querySelectorAll('[data-directory-letter]')).toHaveLength(26);
    setViewportHeight(128 + 13 * LETTER_TARGET_PX);
    await settle();
    const shown = [...document.querySelectorAll<HTMLElement>('[data-directory-letter]')];
    expect(shown.map((b) => b.getAttribute('data-directory-letter'))).toEqual(
      'ACEGIKMOQSUWY'.split('')
    );
    expect(shown.every((b) => b.style.height === `${LETTER_TARGET_PX}px`)).toBe(true);
    expect(document.querySelectorAll('[data-directory-letter-dot]')).toHaveLength(13);
  });

  it('stops loading when a letter is passed without being found', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockResolvedValueOnce({ users: [row('u1', 'Alice')], total: 3 });
    await submitQuery('xx');
    search.mockClear();
    search.mockResolvedValueOnce({ users: [row('u2', 'Zoe')], total: 3 });
    letterButton('M').click();
    await settle();
    expect(search).toHaveBeenCalledTimes(1);
  });
});

describe('directory page: list and grid', () => {
  it('opens as a list, switches to a grid and remembers it for the account', async () => {
    search.mockResolvedValue({ users: [row('u1', 'Alice')], total: 1 });
    await render();
    expect(viewButton('list').getAttribute('aria-pressed')).toBe('true');
    viewButton('grid').click();
    await settle();
    expect(viewButton('grid').getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-directory-card]')).not.toBeNull();
    expect(document.querySelector('[data-directory-row]')).toBeNull();
    expect(localStorage.getItem(ACCOUNT_KEY.directoryView('me'))).toContain('grid');
  });

  it('comes back in the remembered view, the grid sorted A-Z with no side bar', async () => {
    localStorage.setItem(ACCOUNT_KEY.directoryView('me'), 'grid');
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    expect(viewButton('grid').getAttribute('aria-pressed')).toBe('true');
    search.mockResolvedValue({ users: [row('u1', 'Alice'), row('u2', 'Bob')], total: 2 });
    await submitQuery('xx');
    expect(names()).toEqual(['Alice', 'Bob']);
    expect(document.querySelector('[data-directory-letters]')).toBeNull();
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'name' }));
  });
});

describe('directory page: filter chips', () => {
  it('draws every chip with the same classes, only the active one marked', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    const triggers = [
      ...document.querySelectorAll<HTMLElement>('[data-directory-filterbar] button[aria-haspopup]'),
    ];
    expect(triggers.length).toBeGreaterThanOrEqual(5);
    const shape = (t: HTMLElement) =>
      t.className
        .split(/\s+/)
        .filter((c) => /^(ui-control|rounded|text-sm|font-)/.test(c))
        .sort()
        .join(' ');
    expect(new Set(triggers.map(shape)).size).toBe(1);
    expect(activeChips()).toEqual([]);
  });

  it('sends the closed formation value picked, and shows it on the chip', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    search.mockResolvedValue({ users: [row('u5', 'Eve')], total: 1 });
    await choose('formation', 'ISMIN');
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ formation: 'ISMIN' }));
    expect(activeChips()).toEqual(['formation']);
    expect(document.querySelector('[data-directory-chip="formation"]')!.textContent).toContain(
      'ISMIN'
    );
    expect(names()).toEqual(['Eve']);
  });

  it('clears one filter from its menu and every filter with "clear", keeping the name', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    await typeQuery('zo');
    await choose('formation', 'ICM');
    await choose('post', m.profile_post_alumni());
    expect(activeChips()).toEqual(['formation', 'post']);
    await choose('formation', m.directory_filter_any());
    expect(activeChips()).toEqual(['post']);
    expect(search).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: 'zo', formation: undefined, post: 'ALUMNI' })
    );
    document.querySelector<HTMLButtonElement>('[data-directory-clear]')!.click();
    await settle();
    expect(activeChips()).toEqual([]);
    expect(document.querySelector('[data-directory-clear]')).toBeNull();
    expect(search).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: 'zo', post: undefined, formation: undefined })
    );
  });

  it('picks the campus from its chip', async () => {
    search.mockResolvedValue({ users: [], total: 0 });
    await render();
    await choose('campus', m.profile_campus_gardanne());
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ campus: 'gardanne' }));
    expect(activeChips()).toEqual(['campus']);
  });
});

describe('directory page: contact card', () => {
  async function openCard() {
    search.mockResolvedValue({ users: [row('u1', 'Alice')], total: 1 });
    await render();
    document.querySelector<HTMLButtonElement>('[data-directory-row] button')!.click();
    await settle();
  }

  it('opens on a tap, with a Message and a Voir le profil action', async () => {
    await openCard();
    const card = document.querySelector('[data-directory-contact]');
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain('Alice');
    const actions = document.querySelector('[data-directory-contact-actions]')!;
    expect(actions.textContent).toContain(m.directory_contact_message());
    const profile = actions.querySelector('a')!;
    expect(profile.getAttribute('href')).toBe('/profile/u1');
  });

  it('asks the chat page for the DM with that person and closes', async () => {
    await openCard();
    const message = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-directory-contact-actions] button'),
    ].find((b) => b.textContent?.includes(m.directory_contact_message()))!;
    message.click();
    await settle();
    expect(openDm).toHaveBeenCalledWith('u1');
    expect(document.querySelector('[data-directory-contact]')).toBeNull();
  });

  it('offers no Message for the reader themselves', async () => {
    search.mockResolvedValue({ users: [row('me', 'Moi')], total: 1 });
    await render();
    await submitQuery('xx');
    document.querySelector<HTMLButtonElement>('[data-directory-row] button')!.click();
    await settle();
    expect(document.querySelector('[data-directory-contact-actions]')!.textContent).not.toContain(
      m.directory_contact_message()
    );
  });
});
