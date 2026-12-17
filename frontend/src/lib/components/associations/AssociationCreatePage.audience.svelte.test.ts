// @vitest-environment happy-dom
import { mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { audienceLine } from '$lib/associations/audienceText';

/** The creation form says who will see the entity: its BDE's audience, read from the server. */
const api = vi.hoisted(() => ({
  getAssociationAudiences: vi.fn(),
  listMyAssociations: vi.fn(),
  listAssociations: vi.fn(),
  listDependencies: vi.fn(),
}));
const user = vi.hoisted(() => ({ admin: false }));

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));
vi.mock('$lib/associations/api', async (original) => ({
  ...(await original<typeof import('$lib/associations/api')>()),
  ...api,
}));
vi.mock('$lib/stores/user', async (original) => ({
  ...(await original<typeof import('$lib/stores/user')>()),
  isGlobalAdmin: () => user.admin,
  fetchMyProfile: async () => ({ campus: 'gardanne' }),
}));

import AssociationCreatePage from './AssociationCreatePage.svelte';

const WHOLE = [{ formation: null, campus: 'saint-etienne' }] as const;
const BDE = {
  id: 'bde',
  name: 'BDE',
  type: 'association',
  isBDE: true,
  permissions: ~0,
  parentAssociationId: null,
};
let mounted: ReturnType<typeof mount> | null = null;
const render = (kind: 'association' | 'list') => {
  mounted = mount(AssociationCreatePage, { target: document.body, props: { kind } });
  return { container: document.body };
};
const shown = (c: HTMLElement) => c.querySelector('[data-create-audience] p')?.textContent;

beforeEach(() => {
  user.admin = false;
  api.listAssociations.mockResolvedValue([]);
  api.listDependencies.mockResolvedValue([]);
  api.listMyAssociations.mockResolvedValue([BDE]);
  api.getAssociationAudiences.mockReset().mockResolvedValue([...WHOLE]);
});
afterEach(async () => {
  if (mounted) await unmount(mounted);
  mounted = null;
  document.body.innerHTML = '';
});

describe('AssociationCreatePage - who will see it', () => {
  it("shows the creator's BDE audience for a list", async () => {
    const { container } = render('list');
    await vi.waitFor(() => expect(shown(container)).toBe(audienceLine(WHOLE)));
    expect(api.getAssociationAudiences).toHaveBeenCalledExactlyOnceWith('bde');
  });

  it("shows an admin naming no BDE their own campus, which is the server's default", async () => {
    user.admin = true;
    const { container } = render('association');
    await vi.waitFor(() =>
      expect(shown(container)).toBe(audienceLine([{ formation: null, campus: 'gardanne' }]))
    );
    expect(api.getAssociationAudiences).not.toHaveBeenCalled();
  });

  it('shows only the creator campus of a BDE reaching two, as the server hands it down', async () => {
    const gardanne = { formation: 'ICM', campus: 'gardanne' } as const;
    api.getAssociationAudiences.mockResolvedValue([...WHOLE, gardanne]);
    const { container } = render('list');
    await vi.waitFor(() => expect(shown(container)).toBe(audienceLine([gardanne])));
  });

  it('claims nothing when the read fails', async () => {
    api.getAssociationAudiences.mockRejectedValue(new Error('offline'));
    const { container } = render('list');
    await vi.waitFor(() => expect(api.getAssociationAudiences).toHaveBeenCalled());
    expect(container.querySelector('[data-create-audience]')).toBeNull();
  });
});
