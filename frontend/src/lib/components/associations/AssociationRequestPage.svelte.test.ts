// @vitest-environment happy-dom
import { mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { m } from '$lib/paraglide/messages';

/**
 * The student's request form (owner, 2026-12-24): the BDE governing their space is the default, a
 * request goes out with the chosen kind, a refusal reads as a sentence by its code, and the form is
 * replaced by the reason when nobody can validate or no place is left.
 */
const api = vi.hoisted(() => ({
  getAssociationRequestOptions: vi.fn(),
  listMyAssociationRequests: vi.fn(),
  fileAssociationRequest: vi.fn(),
  withdrawAssociationRequest: vi.fn(),
}));

const logo = vi.hoisted(() => ({
  uploadRequestLogo: vi.fn(),
  /** The props the page gave the cropper: the stub below hands them to the test. */
  cropper: { onExport: null as null | ((blob: Blob) => void) },
}));
vi.mock('$lib/associations/requestLogo', () => ({ uploadRequestLogo: logo.uploadRequestLogo }));
vi.mock('$lib/components/associations/SquareImageCropper.svelte', () => ({
  default: (_anchor: unknown, props: { onExport: (blob: Blob) => void }) => {
    logo.cropper.onExport = props.onExport;
  },
}));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: vi.fn() }));
vi.mock('$lib/associations/api', async (original) => ({
  ...(await original<typeof import('$lib/associations/api')>()),
  ...api,
}));

import { SocialApiError } from '$lib/associations/api';
import AssociationRequestPage from './AssociationRequestPage.svelte';

const BDE = { id: 'bde-1', name: 'BDE Saint-Etienne', slug: 'bde-se' };
let mounted: ReturnType<typeof mount> | null = null;
const render = () => {
  mounted = mount(AssociationRequestPage, { target: document.body });
};
const field = (label: string) =>
  [...document.body.querySelectorAll('label')].find((l) => l.textContent?.includes(label));
const typeName = async (value: string) => {
  const input = document.body.querySelector('input') as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const submitButton = () =>
  document.body.querySelector('button[type="submit"]') as HTMLButtonElement;

beforeEach(() => {
  api.getAssociationRequestOptions
    .mockReset()
    .mockResolvedValue({ bdes: [BDE], pending: 0, limit: 3 });
  api.listMyAssociationRequests.mockReset().mockResolvedValue([]);
  logo.uploadRequestLogo.mockReset().mockResolvedValue('/api/media/public/logo-1');
  logo.cropper.onExport = null;
  api.fileAssociationRequest.mockReset().mockResolvedValue({ id: 'r1' });
  api.withdrawAssociationRequest.mockReset().mockResolvedValue({ id: 'r1' });
});
afterEach(async () => {
  if (mounted) await unmount(mounted);
  mounted = null;
  document.body.innerHTML = '';
});

describe('AssociationRequestPage', () => {
  it('files a request on the only BDE governing the reader, kind and name as typed', async () => {
    render();
    await vi.waitFor(() => expect(submitButton()).not.toBeNull());
    expect(field(m.assoc_request_bde_label())).toBeUndefined();
    await typeName('  Club Robots ');
    await vi.waitFor(() => expect(submitButton().disabled).toBe(false));
    [...document.body.querySelectorAll('button')]
      .find((b) => b.textContent?.includes(m.assoc_request_kind_list()))!
      .click();
    submitButton().click();
    await vi.waitFor(() =>
      expect(api.fileAssociationRequest).toHaveBeenCalledWith({
        name: 'Club Robots',
        description: undefined,
        type: 'list',
        bdeId: 'bde-1',
      })
    );
  });

  const buttonLabelled = (label: string) =>
    [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes(label));

  it('uploads the cropped logo BEFORE the request exists and files its own-media address with it', async () => {
    render();
    await vi.waitFor(() => expect(submitButton()).not.toBeNull());
    await typeName('Club Robots');
    buttonLabelled(m.asso_edit_logo_change())!.click();
    await vi.waitFor(() => expect(logo.cropper.onExport).not.toBeNull());
    const blob = new Blob(['x'], { type: 'image/jpeg' });
    logo.cropper.onExport!(blob);
    await vi.waitFor(() => expect(logo.uploadRequestLogo).toHaveBeenCalledWith(blob));
    await vi.waitFor(() => expect(buttonLabelled(m.asso_edit_logo_remove())).toBeDefined());
    await vi.waitFor(() => expect(submitButton().disabled).toBe(false));
    submitButton().click();
    await vi.waitFor(() =>
      expect(api.fileAssociationRequest).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Club Robots', logoUrl: '/api/media/public/logo-1' })
      )
    );
  });

  it('files no logoUrl key at all when none was chosen, or when the chosen one was removed', async () => {
    render();
    await vi.waitFor(() => expect(submitButton()).not.toBeNull());
    await typeName('Club');
    buttonLabelled(m.asso_edit_logo_change())!.click();
    await vi.waitFor(() => expect(logo.cropper.onExport).not.toBeNull());
    logo.cropper.onExport!(new Blob(['x']));
    await vi.waitFor(() => expect(buttonLabelled(m.asso_edit_logo_remove())).toBeDefined());
    buttonLabelled(m.asso_edit_logo_remove())!.click();
    await vi.waitFor(() => expect(buttonLabelled(m.asso_edit_logo_remove())).toBeUndefined());
    submitButton().click();
    await vi.waitFor(() => expect(api.fileAssociationRequest).toHaveBeenCalled());
    expect(api.fileAssociationRequest.mock.calls[0][0]).not.toHaveProperty('logoUrl');
  });

  it('says a failed logo upload in the form and keeps the request fileable without it', async () => {
    logo.uploadRequestLogo.mockRejectedValue(new Error('network'));
    render();
    await vi.waitFor(() => expect(submitButton()).not.toBeNull());
    await typeName('Club');
    buttonLabelled(m.asso_edit_logo_change())!.click();
    await vi.waitFor(() => expect(logo.cropper.onExport).not.toBeNull());
    logo.cropper.onExport!(new Blob(['x']));
    await vi.waitFor(() =>
      expect(document.body.querySelector('[data-testid="assoc-request-logo-error"]')).not.toBeNull()
    );
    await vi.waitFor(() => expect(submitButton().disabled).toBe(false));
  });

  it('cannot be submitted without a name', async () => {
    render();
    await vi.waitFor(() => expect(submitButton()).not.toBeNull());
    expect(submitButton().disabled).toBe(true);
    expect(api.fileAssociationRequest).not.toHaveBeenCalled();
  });

  it('words a refusal by its code, never by the server prose', async () => {
    api.fileAssociationRequest.mockRejectedValue(
      new SocialApiError('some english prose', 'ASSOCIATION_REQUEST_DUPLICATE_PENDING', 409)
    );
    render();
    await vi.waitFor(() => expect(submitButton()).not.toBeNull());
    await typeName('Club');
    await vi.waitFor(() => expect(submitButton().disabled).toBe(false));
    submitButton().click();
    await vi.waitFor(() =>
      expect(document.body.querySelector('[data-testid="assoc-request-error"]')?.textContent).toBe(
        m.assoc_request_err_duplicate()
      )
    );
  });

  it('says so, with no form, when no BDE governs the reader', async () => {
    api.getAssociationRequestOptions.mockResolvedValue({ bdes: [], pending: 0, limit: 3 });
    render();
    await vi.waitFor(() =>
      expect(document.body.querySelector('[data-testid="assoc-request-no-bde"]')).not.toBeNull()
    );
    expect(submitButton()).toBeNull();
  });

  it('says so, with no form, when the pending places are used', async () => {
    api.getAssociationRequestOptions.mockResolvedValue({ bdes: [BDE], pending: 3, limit: 3 });
    render();
    await vi.waitFor(() =>
      expect(document.body.querySelector('[data-testid="assoc-request-full"]')).not.toBeNull()
    );
    expect(submitButton()).toBeNull();
  });

  it('lists the reader requests with a refusal reason, and withdraws a pending one', async () => {
    api.listMyAssociationRequests.mockResolvedValue([
      {
        id: 'r1',
        name: 'Club Pending',
        status: 'pending',
        type: 'association',
        bdeName: 'BDE',
        refusalReason: null,
        createdAssociationSlug: null,
      },
      {
        id: 'r2',
        name: 'Club Refused',
        status: 'refused',
        type: 'association',
        bdeName: 'BDE',
        refusalReason: 'Already exists',
        createdAssociationSlug: null,
      },
    ]);
    render();
    await vi.waitFor(() =>
      expect(document.body.querySelector('[data-testid="assoc-request-mine"]')).not.toBeNull()
    );
    const mine = document.body.querySelector('[data-testid="assoc-request-mine"]')!;
    expect(mine.textContent).toContain(m.assoc_request_reason({ reason: 'Already exists' }));
    const withdraw = [...mine.querySelectorAll('button')].filter((b) =>
      b.textContent?.includes(m.assoc_request_withdraw())
    );
    expect(withdraw).toHaveLength(1);
    withdraw[0].click();
    await vi.waitFor(() => expect(api.withdrawAssociationRequest).toHaveBeenCalledWith('r1'));
  });
});
