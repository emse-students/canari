// @vitest-environment happy-dom
/**
 * THE COMMUNITY RENAME FORM (owner, 2026-12-30): a full-screen page on a phone (`Modal
 * variant="form"`), one field, a save that is refused for an unchanged or empty name, and a refusal
 * of the server said inside the form while it stays open.
 */
import { it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import CommunityRenameModal from './CommunityRenameModal.svelte';

const mounted: (() => void)[] = [];

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function open(over: Partial<{ onSave: (n: string) => Promise<void>; onClose: () => void }> = {}) {
  const onSave = over.onSave ?? vi.fn(async () => {});
  const onClose = over.onClose ?? vi.fn();
  const c = mount(CommunityRenameModal, {
    target: document.body,
    props: { open: true, currentName: 'BDE', onSave, onClose },
  });
  mounted.push(() => unmount(c));
  flushSync();
  const input = document.querySelector<HTMLInputElement>('input')!;
  const save = () =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Enregistrer' || b.textContent?.trim() === 'Save'
    )!;
  const type = (value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
  };
  return { onSave, onClose, input, save, type };
}

it('is a phone page, and starts on the name shown now with Save disabled', () => {
  const { input, save } = open();
  expect(
    document.querySelector('[data-keyboard-aware-overlay]')?.classList.contains('modal-phone-full')
  ).toBe(true);
  expect(input.value).toBe('BDE');
  expect(save().disabled).toBe(true);
});

it('sends the trimmed new name, then closes', async () => {
  const { onSave, onClose, save, type } = open();
  type('  Bureau des eleves  ');
  expect(save().disabled).toBe(false);
  save().click();
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  // MUTATION: sending the raw field would carry the spaces to the server.
  expect(onSave).toHaveBeenCalledWith('Bureau des eleves');
});

it('refuses an empty name and an unchanged one: nothing is sent', () => {
  const { onSave, save, type } = open();
  type('   ');
  expect(save().disabled).toBe(true);
  type(' BDE ');
  expect(save().disabled).toBe(true);
  save().click();
  expect(onSave).not.toHaveBeenCalled();
});

it('a refusal stays inside the form, which stays open', async () => {
  const onSave = vi.fn(async () => {
    throw new Error('refused');
  });
  const { onClose, save, type } = open({ onSave });
  type('Nouveau');
  save().click();
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"], [id$="-error"]')).not.toBeNull()
  );
  expect(onClose).not.toHaveBeenCalled();
});

it('keeps what is typed when the shown name changes while the form is open', () => {
  // MUTATION: reading `currentName` tracked in the opening effect wipes the draft on a heard rename.
  const props = $state({
    open: true,
    currentName: 'BDE',
    onSave: vi.fn(async () => {}),
    onClose: vi.fn(),
  });
  const c = mount(CommunityRenameModal, { target: document.body, props });
  mounted.push(() => unmount(c));
  flushSync();
  const input = document.querySelector<HTMLInputElement>('input')!;
  input.value = 'Ma saisie';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
  props.currentName = 'Entendu';
  flushSync();
  expect(document.querySelector<HTMLInputElement>('input')!.value).toBe('Ma saisie');
});
