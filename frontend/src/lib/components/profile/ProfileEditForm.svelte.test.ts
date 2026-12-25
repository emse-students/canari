// @vitest-environment happy-dom
/**
 * THE ADMIN'S PROFILE FORM, WITH A CAMPUS PER CURSUS ENTRY (D6 amended 2026-12-24): each entry is saved
 * on its own campus, a legacy entry (stored before migration core-053) takes the account's campus, and
 * adding an entry offers a couple the grid holds - never a formation the campus does not carry.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { settleUntilStable } from '../../../test/flush';

const save = vi.hoisted(() => vi.fn());
vi.mock('$lib/profile/profileEdit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/profile/profileEdit')>()),
  saveProfile: save,
}));

import ProfileEditForm from './ProfileEditForm.svelte';
import { m } from '$lib/paraglide/messages';

const mounted: (() => void)[] = [];
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
  save.mockReset();
  vi.restoreAllMocks();
});

async function render(person: Record<string, unknown>) {
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  const target = document.createElement('div');
  document.body.appendChild(target);
  const onSaved = vi.fn();
  const component = mount(ProfileEditForm, {
    target,
    props: {
      person: { id: 'u1', displayName: 'Ana', firstName: 'Ana', lastName: 'B', ...person } as never,
      onSaved,
      onClose: () => {},
    },
  });
  mounted.push(() => unmount(component));
  flushSync();
  await settleUntilStable(() => document.body.textContent);
  return { onSaved };
}

const submit = async () => {
  document
    .querySelector('form')!
    .dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  await settleUntilStable(() => save.mock.calls.length);
};

describe('ProfileEditForm', () => {
  it('saves each cursus entry on its own campus, a legacy entry on the account campus', async () => {
    save.mockResolvedValue(undefined);
    await render({
      campus: 'gardanne',
      cursus: [
        { formation: 'ISMIN', promo: 2024 },
        { formation: 'ICM', promo: 2026, campus: 'saint-etienne' },
      ],
      posts: [],
    });
    await submit();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][1].cursus).toEqual([
      { formation: 'ISMIN', promo: 2024, campus: 'gardanne' },
      { formation: 'ICM', promo: 2026, campus: 'saint-etienne' },
    ]);
  });

  it('adding an entry offers a couple of the grid, on the account campus', async () => {
    save.mockResolvedValue(undefined);
    await render({ campus: 'gardanne', cursus: [], posts: [] });
    const add = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes(m.profile_edit_add_cursus())
    )!;
    add.click();
    flushSync();
    await submit();
    // Gardanne carries ISMIN first: ICM is not attached there and is never the default.
    expect(save.mock.calls[0][1].cursus).toMatchObject([
      { formation: 'ISMIN', campus: 'gardanne' },
    ]);
  });
});
