// @vitest-environment happy-dom
/**
 * "MODIFIER" OPENS THE EDITOR IN THE PLACE OF THE CARD, NOT ABOVE THE GRID (owner, 2026-12-05).
 *
 * The editor used to render above the whole card grid, so on a multi-column list the click on a
 * lower card mounted it at the top, out of view, and the button looked dead. The click always did
 * set the state and mount the editor - the defect was WHERE. Static-text ('text' mode) cards are
 * covered too: the report was on one.
 */
import { it, expect, afterEach, beforeEach, vi } from 'vitest';
import { mount, unmount, tick } from 'svelte';

const api = vi.hoisted(() => ({
  listAssociationPartnershipsForManage: vi.fn(),
  updatePartnershipCard: vi.fn(),
  deletePartnershipCard: vi.fn(),
  createPartnershipCard: vi.fn(),
  addPartnershipCodes: vi.fn(),
  listPartnershipClaims: vi.fn(),
  uploadPartnershipIcon: vi.fn(),
  deletePartnershipIcon: vi.fn(),
}));
vi.mock('$lib/associations/api', () => api);

import EditPartnershipsTab from './EditPartnershipsTab.svelte';
import { m } from '$lib/paraglide/messages';

const card = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  title: `Offer ${id}`,
  description: `Description ${id}`,
  link: null,
  claimMode: 'code_pool',
  sharedCode: null,
  staticText: null,
  membersOnly: false,
  badgeText: null,
  isActive: true,
  iconUrl: null,
  claimedCount: 0,
  totalCodes: 0,
  ...over,
});

const CARDS = [
  card('a'),
  card('b'),
  card('c'),
  card('d', { title: 'Five pizza', claimMode: 'text', staticText: 'Une instruction statique' }),
];

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});
beforeEach(() => {
  api.listAssociationPartnershipsForManage.mockResolvedValue(CARDS);
  api.listPartnershipClaims.mockResolvedValue([]);
});

async function render() {
  const target = document.body.appendChild(document.createElement('div'));
  const instance = mount(EditPartnershipsTab, {
    target,
    props: { asso: { id: 'asso1' } as never },
  });
  mounted.push(() => unmount(instance));
  await vi.waitFor(() => expect(target.querySelectorAll('ul > li').length).toBe(CARDS.length));
  return target;
}

const editButtonOf = (li: Element) =>
  [...li.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === m.asso_partnership_edit_button()
  ) as HTMLButtonElement;

it('opens the editor in the place of the last card, full width, with its values', async () => {
  const target = await render();
  const items = [...target.querySelectorAll('ul > li')];
  editButtonOf(items[3]).click();
  await tick();

  const after = [...target.querySelectorAll('ul > li')];
  expect(after.length).toBe(CARDS.length);
  const slot = after[3];
  expect(slot.getAttribute('data-testid')).toBe('partnership-editor-slot');
  expect(slot.classList.contains('col-span-full')).toBe(true);
  expect((slot.querySelector('#partnership-title') as HTMLInputElement).value).toBe('Five pizza');
  // Nothing was opened above the grid.
  expect(target.querySelectorAll('form').length).toBe(1);
  expect(target.querySelector('ul')!.contains(target.querySelector('form'))).toBe(true);
  // The other cards are untouched, and focus moved into the editor's first field.
  expect(after.slice(0, 3).every((li) => li.querySelector('form') === null)).toBe(true);
  expect(document.activeElement).not.toBeNull();
  expect(slot.contains(document.activeElement)).toBe(true);
});

it('shows the static text of a text-mode card in the editor', async () => {
  const target = await render();
  editButtonOf(target.querySelectorAll('ul > li')[3]).click();
  await tick();
  const text = target.querySelector('#partnership-static-text') as HTMLTextAreaElement;
  expect(text.value).toBe('Une instruction statique');
});

it('keeps the editor of a NEW partnership above the grid', async () => {
  const target = await render();
  const newButton = [...target.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === m.asso_partnership_new_button()
  ) as HTMLButtonElement;
  newButton.click();
  await tick();
  expect(target.querySelectorAll('form').length).toBe(1);
  expect(target.querySelector('ul')!.contains(target.querySelector('form'))).toBe(false);
});

it('moves the editor when another card is edited, and closes it on Close', async () => {
  const target = await render();
  editButtonOf(target.querySelectorAll('ul > li')[0]).click();
  await tick();
  // Open the third card's editor: only one editor at a time.
  editButtonOf(target.querySelectorAll('ul > li')[2]).click();
  await tick();
  expect(target.querySelectorAll('form').length).toBe(1);
  expect((target.querySelector('#partnership-title') as HTMLInputElement).value).toBe('Offer c');
  const close = [...target.querySelectorAll('form button')].find(
    (b) => b.textContent?.trim() === m.common_close_label()
  ) as HTMLButtonElement;
  close.click();
  await tick();
  expect(target.querySelectorAll('form').length).toBe(0);
  expect(target.querySelectorAll('ul > li').length).toBe(CARDS.length);
});
