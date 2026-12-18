// @vitest-environment happy-dom
/**
 * The dialog of "Envoyer l'historique": the people of the addition ordered by last name, the ones who
 * can still receive it ticked, the ones who already have it or left shown as such and not ticked;
 * one person's failure is said for them and stops no one, and a retry never sends twice.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  appendLog: () => {},
  getGlobalChat: () => null,
}));

vi.mock('$lib/stores/user', () => {
  const names: Record<string, { firstName: string; lastName: string }> = {
    z: { firstName: 'Zoe', lastName: 'Martin' },
    a: { firstName: 'Ana', lastName: 'Durand' },
    r: { firstName: 'Rita', lastName: 'Bernard' },
    l: { firstName: 'Leo', lastName: 'Petit' },
  };
  return {
    fetchUserProfile: vi.fn(async (id: string) => names[id]),
    currentUserId: vi.fn(() => 'u-me'),
    getSavedDisplayName: vi.fn(() => null),
    isAbsentUserError: () => false,
    isDeletedAccountError: () => false,
    MalformedUserIdError: class MalformedUserIdError extends Error {},
  };
});

import HistoryGrantDialog from './HistoryGrantDialog.svelte';
import { flushMacrotask } from '../../../test/flush';

afterEach(() => {
  document.body.innerHTML = '';
});

const q = <T extends Element>(sel: string) => [...document.body.querySelectorAll<T>(sel)];

function open(
  people: { id: string; name: string; standing: 'available' | 'received' | 'left' }[],
  onSend: (id: string, since: number) => Promise<void>,
  onClose = () => {}
) {
  return mount(HistoryGrantDialog, { target: document.body, props: { people, onSend, onClose } });
}

const crowd = [
  { id: 'z', name: 'Zoe Martin', standing: 'available' as const },
  { id: 'a', name: 'Ana Durand', standing: 'available' as const },
  { id: 'r', name: 'Rita Bernard', standing: 'received' as const },
  { id: 'l', name: 'Leo Petit', standing: 'left' as const },
];

it('lists the people by last name, ticks only who can receive, and says why the others are not', async () => {
  const app = open(crowd, async () => {});
  await flushMacrotask();
  flushSync();
  const rows = q<HTMLInputElement>('[data-testid="history-grant-person"]');
  const names = rows.map((r) => r.closest('label')!.querySelector('span')!.textContent);
  expect(names).toEqual(['Rita Bernard', 'Ana Durand', 'Zoe Martin', 'Leo Petit']);
  expect(rows.map((r) => r.checked)).toEqual([false, true, true, false]);
  expect(rows.map((r) => r.disabled)).toEqual([true, false, false, true]);
  unmount(app);
});

it('sends one grant per ticked person, and nobody who was unticked', async () => {
  const sent: string[] = [];
  const onClose = vi.fn();
  const app = open(
    crowd,
    async (id) => {
      sent.push(id);
    },
    onClose
  );
  await flushMacrotask();
  flushSync();
  const zoe = q<HTMLInputElement>('[data-testid="history-grant-person"]').find((r) =>
    r.closest('label')!.textContent!.includes('Zoe')
  )!;
  zoe.click();
  flushSync();
  q<HTMLButtonElement>('[data-testid="history-grant-send"]')[0].click();
  await flushMacrotask();
  expect(sent).toEqual(['a']);
  expect(onClose).toHaveBeenCalledOnce();
  unmount(app);
});

it('says the failure for that person, still sends the others, and a retry sends only the failed', async () => {
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  const sent: string[] = [];
  let aFails = true;
  const onClose = vi.fn();
  const app = open(
    crowd,
    async (id) => {
      if (id === 'a' && aFails) throw new Error('offline');
      sent.push(id);
    },
    onClose
  );
  await flushMacrotask();
  flushSync();
  const send = () => q<HTMLButtonElement>('[data-testid="history-grant-send"]')[0].click();
  send();
  await flushMacrotask();
  flushSync();
  expect(sent).toEqual(['z']);
  expect(onClose).not.toHaveBeenCalled();
  expect(q('[role="alert"]').map((e) => e.textContent)).toHaveLength(1);
  aFails = false;
  send();
  await flushMacrotask();
  flushSync();
  expect(q('[role="alert"]')).toHaveLength(0);
  expect(sent).toEqual(['z', 'a']);
  expect(onClose).toHaveBeenCalledOnce();
  unmount(app);
  err.mockRestore();
});

it('for one person shows no list and speaks of them by name', async () => {
  const app = open([{ id: 'a', name: 'Ana Durand', standing: 'available' }], async () => {});
  await flushMacrotask();
  flushSync();
  expect(q('[data-testid="history-grant-people"]')).toHaveLength(0);
  expect(document.body.textContent).toContain('Ana Durand');
  unmount(app);
});

it('does not let Send go before every name has settled: an early press sends nothing', () => {
  const sent: string[] = [];
  const onClose = vi.fn();
  const app = open(
    crowd,
    async (id) => {
      sent.push(id);
    },
    onClose
  );
  flushSync();
  const button = q<HTMLButtonElement>('[data-testid="history-grant-send"]')[0];
  expect(button.disabled).toBe(true);
  button.click();
  expect(sent).toEqual([]);
  expect(onClose).not.toHaveBeenCalled();
  unmount(app);
});
