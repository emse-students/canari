import { describe, it, expect } from 'vitest';
import {
  parsePlatformSection,
  platformChildRows,
  platformHubGroups,
  platformSectionHref,
  platformSubCrumbs,
} from './platformSections';
import { adminTrail, mayOpenAdminPath } from './adminSections';
import type { PlatformConfig } from './platformConfig';
import { m } from '$lib/paraglide/messages';
import { lydiaCredentialsState } from './lydiaCredentialsState.svelte';

const TIERS = {
  isGlobalAdmin: true,
  isSuperAdmin: true,
  isModerator: true,
  isEventValidator: true,
};
const BDE = { ...TIERS, isGlobalAdmin: false };

describe('platform sections', () => {
  it('the hub lists every top-level section once, grouped, and never a sub-section', () => {
    const keys = platformHubGroups(null).flatMap((g) => g.rows.map((r) => r.key));
    expect(keys).toEqual([
      'maintenance',
      'payments',
      'features',
      'data',
      'announcement',
      'schemes',
      'journal',
    ]);
  });

  it('every hub row links to the route of its own key', () => {
    for (const row of platformHubGroups(null).flatMap((g) => g.rows)) {
      expect(row.href).toBe(platformSectionHref(row.key as 'journal'));
    }
  });

  it('Paiements is a small hub of the provider, the contract and the credentials', () => {
    expect(platformChildRows('payments', null).map((r) => r.key)).toEqual([
      'payments/provider',
      'payments/contract',
      'payments/credentials',
    ]);
  });

  it('the credentials row says how many keys are refused, else that all is checked', () => {
    const credentials = () =>
      platformChildRows('payments', null).find((r) => r.key === 'payments/credentials')!.summary;
    expect(credentials()).toBe(m.admin_platform_section_credentials_desc());
    const key = (result: 'ok' | 'refused') => ({ lastCheckResult: result, set: true });
    lydiaCredentialsState.overview = {
      environment: 'production',
      provider: { public: key('ok'), private: key('ok') },
      businesses: [key('refused'), key('ok')],
    } as never;
    expect(credentials()).toBe(m.admin_platform_state_credentials_refused({ count: 1 }));
    lydiaCredentialsState.overview = {
      environment: 'production',
      provider: { public: key('ok'), private: key('ok') },
      businesses: [key('ok')],
    } as never;
    expect(credentials()).toBe(m.admin_platform_state_credentials_ok());
    lydiaCredentialsState.overview = null;
  });

  it('parses a typed segment, and refuses an unknown or empty one', () => {
    expect(parsePlatformSection('features')).toBe('features');
    expect(parsePlatformSection('payments/provider/')).toBe('payments/provider');
    expect(parsePlatformSection('archive')).toBeUndefined();
    expect(parsePlatformSection('')).toBeUndefined();
    expect(parsePlatformSection(undefined)).toBeUndefined();
  });

  it('the hub line is the loaded state, and a description before the load', () => {
    const config = {
      maintenanceEnabled: true,
      paymentProvider: 'disabled',
      callsMode: 'off',
      groupCallsMode: 'off',
      livesMode: 'on',
      liveReplaysMode: 'on',
      mailMode: 'on',
      mediaMaxMb: 200,
      minClientVersion: '1.2.7',
    } as PlatformConfig;
    const rows = new Map(
      platformHubGroups(config)
        .flatMap((g) => g.rows)
        .map((r) => [r.key, r])
    );
    expect(rows.get('maintenance')!.summary).toContain('Maintenance');
    expect(rows.get('features')!.summary).toContain('2');
    expect(rows.get('data')!.summary).toContain('200');
    const before = new Map(
      platformHubGroups(null)
        .flatMap((g) => g.rows)
        .map((r) => [r.key, r])
    );
    expect(before.get('features')!.summary).not.toContain('2');
  });

  it('the trail of a sub-section goes through its parent', () => {
    expect(platformSubCrumbs('/admin/platform/payments/contract').map((c) => c.href)).toEqual([
      '/admin/platform/payments',
      '/admin/platform/payments/contract',
    ]);
    expect(platformSubCrumbs('/admin/platform')).toEqual([]);
    const trail = adminTrail('/admin/platform/data', 'Admin')!;
    expect(trail.at(-1)!.href).toBe('/admin/platform/data');
    expect(trail).toHaveLength(4);
  });

  it('only a platform administrator may open any section path', () => {
    expect(mayOpenAdminPath('/admin/platform/features', TIERS)).toBe(true);
    expect(mayOpenAdminPath('/admin/platform/payments/provider', TIERS)).toBe(true);
    expect(mayOpenAdminPath('/admin/platform/features', BDE)).toBe(false);
  });
});
