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
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/admin/people') } }));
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

/**
 * The server, as far as this page sees it: the list is searched and filtered THERE (query string),
 * the summary and the journal names have their own endpoints. A `handler` answers first, for the
 * journal and failure cases of a test.
 */
function server(handler?: (url: string, init?: { method?: string }) => Response | undefined) {
  return async (url: string, init?: { method?: string; body?: string }) => {
    const custom = handler?.(url, init);
    if (custom) return custom;
    if (init?.method === 'PATCH') return json({ ok: true });
    if (url.includes('/admin/people-summary')) return json({ total: USERS.length, admins: 2 });
    if (url.includes('/admin/people/names')) {
      const ids: string[] = JSON.parse(init!.body!).ids;
      return json(USERS.filter((u) => ids.includes(u.id)));
    }
    if (url.includes('/admin/people?')) {
      const q = new URL(url).searchParams;
      const term = (q.get('q') ?? '').toLowerCase();
      const rows = USERS.filter(
        (u) =>
          (q.get('admins') !== 'true' || u.admin) &&
          (!term || u.displayName.toLowerCase().includes(term))
      );
      return json({ rows, next: null });
    }
    if (url.includes('/admin/flag-journal')) return json({ rows: JOURNAL, next: null });
    return json({});
  };
}

const listCalls = () => api.apiFetch.mock.calls.filter(([url]) => url.includes('/admin/people?'));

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
  api.apiFetch.mockImplementation(server());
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
    api.apiFetch.mockImplementation(
      server((_url, init) => (init?.method === 'PATCH' ? json({}, 500) : undefined))
    );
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

  it('"administrators only" asks the SERVER for them, and the journal names who did what to whom', async () => {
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
    expect(listCalls().at(-1)![0]).toContain('admins=true');

    expect(target.querySelector('[data-testid="admin-flag-journal"]')!.textContent).toContain(
      m.admin_users_journal_granted({ actor: 'Moi Admin', target: 'Bob Martin' })
    );
  });

  it('names an erased or unlisted actor and target, never a bare id', async () => {
    api.apiFetch.mockImplementation(
      server((url) =>
        url.includes('/admin/flag-journal')
          ? json({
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
            })
          : undefined
      )
    );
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
    api.apiFetch.mockImplementation(
      server((url) => {
        if (!url.includes('/admin/flag-journal')) return undefined;
        return url.includes('cursor=CUR1')
          ? json({ rows: [older], next: null })
          : json({ rows: JOURNAL, next: 'CUR1' });
      })
    );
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

  it('the search is sent on submit, never per keystroke, and the server narrows the list', async () => {
    const target = await render();
    const input = target.querySelector<HTMLInputElement>('input[type="search"]')!;
    const before = listCalls().length;

    input.value = 'bob';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    expect(listCalls()).toHaveLength(before);

    target.querySelector<HTMLFormElement>('form[role="search"]')!.requestSubmit();
    await vi.waitFor(() => expect(listCalls()).toHaveLength(before + 1));
    expect(listCalls().at(-1)![0]).toContain('q=bob');
    await vi.waitFor(() =>
      expect(target.querySelectorAll('[data-testid="admin-user-row"]')).toHaveLength(1)
    );
  });

  it('"show more" follows the people cursor and appends, and the counts come from the summary', async () => {
    api.apiFetch.mockImplementation(
      server((url) => {
        if (!url.includes('/admin/people?')) return undefined;
        return url.includes('cursor=P1')
          ? json({ rows: [USERS[2]], next: null })
          : json({ rows: USERS.slice(0, 2), next: 'P1' });
      })
    );
    const target = await render();
    expect(target.querySelectorAll('[data-testid="admin-user-row"]')).toHaveLength(2);
    await vi.waitFor(() =>
      expect(target.querySelector('[data-testid="admin-people-summary"]')!.textContent).toContain(
        m.admin_people_summary({ total: 3, admins: 2 })
      )
    );

    [...target.querySelectorAll('button')]
      .find((b) => b.textContent!.includes(m.admin_people_load_more()))!
      .click();
    await vi.waitFor(() =>
      expect(target.querySelectorAll('[data-testid="admin-user-row"]')).toHaveLength(3)
    );
    expect(
      [...target.querySelectorAll('button')].some((b) =>
        b.textContent!.includes(m.admin_people_load_more())
      )
    ).toBe(false);
  });
});
