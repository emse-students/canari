// @vitest-environment happy-dom
/**
 * "AJOUTE-TOI A L'ASSOCIATION" (owner, 2026-12-24): a platform admin who is no member acts inside an
 * association only once seated, so the banner seats THEM with the kind's admin preset and tells the
 * page to read its rights again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const addMember = vi.fn();
const updateMemberRole = vi.fn();
vi.mock('$lib/associations/api', async (importOriginal) => ({
  // The real module keeps `SocialApiError`: the refusal text reads the typed error class.
  ...(await importOriginal<typeof import('$lib/associations/api')>()),
  addMember: (...a: unknown[]) => addMember(...a),
  updateMemberRole: (...a: unknown[]) => updateMemberRole(...a),
}));
vi.mock('$lib/associations/editSections', () => ({ adminPresetFor: () => 42 }));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => 'admin-1' }));
vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), w: vi.fn(), e: vi.fn() } }));

import { m } from '$lib/paraglide/messages';
import AdminSeatBanner from './AdminSeatBanner.svelte';

let host: HTMLElement;
let app: ReturnType<typeof mount> | undefined;

function draw(
  type: 'association' | 'list',
  onSeated: () => void,
  ownPermissions: number | null = null
) {
  app = mount(AdminSeatBanner, {
    target: host,
    props: { asso: { id: 'a1', type }, onSeated, ownPermissions },
  });
  flushSync();
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('AdminSeatBanner', () => {
  beforeEach(() => {
    addMember.mockReset();
    updateMemberRole.mockReset();
    host = document.createElement('div');
    document.body.appendChild(host);
  });
  afterEach(() => {
    if (app) unmount(app);
    app = undefined;
    host.remove();
  });

  it('seats the caller with the kind preset, then tells the page to read its rights again', async () => {
    addMember.mockResolvedValue(undefined);
    const onSeated = vi.fn();
    draw('association', onSeated);
    host.querySelector('button')!.click();
    await settle();
    expect(addMember).toHaveBeenCalledWith('a1', 'admin-1', m.asso_members_role_member(), 42);
    expect(onSeated).toHaveBeenCalledTimes(1);
  });

  it('RAISES the own row of an admin who is a member without the right, never adds a second one', async () => {
    updateMemberRole.mockResolvedValue(undefined);
    const onSeated = vi.fn();
    draw('association', onSeated, 1);
    host.querySelector('button')!.click();
    await settle();
    expect(addMember).not.toHaveBeenCalled();
    expect(updateMemberRole).toHaveBeenCalledWith('a1', 'admin-1', undefined, 1 | 42);
    expect(onSeated).toHaveBeenCalledTimes(1);
  });

  it('says so when the seat is refused, and does not reload', async () => {
    addMember.mockRejectedValue(new Error('refused'));
    const onSeated = vi.fn();
    draw('list', onSeated);
    host.querySelector('button')!.click();
    await settle();
    flushSync();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(onSeated).not.toHaveBeenCalled();
  });
});
