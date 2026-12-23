// @vitest-environment happy-dom
/**
 * THE DASHBOARD HUB, PER READER. Pinned: a member sees identity, the campus and service tiles
 * (a grid, Notifications is the bell and not among them) and Compte; a manager adds "Mes
 * associations" (live memberships holding a right, lists under `/lists`); staff add the admin
 * group; signing out is the last row of Compte, a button in the danger tone. Every entry but that
 * one is a link.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const state = vi.hoisted(() => ({
  mayOpenAdmin: false,
  globalAdmin: false,
  reviewer: false,
  memberships: [] as unknown[],
  /** When set, the membership probe waits for `release()`: a cold cache on a slow link. */
  hold: null as null | Promise<void>,
  /** The reviewer probe rejects. */
  reviewerFails: false,
  /** The admin probe never answers (a refresh with no deadline on a dead link). */
  adminHangs: false,
  /** The CanaQuiz switch: `true` answers 200, `false` the 404 production gives. */
  canaquiz: false,
  /** The switch probe itself fails (a 500 or a dead link): not an answer about the switch. */
  canaquizFails: false,
  /** The schemes this account serves (`listMySchemes`), `null` makes the probe fail. */
  schemes: [] as unknown[] | null,
}));
const signOutByChoice = vi.hoisted(() => vi.fn());

vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/dashboard') } }));
vi.mock('$lib/stores/auth', () => ({ signOutByChoice }));
// The badges' store is pinned by its own test; here it answers nothing, so no request leaves.
const loadAdminQueueCounts = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('$lib/admin/adminQueueCounts.svelte', () => ({
  adminQueueCounts: { counts: {}, total: 0 },
  loadAdminQueueCounts,
}));
vi.mock('$lib/stores/user', () => ({
  currentUserId: () => 'u-1',
  getSavedDisplayName: () => 'Ada Lovelace',
  isGlobalAdmin: () => state.globalAdmin,
}));
vi.mock('$lib/associations/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/associations/api')>()),
  ensureMyAssociations: async () => {
    if (state.hold) await state.hold;
    return state.memberships;
  },
  getReviewerAccess: () =>
    state.reviewerFails ? Promise.reject(new Error('503')) : Promise.resolve(state.reviewer),
}));
// The identity row's avatar resolves a name and a picture; neither is what is under test here.
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: () => 'Ada Lovelace',
  resolveUserDisplayName: () => Promise.resolve('Ada Lovelace'),
}));
vi.mock('$lib/utils/userAvatarCache', () => ({
  resolveUserAvatarDisplay: () => new Promise(() => {}),
  releaseUserAvatarDisplay: () => {},
}));
vi.mock('$lib/canaquiz/api', () => ({
  isCanaquizAvailable: async () => {
    if (state.canaquizFails) throw new Error('500');
    return state.canaquiz;
  },
}));
vi.mock('$lib/vss/referent/api', () => ({
  hasReferentSeat: async () => {
    if (state.schemes === null) throw new Error('500');
    return state.schemes.length > 0;
  },
}));
vi.mock('$lib/admin/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/admin/access')>()),
  ensureMayOpenAdmin: () =>
    state.adminHangs ? new Promise<boolean>(() => {}) : Promise.resolve(state.mayOpenAdmin),
}));

import Page from './+page.svelte';
import { resetMenuFacts } from '$lib/navigation/menuFacts.svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

const mounted: (() => void)[] = [];

function asso(over: Record<string, unknown>) {
  return {
    id: 'a',
    name: 'Club',
    slug: 'club',
    type: 'association',
    isAdmin: false,
    archived: false,
    ...over,
  };
}

beforeEach(() => {
  Object.assign(state, {
    mayOpenAdmin: false,
    globalAdmin: false,
    reviewer: false,
    memberships: [],
    hold: null,
    reviewerFails: false,
    adminHangs: false,
    canaquiz: false,
    canaquizFails: false,
    schemes: [],
  });
  signOutByChoice.mockReset().mockResolvedValue(undefined);
  resetMenuFacts();
  localStorage.clear();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function render() {
  const app = mount(Page, { target: document.body });
  mounted.push(() => unmount(app));
  flushSync();
  for (let i = 0; i < 5; i++) {
    await tick();
    flushSync();
  }
}

/** The rows, in page order, as `key -> href` (`null` for an action row). */
function rows(): [string, string | null][] {
  return [...document.querySelectorAll<HTMLElement>('[data-hub-row],[data-hub-tile]')].map((el) => [
    el.dataset.hubRow ?? el.dataset.hubTile!,
    el.getAttribute('href'),
  ]);
}
const keys = () => rows().map(([k]) => k);
const groupHeadings = () =>
  [...document.querySelectorAll('section h2')].map((h) => h.id.replace('group-', ''));

describe('dashboard hub, first frame', () => {
  it('draws the kept managed groups and the CanaQuiz tile on the FIRST frame, before any request answers', async () => {
    localStorage.setItem(
      ACCOUNT_KEY.menuSnapshot('u-1'),
      JSON.stringify({
        managed: [asso({ id: 'b', name: 'BDE', slug: 'bde', isAdmin: true })],
        canaquizAvailable: true,
        referentSeat: false,
      })
    );
    // Nothing answers: the probes hang, so only what was kept can be on screen.
    state.hold = new Promise<void>(() => {});
    state.adminHangs = true;
    const app = mount(Page, { target: document.body });
    mounted.push(() => unmount(app));
    flushSync();
    expect(keys()).toContain('canaquiz');
    expect(keys()).toContain('managed-b');
  });

  it('with nothing kept, one slow unrelated probe does not hold the facts back', async () => {
    state.memberships = [asso({ id: 'b', name: 'BDE', slug: 'bde', isAdmin: true })];
    state.canaquiz = true;
    state.adminHangs = true;
    await render();
    expect(keys()).toContain('canaquiz');
    expect(keys()).toContain('managed-b');
  });
});

describe('dashboard hub', () => {
  it('offers no CanaQuiz where the server switch is off (production: nothing)', async () => {
    await render();
    expect(keys()).not.toContain('canaquiz');
  });

  it('offers CanaQuiz, pointing at its list, where the server switch is on', async () => {
    state.canaquiz = true;
    await render();
    expect(rows().find(([k]) => k === 'canaquiz')?.[1]).toBe('/canaquiz');
  });

  it('keeps the CanaQuiz row hidden when the switch probe fails, and the rest of the Menu drawn', async () => {
    state.canaquiz = true;
    state.canaquizFails = true;
    await render();
    expect(keys()).not.toContain('canaquiz');
    expect(keys()).toContain('games');
  });

  it('shows the referents row to an account serving a scheme, not yet opened by its root included', async () => {
    state.schemes = [{ id: 's', name: 'Scheme', opened: false }];
    await render();
    expect(rows().find(([k]) => k === 'referents')?.[1]).toBe('/vss/referents');
  });

  it('hides the referents row without a seat, and when the probe fails (warned like its siblings)', async () => {
    await render();
    expect(keys()).not.toContain('referents');
    document.body.innerHTML = '';
    state.schemes = null;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await render();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('referent seat could not be read'),
      expect.anything()
    );
    expect(keys()).not.toContain('referents');
    expect(keys()).toContain('games');
  });

  it('shows a member identity, the two tile groups and Compte, and nothing of a manager or of staff', async () => {
    state.memberships = [asso({ isAdmin: false })];
    await render();
    expect(groupHeadings()).toEqual(['campus', 'services', 'account']);
    expect(keys()).toEqual([
      'profile',
      'calendar',
      'associations',
      'lists',
      'institutions',
      'directory',
      'shop',
      'forms',
      'bookings',
      'games',
      'settings',
      'sign-out',
    ]);
    expect(rows().find(([k]) => k === 'profile')?.[1]).toBe('/profile');
    // The Games page is open to every account (owner, 2026-11-10).
    expect(rows().find(([k]) => k === 'games')?.[1]).toBe('/games');
    expect(document.body.textContent).toContain('Ada Lovelace');
  });

  it('adds "Mes associations" for a manager: live memberships with a right, lists under /lists', async () => {
    state.memberships = [
      asso({ id: 'c', slug: 'club', isAdmin: true, role: 'Présidente' }),
      asso({ id: 'l', slug: 'ma-liste', type: 'list', isAdmin: true }),
      asso({ id: 'o', slug: 'old', isAdmin: true, archived: true }),
      asso({ id: 'p', slug: 'plain', isAdmin: false }),
    ];
    await render();
    // One group per kind, never mixed: associations, then lists.
    expect(groupHeadings()).toEqual(['campus', 'services', 'managed', 'managedLists', 'account']);
    const inGroup = (g: string) =>
      [...document.querySelectorAll(`section[aria-labelledby="group-${g}"] [data-hub-row]`)].map(
        (e) => e.getAttribute('data-hub-row')
      );
    expect(inGroup('managed')).toEqual(['managed-c']);
    expect(inGroup('managedLists')).toEqual(['managed-l']);
    expect(rows().filter(([k]) => k.startsWith('managed-'))).toEqual([
      ['managed-c', '/associations/club/edit'],
      ['managed-l', '/lists/ma-liste/edit'],
    ]);
    expect(document.body.textContent).toContain('Présidente');
    expect(rows()).toContainEqual(['directory', '/directory']);
  });

  it('adds the admin group for staff, and Documents for a reviewer', async () => {
    state.mayOpenAdmin = true;
    state.reviewer = true;
    await render();
    // The admin group has no visible heading: its one row already says it.
    expect(groupHeadings()).toEqual(['campus', 'services', 'account']);
    expect(rows()).toContainEqual(['admin', '/admin']);
    expect(document.querySelector('section[aria-labelledby="group-admin"]')).toBeNull();
    // Documents sits with the probed groups, above Compte: arriving, it never pushes sign-out.
    expect(keys().slice(-4)).toEqual(['admin', 'documents', 'settings', 'sign-out']);
  });

  it('draws the campus and service entries as tiles, and no Notifications entry', async () => {
    await render();
    expect(document.querySelectorAll('[data-hub-tile]')).toHaveLength(9);
    expect(document.querySelector('[data-hub-tile="notifications"]')).toBeNull();
    expect(document.querySelector('[data-hub-row="notifications"]')).toBeNull();
    expect(
      document.querySelector('section[aria-labelledby="group-campus"] [data-hub-tile="calendar"]')
    ).not.toBeNull();
    expect(
      document.querySelector('section[aria-labelledby="group-services"] [data-hub-tile="shop"]')
    ).not.toBeNull();
  });

  it('draws Compte at once and reserves NO space for the probed groups, so Compte only moves down', async () => {
    let release!: () => void;
    state.hold = new Promise<void>((r) => (release = r));
    state.mayOpenAdmin = true;
    await render();
    expect(keys().slice(-3)).toEqual(['games', 'settings', 'sign-out']);
    // While waiting: a screen-reader status only, out of the flow - nothing that could collapse
    // later and pull sign-out up under a finger.
    const pending = document.querySelector('[data-dashboard-pending]');
    expect(pending?.getAttribute('role')).toBe('status');
    expect(pending?.classList.contains('sr-only')).toBe(true);
    expect(pending?.children).toHaveLength(0);

    release();
    for (let i = 0; i < 5; i++) {
      await tick();
      flushSync();
    }
    expect(document.querySelector('[data-dashboard-pending]')).toBeNull();
    expect(keys().slice(-3)).toEqual(['admin', 'settings', 'sign-out']);
    expect(keys()).toContain('directory');
  });

  it('settles on a probe that REJECTS: the status clears and the rest still draws', async () => {
    state.reviewerFails = true;
    state.mayOpenAdmin = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await render();
    expect(document.querySelector('[data-dashboard-pending]')).toBeNull();
    expect(keys()).not.toContain('documents');
    expect(keys()).toContain('admin');
    expect(keys().slice(-2)).toEqual(['settings', 'sign-out']);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('reviewer access probe failed'),
      expect.any(Error)
    );
  });

  it('keeps sign-out reachable when a probe NEVER answers', async () => {
    state.adminHangs = true;
    await render();
    expect(document.querySelector('[data-dashboard-pending]')).not.toBeNull();
    expect(keys().slice(-2)).toEqual(['settings', 'sign-out']);
    document.querySelector<HTMLElement>('[data-hub-row="sign-out"]')!.click();
    await tick();
    expect(signOutByChoice).toHaveBeenCalledOnce();
  });

  it('draws no pill when nothing is unread', async () => {
    await render();
    expect(document.querySelector('[data-hub-badge]')).toBeNull();
  });

  it('signs out from the last row of Compte, a danger-toned button', async () => {
    await render();
    const row = document.querySelector<HTMLElement>('[data-hub-row="sign-out"]')!;
    expect(row.tagName).toBe('BUTTON');
    expect(row.className).toContain('text-red-err');
    expect(keys().at(-1)).toBe('sign-out');
    row.click();
    await tick();
    expect(signOutByChoice).toHaveBeenCalledOnce();
  });

  it('ignores a second sign-out tap while the first is pending, and marks the row busy', async () => {
    let finish!: () => void;
    signOutByChoice.mockReturnValue(new Promise<void>((r) => (finish = r)));
    await render();
    const row = document.querySelector<HTMLButtonElement>('[data-hub-row="sign-out"]')!;
    row.click();
    await tick();
    expect(row.disabled).toBe(true);
    expect(row.getAttribute('aria-busy')).toBe('true');
    row.click();
    await tick();
    expect(signOutByChoice).toHaveBeenCalledOnce();
    finish();
    await tick();
    await tick();
    expect(row.disabled).toBe(false);
  });

  it('has no theme control any more: the theme lives in settings', async () => {
    await render();
    expect(keys()).not.toContain('theme');
    expect(rows().filter(([, href]) => href === null)).toEqual([['sign-out', null]]);
  });
});
