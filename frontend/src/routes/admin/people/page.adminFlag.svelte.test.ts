// @vitest-environment happy-dom
/**
 * GRANTING OR REMOVING PLATFORM ADMIN ASKS FIRST (owner decision 3, 2026-12-06).
 *
 * No PATCH leaves before the confirmation resolves true, declining sends nothing and puts the switch
 * back, the admin's own row is neither switchable nor ever written, a confirmed change is written
 * once and told by a toast (never a clock), and the "administrators only" filter hides the others.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  isGlobalAdmin: () => true,
  getSavedUserId: () => 'me-id',
}));
const confirm = vi.hoisted(() => ({ showConfirm: vi.fn() }));
vi.mock('$lib/stores/confirm.svelte', () => confirm);
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiFetch', () => api);

import Page from './+page.svelte';
import { toastStore, dismissToast } from '$lib/stores/toast.svelte';

const USERS = [
  { id: 'me-id', displayName: 'Moi Admin', admin: true },
  { id: 'u-ana', displayName: 'Ana Dupont', admin: false },
  { id: 'u-bob', displayName: 'Bob Martin', admin: true },
];
const JOURNAL = [
  { id: 'j1', actorId: 'me-id', targetId: 'u-bob', action: 'granted', at: '2026-12-01T10:00:00Z' },
];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const patches = () => api.apiFetch.mock.calls.filter(([, init]) => init?.method === 'PATCH');

const mounted: (() => void)[] = [];
async function render() {
  const target = document.body.appendChild(document.createElement('div'));
  const instance = mount(Page, { target });
  mounted.push(() => unmount(instance));
  await vi.waitFor(() =>
    expect(target.querySelectorAll('[data-testid="admin-user-row"]').length).toBeGreaterThan(0)
  );
  return target;
}

const rowOf = (target: HTMLElement, name: string) =>
  [...target.querySelectorAll<HTMLElement>('[data-testid="admin-user-row"]')].find((r) =>
    r.textContent!.includes(name)
  )!;
const switchOf = (row: HTMLElement) =>
  row.querySelector<HTMLInputElement>('input[type="checkbox"]')!;

beforeEach(() => {
  api.apiFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
    if (init?.method === 'PATCH') return json({ ok: true });
    if (url.endsWith('/admin/list')) return json(USERS);
    if (url.includes('/admin/flag-journal')) return json({ rows: JOURNAL, next: null });
    return json({});
  });
});

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  for (const t of toastStore.toasts) dismissToast(t.id);
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('/admin/people flag change', () => {
  it('sends no PATCH while the confirmation is open, and names the consequence of a removal', async () => {
    let answer!: (ok: boolean) => void;
    confirm.showConfirm.mockReturnValue(new Promise<boolean>((r) => (answer = r)));
    const target = await render();

    switchOf(rowOf(target, 'Bob Martin')).click();
    await vi.waitFor(() => expect(confirm.showConfirm).toHaveBeenCalledOnce());

    expect(patches()).toHaveLength(0);
    const [message, opts] = confirm.showConfirm.mock.calls[0];
    expect(message).toBe(m.admin_flag_revoke_confirm({ name: 'Bob Martin' }));
    expect(message).toContain('Bob Martin');
    expect(opts).toMatchObject({
      confirmLabel: m.admin_flag_revoke_button(),
      cancelLabel: m.admin_flag_keep_button(),
      danger: true,
    });
    answer(false);
  });

  it('cancelling sends nothing and puts the switch back', async () => {
    confirm.showConfirm.mockResolvedValue(false);
    const target = await render();
    const bob = switchOf(rowOf(target, 'Bob Martin'));
    expect(bob.checked).toBe(true);

    bob.click();
    // The click flipped the switch at once; the declined confirmation must put it back.
    expect(bob.checked).toBe(false);
    await vi.waitFor(() => expect(confirm.showConfirm).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(bob.checked).toBe(true));
    expect(patches()).toHaveLength(0);
  });

  it('a confirmed grant is written once, with the flag in the body, and told by a toast', async () => {
    confirm.showConfirm.mockResolvedValue(true);
    const target = await render();
    const ana = switchOf(rowOf(target, 'Ana Dupont'));

    ana.click();
    await vi.waitFor(() => expect(patches()).toHaveLength(1));
    const [url, init] = patches()[0];
    expect(url).toContain('/api/users/u-ana/admin');
    expect(JSON.parse(init.body)).toEqual({ admin: true });
    expect(confirm.showConfirm.mock.calls[0][0]).toBe(
      m.admin_flag_grant_confirm({ name: 'Ana Dupont' })
    );
    await vi.waitFor(() =>
      expect(toastStore.toasts.map((t) => t.message)).toContain(m.admin_users_granted_label())
    );
    expect(ana.checked).toBe(true);
  });

  it('a failed write puts the switch back and says so', async () => {
    confirm.showConfirm.mockResolvedValue(true);
    api.apiFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'PATCH') return json({}, 500);
      if (url.endsWith('/admin/list')) return json(USERS);
      return json({ rows: JOURNAL, next: null });
    });
    const target = await render();
    const ana = switchOf(rowOf(target, 'Ana Dupont'));

    ana.click();
    // Flipped by the click, put back by the failed write.
    expect(ana.checked).toBe(true);
    await vi.waitFor(() => expect(patches()).toHaveLength(1));
    await vi.waitFor(() => expect(ana.checked).toBe(false));
    expect(toastStore.toasts.map((t) => t.message)).toContain(m.common_generic_error_label());
  });

  it('your own row is not switchable, so nothing is asked and nothing is sent', async () => {
    const target = await render();
    const me = switchOf(rowOf(target, 'Moi Admin'));
    expect(me.disabled).toBe(true);
    me.click();
    flushSync();
    expect(confirm.showConfirm).not.toHaveBeenCalled();
    expect(patches()).toHaveLength(0);
  });

  it('"administrators only" hides the others, and the journal names who did what to whom', async () => {
    const target = await render();
    expect(target.querySelectorAll('[data-testid="admin-user-row"]')).toHaveLength(3);

    const filter = [...target.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
      (i) => i.closest('label')?.textContent?.includes(m.admin_users_admins_only_label())
    )!;
    filter.click();
    await vi.waitFor(() =>
      expect(target.querySelectorAll('[data-testid="admin-user-row"]')).toHaveLength(2)
    );
    expect(target.textContent).not.toContain('Ana Dupont');

    expect(target.querySelector('[data-testid="admin-flag-journal"]')!.textContent).toContain(
      m.admin_users_journal_granted({ actor: 'Moi Admin', target: 'Bob Martin' })
    );
  });

  it('names an erased or unlisted actor and target, never a bare id', async () => {
    api.apiFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'PATCH') return json({ ok: true });
      if (url.endsWith('/admin/list')) return json(USERS);
      return json({
        rows: [
          {
            id: 'j2',
            actorId: '[deleted]',
            targetId: 'ghost-uuid-1234',
            action: 'removed',
            at: '2026-12-02T10:00:00Z',
          },
        ],
        next: null,
      });
    });
    const target = await render();
    const text = target.querySelector('[data-testid="admin-flag-journal"]')!.textContent!;
    expect(text).toContain(
      m.admin_users_journal_removed({
        actor: m.admin_users_journal_erased_person(),
        target: m.admin_users_journal_erased_person(),
      })
    );
    expect(text).not.toContain('ghost-uuid-1234');
    expect(text).not.toContain('[deleted]');
  });

  it('older journal rows stay reachable: "show more" asks with the cursor and appends', async () => {
    const older = {
      id: 'j0',
      actorId: 'u-bob',
      targetId: 'u-ana',
      action: 'granted',
      at: '2026-11-01T10:00:00Z',
    };
    api.apiFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'PATCH') return json({ ok: true });
      if (url.endsWith('/admin/list')) return json(USERS);
      if (url.includes('cursor=CUR1')) return json({ rows: [older], next: null });
      return json({ rows: JOURNAL, next: 'CUR1' });
    });
    const target = await render();
    const journal = () => target.querySelector('[data-testid="admin-flag-journal"]')!;
    expect(journal().querySelectorAll('li')).toHaveLength(1);

    const more = [...journal().querySelectorAll('button')].find((b) =>
      b.textContent!.includes(m.admin_users_journal_more())
    )!;
    more.click();
    await vi.waitFor(() => expect(journal().querySelectorAll('li')).toHaveLength(2));
    expect(journal().textContent).toContain(
      m.admin_users_journal_granted({ actor: 'Bob Martin', target: 'Ana Dupont' })
    );
    // Last page: no button any more.
    expect(
      [...journal().querySelectorAll('button')].some((b) =>
        b.textContent!.includes(m.admin_users_journal_more())
      )
    ).toBe(false);
  });

  it('each row links to its person page', async () => {
    const target = await render();
    const link = rowOf(target, 'Ana Dupont').querySelector('a')!;
    expect(link.getAttribute('href')).toContain('/admin/people/u-ana');
  });
});
