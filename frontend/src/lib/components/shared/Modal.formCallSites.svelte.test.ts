// @vitest-environment happy-dom
/**
 * THE FORM MODALS ARE A PAGE ON A PHONE (owner, 2026-12-24: "pourquoi faire une modale alors que le
 * plein ecran irait tres bien"). The shape lives in `Modal variant="form"`; what can regress is a
 * call site going back to a hand-built sheet or to the default dialog, so each form pins the
 * overlay class the phone rules key on.
 */
import { it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/associations/api', async (original) => ({
  ...(await original<typeof import('$lib/associations/api')>()),
  listAssociations: vi.fn(async () => []),
  listMyAssociations: vi.fn(async () => []),
}));
vi.mock('$lib/posts/republication', () => ({
  republishCandidates: (mine: unknown[]) => mine,
  proposalCandidates: (all: unknown[]) => all,
  personalRequestCandidates: (mine: unknown[]) => mine,
  personalRequestRefusalMessage: () => '',
}));
vi.mock('$lib/posts/api', () => ({
  proposeRepublication: vi.fn(),
  republishPost: vi.fn(),
  requestPersonalRepublication: vi.fn(),
}));
vi.mock('$lib/stores/user', () => ({ isGlobalAdmin: () => false }));

import PollComposerModal from '../channels/PollComposerModal.svelte';
import RepublishDialog from '../posts/RepublishDialog.svelte';

const mounted: (() => void)[] = [];

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function phonePageOverlay() {
  flushSync();
  return document.querySelector<HTMLElement>('[data-keyboard-aware-overlay]');
}

it('the poll composer is a phone page with a footer, not a floating sheet', () => {
  const c = mount(PollComposerModal, {
    target: document.body,
    props: { open: true, onClose: () => {}, onCreate: () => {} },
  });
  mounted.push(() => unmount(c));
  const overlay = phonePageOverlay();
  expect(overlay?.classList.contains('modal-phone-full')).toBe(true);
  expect(document.querySelector('[data-modal-back]')).not.toBeNull();
});

it('the republish dialog is a phone page', () => {
  const c = mount(RepublishDialog, {
    target: document.body,
    props: { mode: 'republish', post: { id: 'p-1' } as never, onClose: () => {}, onDone: () => {} },
  });
  mounted.push(() => unmount(c));
  expect(phonePageOverlay()?.classList.contains('modal-phone-full')).toBe(true);
});
