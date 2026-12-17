// @vitest-environment happy-dom
/**
 * The Alumni duplicates view: a merge names its target by Canari account, never by a uuid (owner,
 * 2026-12-06, decision 2), and the person tab sees only the duplicates that touch the person.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiFetch', () => api);

import AlumniDuplicatesQueue from './AlumniDuplicatesQueue.svelte';

const account = (uuid: string, name: string, canariUserId: string | null) => ({
  uuid,
  username: `u-${uuid}`,
  name,
  email: `${uuid}@example.org`,
  lastLogin: null,
  promos: [2024],
  canariUserId,
});

const DUPLICATES = [
  {
    duplicate: account('d1', 'Ana Alumni', 'u-ana'),
    targets: [account('t1', 'Ana Dupont', 'u-ana-2')],
  },
  { duplicate: account('d2', 'Bob Alumni', null), targets: [account('t2', 'Bob Martin', 'u-bob')] },
];
const OPEN = [
  {
    duplicateUuid: 'd3',
    duplicateUsername: 'alumni-0003',
    targetUuid: '11111111-2222-3333-4444-555555555555',
    targetUserId: 'u-bob',
    status: 'marked',
    mode: 'auto',
    reason: null,
    requestedAt: '2026-12-01T10:00:00Z',
    markedAt: '2026-12-01T10:00:00Z',
  },
  {
    duplicateUuid: 'd4',
    duplicateUsername: 'alumni-0004',
    targetUuid: '99999999-2222-3333-4444-555555555555',
    targetUserId: null,
    status: 'marked',
    mode: 'auto',
    reason: null,
    requestedAt: '2026-12-01T10:00:00Z',
    markedAt: '2026-12-01T10:00:00Z',
  },
];

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

const mounted: (() => void)[] = [];
async function render(props: { userId?: string } = {}) {
  api.apiFetch.mockImplementation(async (url: string, init?: { body?: string }) => {
    if (url.includes('/admin/people/names')) {
      const ids: string[] = JSON.parse(init!.body!).ids;
      return json(ids.map((id) => ({ id, displayName: id === 'u-bob' ? 'Bob Martin' : null })));
    }
    if (url.includes('/alumni-merges/closed')) return json([]);
    if (url.includes('/alumni-merges')) return json(OPEN);
    return json(DUPLICATES);
  });
  const target = document.body.appendChild(document.createElement('div'));
  const instance = mount(AlumniDuplicatesQueue, { target, props });
  mounted.push(() => unmount(instance));
  flushSync();
  await vi.waitFor(() => expect(target.textContent).not.toContain('Chargement'));
  await vi.waitFor(() => expect(target.querySelectorAll('li').length).toBeGreaterThan(0));
  return target;
}

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('AlumniDuplicatesQueue', () => {
  it('names the target of an open merge by its Canari account, and never prints its uuid', async () => {
    const target = await render();
    await vi.waitFor(() => expect(target.textContent).toContain('Bob Martin'));
    expect(target.textContent).not.toContain('11111111-2222');
    expect(target.textContent).not.toContain('99999999-2222');
  });

  it('says so, in words, when the target never signed in to Canari', async () => {
    const target = await render();
    await vi.waitFor(() => expect(target.textContent).toContain('alumni-0004'));
    expect(target.textContent).toMatch(/sans profil Canari|no Canari profile/);
  });

  it('scoped to a person it keeps the duplicates that touch that account and hides the merges', async () => {
    const target = await render({ userId: 'u-bob' });
    await vi.waitFor(() => expect(target.textContent).toContain('Bob Alumni'));
    expect(target.textContent).not.toContain('Ana Alumni');
    expect(target.textContent).not.toContain('alumni-0003');
  });
});
