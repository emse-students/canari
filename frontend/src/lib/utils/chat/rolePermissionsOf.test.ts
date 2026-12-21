import { describe, it, expect } from 'vitest';
import { rolePermissionsOf } from './rolePermissionsOf';

describe('rolePermissionsOf', () => {
  it('maps every role to its own list with no request of its own', () => {
    expect(
      rolePermissionsOf([
        { id: 'r1', permissions: ['a', 'b'] },
        { id: 'r2', permissions: [] },
      ])
    ).toEqual({ r1: ['a', 'b'], r2: [] });
  });

  it('refuses a role without a list rather than drawing it as granting nothing', () => {
    expect(() => rolePermissionsOf([{ id: 'r1' }])).toThrow(/permission list/);
  });
});

describe('the community admin panel reads the roles in ONE request', () => {
  it('asks no per-role permission route: the workspace read carries them', async () => {
    const { readFileSync } = await import('node:fs');
    const panel = readFileSync(
      new URL('../../components/sidebar/SidebarCommunityAdminPanel.svelte', import.meta.url),
      'utf8'
    );
    const service = readFileSync(
      new URL('../../services/ChannelService.ts', import.meta.url),
      'utf8'
    );
    const read = readFileSync(new URL('./communityRolesRead.ts', import.meta.url), 'utf8');
    expect(panel).toContain('readCommunityRoles(');
    expect(read).toContain('rolePermissionsOf(');
    expect(panel).not.toMatch(/getRolePermissions|roles\/.*\/permissions/);
    expect(service).not.toContain('getRolePermissions');
  });
});
