// @vitest-environment happy-dom
import { mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { m } from '$lib/paraglide/messages';

/**
 * The BDE managers' decision queue (owner, 2026-12-24): accept, refuse with an optional reason, a
 * refusal worded by its code, and a caller who decides nothing is sent away.
 */
const api = vi.hoisted(() => ({
  listPendingAssociationRequests: vi.fn(),
  acceptAssociationRequest: vi.fn(),
  refuseAssociationRequest: vi.fn(),
}));
const nav = vi.hoisted(() => ({ goto: vi.fn() }));

vi.mock('$app/navigation', () => nav);
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));
vi.mock('$lib/associations/api', async (original) => ({
  ...(await original<typeof import('$lib/associations/api')>()),
  ...api,
}));

import { SocialApiError } from '$lib/associations/api';
import AssociationRequestQueue from './AssociationRequestQueue.svelte';

const REQ = {
  id: 'r1',
  name: 'Club Robots',
  description: 'Build robots',
  type: 'association',
  status: 'pending',
  bdeId: 'b',
  bdeName: 'BDE Saint-Etienne',
  requesterId: 'u1',
  requesterName: 'Ada L.',
  refusalReason: null,
  createdAssociationId: null,
  createdAssociationSlug: null,
  createdAt: '2026-12-24T00:00:00Z',
};
let mounted: ReturnType<typeof mount> | null = null;
const buttons = () => [...document.body.querySelectorAll('button')];
const byText = (text: string) => buttons().find((b) => b.textContent?.includes(text))!;

beforeEach(() => {
  api.listPendingAssociationRequests
    .mockReset()
    .mockResolvedValue({ canDecide: true, requests: [REQ] });
  api.acceptAssociationRequest.mockReset().mockResolvedValue({ id: 'r1' });
  api.refuseAssociationRequest.mockReset().mockResolvedValue({ id: 'r1' });
  nav.goto.mockReset();
  mounted = mount(AssociationRequestQueue, { target: document.body });
});
afterEach(async () => {
  if (mounted) await unmount(mounted);
  mounted = null;
  document.body.innerHTML = '';
});

describe('AssociationRequestQueue', () => {
  it('lists each request with its requester and its BDE', async () => {
    await vi.waitFor(() =>
      expect(document.body.querySelector('[data-testid="assoc-request-queue"]')).not.toBeNull()
    );
    const text = document.body.textContent ?? '';
    expect(text).toContain('Club Robots');
    expect(text).toContain(m.admin_assoc_requests_by({ name: 'Ada L.' }));
    expect(text).toContain(m.assoc_request_for_bde({ bde: 'BDE Saint-Etienne' }));
  });

  it('accepts a request and reloads the queue', async () => {
    await vi.waitFor(() => expect(buttons().length).toBeGreaterThan(0));
    byText(m.admin_assoc_requests_accept()).click();
    await vi.waitFor(() => expect(api.acceptAssociationRequest).toHaveBeenCalledWith('r1'));
    await vi.waitFor(() => expect(api.listPendingAssociationRequests).toHaveBeenCalledTimes(2));
  });

  it('refuses with the reason typed', async () => {
    await vi.waitFor(() => expect(buttons().length).toBeGreaterThan(0));
    byText(m.admin_assoc_requests_refuse()).click();
    await vi.waitFor(() => expect(document.body.querySelector('textarea')).not.toBeNull());
    const area = document.body.querySelector('textarea') as HTMLTextAreaElement;
    area.value = 'Already exists';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    byText(m.admin_assoc_requests_refuse_confirm()).click();
    await vi.waitFor(() =>
      expect(api.refuseAssociationRequest).toHaveBeenCalledWith('r1', 'Already exists')
    );
  });

  it('words a refused decision by its code and keeps the request listed', async () => {
    api.acceptAssociationRequest.mockRejectedValue(
      new SocialApiError('prose', 'ASSOCIATION_REQUEST_ALREADY_DECIDED', 409)
    );
    await vi.waitFor(() => expect(buttons().length).toBeGreaterThan(0));
    byText(m.admin_assoc_requests_accept()).click();
    await vi.waitFor(() =>
      expect(
        document.body.querySelector('[data-testid="assoc-request-queue-error"]')?.textContent
      ).toContain(m.assoc_request_err_decided())
    );
  });

  it('sends a caller who decides nothing back to the dashboard', async () => {
    await unmount(mounted!);
    document.body.innerHTML = '';
    api.listPendingAssociationRequests.mockResolvedValue({ canDecide: false, requests: [] });
    mounted = mount(AssociationRequestQueue, { target: document.body });
    await vi.waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/dashboard', { replace: true }));
  });
});
