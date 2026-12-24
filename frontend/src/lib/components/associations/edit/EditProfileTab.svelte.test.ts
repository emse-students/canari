// @vitest-environment happy-dom
/**
 * A LIST'S PARENT IS THE PLATFORM ADMIN'S (2026-11-02, `UPDATE_FIELD_RIGHTS.parentAssociationId`).
 * The profile form draws the parent picker for that reader alone, and a profile editor's save never
 * carries the field - the server would refuse the whole body for it. Since WP-D1 the picker offers
 * the BDEs only (a governing parent), and the field is sent only when it changed: the server judges
 * and journals every parent write (`SpacesService.setParent`).
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { Association } from '$lib/associations/api';
import { m } from '$lib/paraglide/messages';
import { adoptTransitionAnimations } from '../../../../test/adoptTransitionAnimations';

const api = vi.hoisted(() => ({
  updateAssociation: vi.fn(),
  listAssociations: vi.fn(),
  listAssociationCategories: vi.fn(),
  getNeutralEventColour: vi.fn(),
}));
vi.mock('$lib/associations/api', async (original) => ({
  ...(await original<typeof import('$lib/associations/api')>()),
  ...api,
}));

import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import EditProfileTab from './EditProfileTab.svelte';

afterAll(adoptTransitionAnimations());

const PARENT = '00000000-0000-4000-8000-0000000000bb';
const OTHER_BDE = '00000000-0000-4000-8000-0000000000cc';
const CANDIDATES = [
  { id: PARENT, name: 'BDE', type: 'association', isBDE: true, archived: false },
  { id: OTHER_BDE, name: 'BDE FISA', type: 'association', isBDE: true, archived: false },
  { id: 'dd', name: 'BDS', type: 'association', isBDE: false, archived: false },
] as unknown as Association[];
const list = {
  id: '00000000-0000-4000-8000-0000000000aa',
  slug: 'liste',
  name: 'Liste',
  type: 'list',
  parentAssociationId: PARENT,
  promo: 2027,
} as unknown as Association;

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

function render(canEditParent: boolean) {
  api.updateAssociation.mockResolvedValue(list);
  api.listAssociations.mockResolvedValue(CANDIDATES);
  api.listAssociationCategories.mockResolvedValue([]);
  const target = document.body.appendChild(document.createElement('div'));
  const instance = mount(EditProfileTab, {
    target,
    props: { asso: list, canEdit: true, canEditParent, onUpdated: vi.fn() },
  });
  mounted.push(() => unmount(instance));
  flushSync();
  return target;
}

async function save(target: HTMLElement) {
  const button = [...target.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === m.asso_edit_save_profile_button()
  )!;
  button.click();
  await vi.waitFor(() => expect(api.updateAssociation).toHaveBeenCalledOnce());
  return api.updateAssociation.mock.calls[0][1] as Record<string, unknown>;
}

describe('the list parent picker', () => {
  it('is hidden from a profile editor, whose save never sends the parent', async () => {
    const target = render(false);
    expect(target.querySelector('#edit-list-parent')).toBeNull();
    expect(api.listAssociations).not.toHaveBeenCalled();
    const payload = await save(target);
    expect(payload).not.toHaveProperty('parentAssociationId');
    expect(payload).toMatchObject({ name: 'Liste', promo: 2027 });
  });

  it('is drawn for the platform admin, whose unchanged parent is not sent', async () => {
    const target = render(true);
    expect(target.querySelector('#edit-list-parent')).not.toBeNull();
    const payload = await save(target);
    expect(payload).not.toHaveProperty('parentAssociationId');
  });

  it('offers the BDEs only, and sends a changed parent', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('40rem'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
    const target = render(true);
    await vi.waitFor(() => expect(api.listAssociations).toHaveBeenCalled());
    await tick();
    target.querySelector<HTMLButtonElement>('#edit-list-parent')!.click();
    flushSync();
    await tick();
    const options = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    const labels = options.map((o) => o.textContent!.trim());
    expect(labels).toContain('BDE FISA');
    expect(labels).not.toContain('BDS');
    options.find((o) => o.textContent!.trim() === 'BDE FISA')!.click();
    flushSync();

    const payload = await save(target);
    expect(payload).toMatchObject({ parentAssociationId: OTHER_BDE });
    vi.unstubAllGlobals();
  });
});

describe("a BDE's Campus events colour (review of #3539)", () => {
  const bde = {
    id: '00000000-0000-4000-8000-0000000000b1',
    slug: 'bde',
    name: 'BDE',
    type: 'association',
    isBDE: true,
  } as unknown as Association;

  function renderBde(stored: string | null) {
    api.updateAssociation.mockResolvedValue(bde);
    api.getNeutralEventColour.mockResolvedValue(stored);
    const target = document.body.appendChild(document.createElement('div'));
    const instance = mount(EditProfileTab, {
      target,
      props: { asso: bde, canEdit: true, onUpdated: vi.fn() },
    });
    mounted.push(() => unmount(instance));
    flushSync();
    return target;
  }

  it('is read from its own route and drawn once known, and an unchanged one is not sent', async () => {
    const target = renderBde('#112233');
    await vi.waitFor(() =>
      expect(target.querySelector('[data-testid="neutral-event-color"]')).not.toBeNull()
    );
    expect(api.getNeutralEventColour).toHaveBeenCalledWith(bde.id);
    const payload = await save(target);
    expect(payload).not.toHaveProperty('neutralEventColor');
  });

  async function campusRow(target: HTMLElement): Promise<HTMLElement> {
    await vi.waitFor(() =>
      expect(target.querySelector('[data-testid="neutral-event-color"]')).not.toBeNull()
    );
    return target.querySelector<HTMLElement>('[data-testid="neutral-event-color"]')!;
  }

  it('sends a changed colour', async () => {
    const target = renderBde('#112233');
    const row = await campusRow(target);
    row.querySelector<HTMLButtonElement>('button[aria-label="#5BA8A0"]')!.click();
    flushSync();
    const payload = await save(target);
    expect(payload).toMatchObject({ neutralEventColor: '#5BA8A0' });
  });

  it('sends null on Reset (the derived default)', async () => {
    const target = renderBde('#112233');
    const row = await campusRow(target);
    [...row.querySelectorAll('button')]
      .find((b) => b.textContent?.trim() === m.asso_edit_neutral_color_reset())!
      .click();
    flushSync();
    const payload = await save(target);
    expect(payload).toMatchObject({ neutralEventColor: null });
  });

  it("never offers, nor sends, the association's own colour (review of #3539)", async () => {
    api.updateAssociation.mockResolvedValue(bde);
    api.getNeutralEventColour.mockResolvedValue(null);
    const target = document.body.appendChild(document.createElement('div'));
    const instance = mount(EditProfileTab, {
      target,
      props: { asso: { ...bde, color: '#6B92D1' }, canEdit: true, onUpdated: vi.fn() },
    });
    mounted.push(() => unmount(instance));
    flushSync();
    const row = await campusRow(target);
    expect(row.querySelector<HTMLButtonElement>('button[aria-label="#6B92D1"]')!.disabled).toBe(
      true
    );
  });

  it('is never read, drawn or sent on an association that is not a BDE', async () => {
    const target = render(false);
    await tick();
    expect(api.getNeutralEventColour).not.toHaveBeenCalled();
    expect(target.querySelector('[data-testid="neutral-event-color"]')).toBeNull();
    const payload = await save(target);
    expect(payload).not.toHaveProperty('neutralEventColor');
  });
});

describe('what was typed and never saved (offline rule, 2026-11-30)', () => {
  const nameInput = (target: HTMLElement) =>
    [...target.querySelectorAll('input')].find(
      (i) => i.value === 'Liste' || i.value === 'Renamed'
    )!;
  const draftKey = () => ACCOUNT_KEY.localDraft('user-a', `association-edit:${list.id}`);

  it('survives a reload after a failed save, and is cleared once the save lands', async () => {
    localStorage.clear();
    localStorage.setItem('canari_saved_user', 'user-a');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const first = render(false);
    const input = nameInput(first);
    input.value = 'Renamed';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    await tick();
    expect(localStorage.getItem(draftKey())).not.toBeNull();
    // The save fails (no network): the draft stays.
    api.updateAssociation.mockRejectedValueOnce(new Error('offline'));
    await save(first).catch(() => {});
    // The app is killed and reopened: only the device remains.
    mounted.pop()!();
    document.body.innerHTML = '';
    const second = render(false);
    expect(nameInput(second).value).toBe('Renamed');
    // The save now lands: nothing is left to keep.
    api.updateAssociation.mockClear();
    api.updateAssociation.mockResolvedValue({ ...list, name: 'Renamed' });
    await save(second);
    await vi.waitFor(() => expect(localStorage.getItem(draftKey())).toBeNull());
    localStorage.clear();
  });

  it('a field another admin changed since is not overwritten, and a draft left with nothing is dropped', async () => {
    localStorage.clear();
    localStorage.setItem('canari_saved_user', 'user-a');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const field = (value: string) => ({
      name: value,
      description: '',
      bio: '',
      contactEmail: '',
      promo: '',
      name2: '',
    });
    // Typed against a name the server no longer has.
    localStorage.setItem(
      draftKey(),
      JSON.stringify({ values: field('Typed on stale'), base: field('An older name') })
    );
    const target = render(false);
    expect(nameInput(target).value).toBe('Liste');
    expect(localStorage.getItem(draftKey())).toBeNull();
    localStorage.clear();
  });
});

describe('a rename refused as "name taken" says so (owner, 2026-12-24)', () => {
  it('shows the name-taken sentence, not the generic save error', async () => {
    const { SocialApiError } = await import('$lib/associations/api');
    const { AUDIENCE_REFUSAL } = await import('$lib/associations/audienceRefusal');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const target = render(false);
    api.updateAssociation.mockRejectedValueOnce(
      new SocialApiError('taken', AUDIENCE_REFUSAL.NAME_TAKEN_IN_SPACE, 409)
    );
    await save(target);
    await vi.waitFor(() => expect(target.textContent).toContain(m.audience_err_name_taken()));
    expect(target.textContent).not.toContain(m.common_save_error());
  });
});
