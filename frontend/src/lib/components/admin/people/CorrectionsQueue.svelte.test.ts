// @vitest-environment happy-dom
/**
 * The correction queue, whole (the people page's view) and scoped to one person (the person tab):
 * the same component, the filter is the only difference.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiFetch', () => api);

import CorrectionsQueue from './CorrectionsQueue.svelte';

const ROWS = [
  {
    id: 'r1',
    userId: 'u-ana',
    displayName: 'Ana Dupont',
    message: 'Mon prenom est faux',
    status: 'pending',
    createdAt: '2026-12-01T10:00:00Z',
    resolvedAt: null,
    resolutionNote: null,
  },
  {
    id: 'r2',
    userId: 'u-bob',
    displayName: 'Bob Martin',
    message: 'Ma promo est fausse',
    status: 'pending',
    createdAt: '2026-12-02T10:00:00Z',
    resolvedAt: null,
    resolutionNote: null,
  },
];

const mounted: (() => void)[] = [];
async function render(props: { userId?: string } = {}) {
  api.apiFetch.mockResolvedValue(
    new Response(JSON.stringify(ROWS), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  );
  const target = document.body.appendChild(document.createElement('div'));
  const instance = mount(CorrectionsQueue, { target, props });
  mounted.push(() => unmount(instance));
  flushSync();
  await vi.waitFor(() => expect(api.apiFetch).toHaveBeenCalled());
  await vi.waitFor(() => expect(target.textContent).not.toContain('...'));
  return target;
}

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

const rowsOf = (t: HTMLElement) => [...t.querySelectorAll('[data-testid="admin-correction-row"]')];

describe('CorrectionsQueue', () => {
  it('lists every open request, each naming and linking its person', async () => {
    const target = await render();
    await vi.waitFor(() => expect(rowsOf(target)).toHaveLength(2));
    expect(target.textContent).toContain('Ana Dupont');
    expect(target.querySelector('a[href$="/admin/people/u-bob"]')).toBeTruthy();
  });

  it('scoped to a person it lists only that person requests', async () => {
    const target = await render({ userId: 'u-bob' });
    await vi.waitFor(() => expect(rowsOf(target)).toHaveLength(1));
    expect(target.textContent).toContain('Ma promo est fausse');
    expect(target.textContent).not.toContain('Mon prenom est faux');
  });
});
