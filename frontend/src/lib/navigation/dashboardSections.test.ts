import { describe, expect, it } from 'vitest';
import type { Association } from '$lib/associations/api';
import { dashboardHubGroups, type DashboardFacts } from './dashboardSections';

const org = (over: Partial<Association>): Association =>
  ({
    id: over.slug ?? 'x',
    name: over.slug ?? 'x',
    slug: 'x',
    logoUrl: null,
    type: 'association',
    isAdmin: true,
    archived: false,
    role: 'Membre',
    ...over,
  }) as Association;

function groups(memberships: Association[], over: Partial<DashboardFacts> = {}) {
  const facts = {
    userId: 'u',
    displayName: null,
    mayOpenAdmin: false,
    adminPending: 0,
    bureauLiveChatPending: 0,
    adminScope: { title: () => 'Admin' },
    isReviewer: false,
    memberships,
    canaquizAvailable: false,
    probesSettled: true,
    ...over,
  } as unknown as DashboardFacts;
  return dashboardHubGroups(facts, { signOut: () => {} });
}

const rowsOf = (memberships: Association[], key: string) =>
  groups(memberships).find((g) => g.key === key)?.rows;

describe('dashboard managed groups', () => {
  it('gives each kind its own group, in the order associations, lists, institutions', () => {
    const keys = groups([
      org({ slug: 'ecole', type: 'institution' }),
      org({ slug: 'bde' }),
      org({ slug: 'liste', type: 'list', promo: 2026 }),
    ]).map((g) => g.key);
    expect(keys.filter((k) => k.startsWith('managed'))).toEqual([
      'managed',
      'managedLists',
      'managedInstitutions',
    ]);
  });

  it('never mixes kinds: "managed" holds associations only, empty groups are dropped', () => {
    const all = [
      org({ slug: 'ecole', type: 'institution' }),
      org({ slug: 'bde' }),
      org({ slug: 'liste', type: 'list' }),
    ];
    expect(rowsOf(all, 'managed')?.map((r) => r.key)).toEqual(['managed-bde']);
    expect(rowsOf(all, 'managedLists')?.map((r) => r.key)).toEqual(['managed-liste']);
    expect(rowsOf(all, 'managedInstitutions')?.map((r) => r.key)).toEqual(['managed-ecole']);
    const only = groups([org({ slug: 'bde' })]).map((g) => g.key);
    expect(only).not.toContain('managedLists');
    expect(only).not.toContain('managedInstitutions');
  });

  it('carries the logo of an organisation, falling back to its kind glyph', () => {
    const rows = rowsOf(
      [org({ slug: 'a', logoUrl: '/api/media/public/1' }), org({ slug: 'b', logoUrl: null })],
      'managed'
    );
    const [a, b] = rows ?? [];
    expect(a.logo?.logoUrl).toBe('/api/media/public/1');
    expect(b.logo?.logoUrl).toBeNull();
    expect(b.icon).toBeDefined();
  });

  it('omits non-managed and archived rows, and the group when nothing is left', () => {
    expect(
      rowsOf([org({ isAdmin: false }), org({ slug: 'old', archived: true })], 'managed')
    ).toBeUndefined();
  });
});

describe('the Administration row badge (owner, 2026-11-18)', () => {
  const adminRow = (over: Partial<DashboardFacts>) =>
    groups([], {
      mayOpenAdmin: true,
      adminScope: { title: () => 'Admin', description: () => '' },
      ...over,
    })
      .flatMap((g) => g.rows)
      .find((r) => r.key === 'admin');

  it('carries the sum of the queues the reader can act on, spoken', () => {
    const row = adminRow({ adminPending: 4 });
    expect(row?.badge).toBe(4);
    expect(row?.badgeLabel).toBeTruthy();
  });

  it('draws nothing when nothing waits', () => {
    expect(adminRow({ adminPending: 0 })?.badge).toBeUndefined();
  });
});

describe('the bureau live reports entry', () => {
  const entry = (over: Partial<DashboardFacts>) =>
    groups([], over)
      .flatMap((g) => g.rows)
      .find((r) => r.key === 'bureauLiveReports');

  it('is absent for a reader with nothing waiting (a non-holder, or a holder with no report)', () => {
    expect(entry({ bureauLiveChatPending: 0 })).toBeUndefined();
  });

  it('is a link to the screen, badged with the pending count, once a report waits', () => {
    const row = entry({ bureauLiveChatPending: 3 });
    expect(row?.href).toBe('/live-reports');
    expect(row?.badge).toBe(3);
  });

  it('leaves a content moderator' + 's Administration row as it was', () => {
    const admin = groups([], {
      mayOpenAdmin: true,
      adminPending: 2,
      adminScope: { title: () => 'Admin', description: () => '' } as never,
    })
      .flatMap((g) => g.rows)
      .find((r) => r.key === 'admin');
    expect(admin?.badge).toBe(2);
    expect(
      entry({
        mayOpenAdmin: true,
        adminScope: { title: () => 'Admin', description: () => '' } as never,
      })
    ).toBeUndefined();
  });
});

describe('the Menu grid (owner, 2026-12-09)', () => {
  it('draws two headed tile groups, campus life then services, in the owner order', () => {
    const gs = groups([]);
    const tiles = gs.filter((g) => g.layout === 'grid');
    expect(tiles.map((g) => g.key)).toEqual(['campus', 'services']);
    expect(tiles.every((g) => g.heading)).toBe(true);
    expect(tiles[0].rows.map((r) => r.key)).toEqual([
      'calendar',
      'associations',
      'lists',
      'institutions',
      'directory',
    ]);
    expect(tiles[1].rows.map((r) => r.key)).toEqual(['shop', 'forms', 'bookings', 'games']);
  });

  it('draws the managed groups and CanaQuiz from the facts alone, before every probe settled', () => {
    const facts = { probesSettled: false, menuFactsKnown: true, canaquizAvailable: true };
    const g = groups([org({ slug: 'bde' })], facts);
    expect(g.map((x) => x.key)).toContain('managed');
    expect(g.find((x) => x.key === 'services')!.rows.map((r) => r.key)).toContain('canaquiz');
    expect(g.map((x) => x.key)).not.toContain('admin');
  });

  it('shows CanaQuiz in Services, beside Games, only when the server switch is on and probed', () => {
    const services = (over: Partial<DashboardFacts>) =>
      groups([], over)
        .find((g) => g.key === 'services')!
        .rows.map((r) => r.key);
    expect(services({ canaquizAvailable: false })).not.toContain('canaquiz');
    expect(services({ canaquizAvailable: true, probesSettled: false })).not.toContain('canaquiz');
    const on = groups([], { canaquizAvailable: true }).find((g) => g.key === 'services')!;
    expect(on.rows.map((r) => r.key)).toEqual(['shop', 'forms', 'bookings', 'games', 'canaquiz']);
    expect(on.rows.at(-1)?.href).toBe('/canaquiz');
  });

  it('shows the referents space in Services only to a seat holder, once probed', () => {
    const services = (over: Partial<DashboardFacts>) =>
      groups([], over)
        .find((g) => g.key === 'services')!
        .rows.map((r) => r.key);
    expect(services({})).not.toContain('referents');
    expect(services({ referentSeat: false })).not.toContain('referents');
    expect(services({ referentSeat: true, probesSettled: false })).not.toContain('referents');
    const on = groups([], { referentSeat: true }).find((g) => g.key === 'services')!;
    expect(on.rows.find((r) => r.key === 'referents')?.href).toBe('/vss/referents');
  });

  it('shows the Calendrier row in Campus only once the person switched the section on', () => {
    const campus = (over: Partial<DashboardFacts>) =>
      groups([], over)
        .find((g) => g.key === 'campus')!
        .rows.map((r) => r.key);
    expect(campus({})).not.toContain('timetable');
    expect(campus({ timetableEnabled: false })).not.toContain('timetable');
    expect(campus({ timetableEnabled: true })).toContain('timetable');
    const row = groups([], { timetableEnabled: true })
      .find((g) => g.key === 'campus')!
      .rows.find((r) => r.key === 'timetable')!;
    expect(row.href).toBe('/timetable');
  });

  it('keeps identity, managed, admin, review and account as rows, and Notifications is gone', () => {
    const gs = groups([org({ slug: 'bde' })], {
      mayOpenAdmin: true,
      isReviewer: true,
      adminScope: { title: () => 'Admin', description: () => '' },
    });
    for (const g of gs.filter((x) => x.layout === 'list')) {
      expect(['identity', 'managed', 'admin', 'review', 'account']).toContain(g.key);
    }
    expect(gs.flatMap((g) => g.rows).map((r) => r.key)).not.toContain('notifications');
  });

  it('every tile is a link with a glyph', () => {
    for (const g of groups([]).filter((x) => x.layout === 'grid')) {
      for (const r of g.rows) {
        expect(r.href).toBeTruthy();
        expect(r.icon).toBeDefined();
      }
    }
  });
});

describe('dashboard desktop app line', () => {
  const accountKeys = (over: Partial<DashboardFacts>) =>
    groups([], over)
      .find((g) => g.key === 'account')
      ?.rows.map((r) => r.key);

  it('is absent unless the web offer is on (flag, wide, computer)', () => {
    expect(accountKeys({})).not.toContain('desktopApp');
    expect(accountKeys({ desktopAppOffer: false })).not.toContain('desktopApp');
  });

  it('sits between settings and sign-out when offered, and leads to the settings block', () => {
    expect(accountKeys({ desktopAppOffer: true })).toEqual(['settings', 'desktopApp', 'sign-out']);
    const row = groups([], { desktopAppOffer: true })
      .find((g) => g.key === 'account')
      ?.rows.find((r) => r.key === 'desktopApp');
    expect(row?.href).toBe('/settings/about');
  });
});
