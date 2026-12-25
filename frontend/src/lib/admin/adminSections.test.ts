/**
 * THE HUB AND THE GUARD READ ONE TABLE: a page a tier cannot open is neither LISTED nor REACHABLE.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  adminHubGroups,
  adminTrail,
  mayOpenAdminPath,
  REDIRECT_ONLY_PATHS,
  type AdminTiers,
} from './adminSections';
import { parseTab, tabUrl } from '$lib/navigation/tabQuery';
import { setLocale } from '$lib/paraglide/runtime';

const NONE: AdminTiers = {
  isGlobalAdmin: false,
  isSuperAdmin: false,
  isModerator: false,
  isEventValidator: false,
};
const GLOBAL: AdminTiers = {
  isGlobalAdmin: true,
  isSuperAdmin: true,
  isModerator: true,
  isEventValidator: true,
};

/**
 * Every admin page the app has, as the filesystem names them: each `routes/admin/<name>/+page.svelte`
 * (a page added without an entry in the registry fails here, not in production).
 */
const ADMIN_PAGES = Object.keys(import.meta.glob('/src/routes/admin/*/+page.svelte'))
  .map((file) => file.split('/')[4])
  .map((p) => `/admin/${p}`)
  .filter((p) => !REDIRECT_ONLY_PATHS.includes(p))
  .sort();

const TIERS: Record<string, AdminTiers> = {
  none: NONE,
  validator: { ...NONE, isEventValidator: true },
  moderator: { ...NONE, isModerator: true },
  superAdmin: { ...NONE, isSuperAdmin: true },
  global: GLOBAL,
};

const listed = (t: AdminTiers) =>
  new Set(
    adminHubGroups(t)
      .flatMap((g) => g.rows)
      .map((r) => r.href)
  );

describe('admin sections', () => {
  for (const [name, tiers] of Object.entries(TIERS)) {
    it(`${name}: a listed page opens and an unlisted one does not`, () => {
      const rows = listed(tiers);
      for (const page of ADMIN_PAGES) {
        expect(mayOpenAdminPath(page, tiers), `${name} ${page}`).toBe(rows.has(page));
      }
    });
  }

  it('lists exactly the pages the old strip showed per tier', () => {
    const admin = (t: AdminTiers) =>
      [...listed(t)].filter((h) => h.startsWith('/admin/') && !h.includes('?')).sort();
    expect(admin(NONE)).toEqual([]);
    expect(admin(TIERS.validator)).toEqual(['/admin/agenda']);
    expect(admin(TIERS.moderator)).toEqual(['/admin/moderation']);
    expect(admin(TIERS.superAdmin)).toEqual([
      '/admin/association-requests',
      '/admin/carte',
      '/admin/read-access',
    ]);
    expect(admin(GLOBAL)).toEqual([...ADMIN_PAGES].sort());
  });

  it('the two people queues link straight to their view, and their old paths still open for a global admin only', () => {
    expect(listed(GLOBAL)).toContain('/admin/people?view=corrections');
    expect(listed(GLOBAL)).toContain('/admin/people?view=duplicates');
    for (const old of ['/admin/profile-corrections', '/admin/alumni-duplicates']) {
      expect(REDIRECT_ONLY_PATHS).toContain(old);
      expect(mayOpenAdminPath(old, GLOBAL)).toBe(true);
      expect(mayOpenAdminPath(old, TIERS.moderator)).toBe(false);
    }
  });

  it('refuses what a tier cannot open, below the page too, and an unknown path', () => {
    expect(mayOpenAdminPath('/admin/people', TIERS.moderator)).toBe(false);
    expect(mayOpenAdminPath('/admin/people/abc', TIERS.moderator)).toBe(false);
    expect(mayOpenAdminPath('/admin/people/abc', GLOBAL)).toBe(true);
    expect(mayOpenAdminPath('/admin/users', TIERS.moderator)).toBe(false);
    expect(mayOpenAdminPath('/admin/users', GLOBAL)).toBe(true);
    expect(mayOpenAdminPath('/admin/users/', GLOBAL)).toBe(true);
    expect(mayOpenAdminPath('/admin/users/', TIERS.moderator)).toBe(false);
    expect(mayOpenAdminPath('/admin/carte/abc', TIERS.moderator)).toBe(false);
    expect(mayOpenAdminPath('/admin/carte/abc', TIERS.superAdmin)).toBe(true);
    expect(mayOpenAdminPath('/admin/users-and-more', GLOBAL)).toBe(false);
    expect(mayOpenAdminPath('/admin/nope', GLOBAL)).toBe(false);
  });

  it('opens the hub to anyone the layout admitted', () => {
    expect(mayOpenAdminPath('/admin', NONE)).toBe(true);
  });

  it('draws no empty group', () => {
    for (const tiers of Object.values(TIERS)) {
      for (const g of adminHubGroups(tiers)) expect(g.rows.length).toBeGreaterThan(0);
    }
  });

  it('builds Admin > Group > Page with every crumb a link, and one more below the carte', () => {
    const trail = adminTrail('/admin/moderation', 'Admin')!;
    expect(trail.map((c) => c.href)).toEqual(['/admin', '/admin#group-todo', '/admin/moderation']);
    expect(adminTrail('/admin/carte/42', 'Admin')).toHaveLength(4);
    expect(adminTrail('/admin', 'Admin')).toBeUndefined();
  });
});

describe('every row is homogeneous (owner, 2026-12-06)', () => {
  const rowsIn = (locale: 'fr' | 'en') => {
    setLocale(locale, { reload: false });
    return adminHubGroups(GLOBAL).flatMap((g) => g.rows.map((r) => ({ g: g.label, ...r })));
  };
  afterEach(() => setLocale('fr', { reload: false }));

  for (const locale of ['fr', 'en'] as const) {
    it(`${locale}: every group, title and subtitle is a real sentence, with no final period`, () => {
      const groups = adminHubGroups(GLOBAL);
      setLocale(locale, { reload: false });
      for (const g of adminHubGroups(GLOBAL)) expect(g.label.trim(), g.key).not.toBe('');
      expect(groups.length).toBeGreaterThan(0);
      for (const r of rowsIn(locale)) {
        expect(r.label.trim(), `${r.key} title`).not.toBe('');
        expect(r.summary?.trim(), `${r.key} subtitle`).toBeTruthy();
        // A missing message renders as its own key: snake_case with no space.
        expect(r.label, `${r.key} title`).toMatch(/[ A-Za-zÀ-ÿ]/);
        expect(r.label, `${r.key} title is a key`).not.toMatch(/^[a-z]+(_[a-z0-9]+)+$/);
        expect(r.summary, `${r.key} subtitle is a key`).not.toMatch(/^[a-z]+(_[a-z0-9]+)+$/);
        expect(r.summary, `${r.key} subtitle ends with a period`).not.toMatch(/[.]$/);
        expect(r.summary, `${r.key} subtitle is a raw ampersand title`).not.toMatch(/ & /);
        expect(r.label, `${r.key} title has a raw ampersand`).not.toMatch(/ & /);
      }
    });
  }

  it('the two locales say different things (a missing translation would repeat the other)', () => {
    const fr = rowsIn('fr');
    const en = rowsIn('en');
    for (const [i, row] of fr.entries()) {
      expect(en[i].summary, `${row.key} subtitle`).not.toBe(row.summary);
    }
  });

  it.each(['fr', 'en'] as const)('keeps jargon out of the %s titles and subtitles', (locale) => {
    for (const r of rowsIn(locale)) {
      const text = `${r.label} ${r.summary}`;
      expect(text, r.key).not.toMatch(/websocket|redis|adminer|legacy/i);
    }
  });
});

describe('the queue badges (owner, 2026-11-18)', () => {
  const rows = (t: AdminTiers, pending: Record<string, number>) =>
    adminHubGroups(t, pending).flatMap((g) => g.rows);

  it("draws each queue's server count on its own row, spoken, and nothing at zero", () => {
    const all = rows(GLOBAL, {
      agenda: 2,
      moderation: 0,
      'profile-corrections': 1,
      'alumni-duplicates': 3,
    });
    const by = (key: string) => all.find((r) => r.key === key)!;
    expect(by('agenda').badge).toBe(2);
    expect(by('agenda').badgeLabel).toBeTruthy();
    expect(by('profile-corrections').badge).toBe(1);
    expect(by('alumni-duplicates').badge).toBe(3);
    expect(by('moderation').badge).toBeUndefined();
    expect(by('people').badge).toBeUndefined();
  });

  it('a count for a row the tier does not list draws nowhere', () => {
    const moderator = rows({ ...NONE, isModerator: true }, { 'profile-corrections': 5 });
    expect(moderator.some((r) => r.badge)).toBe(false);
  });
});

describe('tab query', () => {
  const TABS = ['a', 'b', 'c'] as const;
  it('falls back on anything unknown', () => {
    expect(parseTab('b', TABS, 'a')).toBe('b');
    expect(parseTab('zzz', TABS, 'a')).toBe('a');
    expect(parseTab(null, TABS, 'a')).toBe('a');
  });
  it('keeps the bare path for the default and the other parameters otherwise', () => {
    const url = new URL('https://x.test/admin/moderation?q=1#top');
    expect(tabUrl(url, 'b', 'a')).toBe('/admin/moderation?q=1&tab=b#top');
    expect(tabUrl(new URL('https://x.test/admin/moderation?tab=b'), 'a', 'a')).toBe(
      '/admin/moderation'
    );
  });
});
