// @vitest-environment happy-dom
/**
 * THE PLATFORM'S LYDIA CREDENTIALS PANEL: a stored secret is never shown (last 4 only), a refused
 * check is drawn red and counted, the private token says "not checkable", and a refused paste
 * keeps the previous value and says so.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { settleUntilStable } from '../../../test/flush';
import type { LydiaCredentialsOverview } from '$lib/admin/lydiaCredentials';

const state = vi.hoisted(() => ({ fetch: vi.fn(), save: vi.fn(), check: vi.fn() }));

vi.mock('$lib/admin/lydiaCredentials', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/admin/lydiaCredentials')>()),
  fetchLydiaCredentials: state.fetch,
  saveLydiaBusinessKey: state.save,
  checkLydiaCredentials: state.check,
}));

import { LydiaCredentialRefused } from '$lib/admin/lydiaCredentials';
import LydiaCredentialsPanel from './LydiaCredentialsPanel.svelte';

const overview: LydiaCredentialsOverview = {
  environment: 'homologation',
  provider: {
    public: {
      kind: 'public',
      set: true,
      last4: 'wxyz',
      changedAt: '2026-12-01T10:00:00Z',
      changedByName: 'Ada',
      lastCheckAt: '2026-12-02T10:00:00Z',
      lastCheckResult: 'ok',
      verifiable: true,
    },
    private: {
      kind: 'private',
      set: true,
      last4: '9876',
      changedAt: null,
      changedByName: null,
      lastCheckAt: null,
      lastCheckResult: null,
      verifiable: false,
    },
  },
  businesses: [
    {
      associationId: 'a1',
      associationName: 'BDE',
      vendorToken: 'v1',
      role: 'active',
      origin: 'canari',
      hasKey: true,
      last4: '1111',
      changedAt: null,
      changedByName: null,
      lastCheckAt: '2026-12-02T10:00:00Z',
      lastCheckResult: 'refused',
      events: [
        {
          at: '2026-12-03T10:00:00Z',
          firstAt: '2026-12-01T10:00:00Z',
          count: 60,
          kind: 'webhook',
          result: 'BUSINESS_VALIDATED',
          code: null,
          sentence: null,
          actorName: null,
          last4: null,
        },
        {
          at: '2026-12-04T10:00:00Z',
          firstAt: '2026-12-04T10:00:00Z',
          count: 1,
          kind: 'readiness-refused',
          result: 'request-refused',
          code: '5',
          sentence: 'Pas de provider',
          actorName: null,
          last4: null,
        },
      ],
    },
    {
      associationId: 'a2',
      associationName: 'Sport',
      vendorToken: 'v2',
      role: 'retired',
      origin: 'historical',
      hasKey: false,
      last4: null,
      changedAt: null,
      changedByName: null,
      lastCheckAt: null,
      lastCheckResult: null,
      events: [],
    },
  ],
};

const mounted: (() => void)[] = [];
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  state.fetch.mockReset();
  state.save.mockReset();
});

async function render() {
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  state.fetch.mockResolvedValue(structuredClone(overview));
  const target = document.createElement('div');
  document.body.appendChild(target);
  const component = mount(LydiaCredentialsPanel, { target });
  mounted.push(() => unmount(component));
  await settleUntilStable(() => target.textContent);
  return target;
}

describe('LydiaCredentialsPanel', () => {
  it('draws a refused key red, counts it, and shows only last 4 characters', async () => {
    const target = await render();
    const rows = target.querySelectorAll('[data-testid="lydia-cred-business"]');
    expect(rows[0].getAttribute('data-refused')).toBe('true');
    expect(rows[1].getAttribute('data-refused')).toBe('false');
    expect(target.querySelector('[data-testid="lydia-cred-banner"]')?.textContent).toContain(
      m.admin_lydia_cred_refused_banner({ count: 1 })
    );
    expect(target.textContent).toContain(m.admin_lydia_cred_last4({ last4: 'wxyz' }));
    expect(target.textContent).toContain(m.admin_lydia_cred_env_homologation());
  });

  it('shows the journal of an account that has one, and none for an account without', async () => {
    const target = await render();
    const journals = target.querySelectorAll('[data-testid="lydia-cred-journal"]');
    expect(journals).toHaveLength(1);
    expect(journals[0].textContent).toContain(m.admin_lydia_cred_event_webhook_validated());
    expect(journals[0].textContent).toContain(
      m.admin_lydia_cred_event_refused({ code: '5', sentence: 'Pas de provider' })
    );
  });

  it('says "not checkable" for the private token, and never prefills a field', async () => {
    const target = await render();
    expect(target.querySelector('[data-testid="provider:private"]')?.textContent).toContain(
      m.admin_lydia_cred_unverifiable()
    );
    for (const input of target.querySelectorAll<HTMLInputElement>('input[type="password"]')) {
      expect(input.value).toBe('');
      expect(input.getAttribute('autocomplete')).toBe('off');
    }
  });

  it('after "check everything" counts a verdict discarded for a changed key on its own', async () => {
    const target = await render();
    state.check.mockResolvedValue({
      ...structuredClone(overview),
      checkTally: { ok: 3, refused: 1, skipped: 0, superseded: 2 },
    });
    const button = [...target.querySelectorAll('button')].find((b) =>
      b.textContent?.includes(m.admin_lydia_cred_check_all())
    ) as HTMLButtonElement;
    button.click();
    await settleUntilStable(() => target.textContent);
    expect(target.querySelector('[data-testid="lydia-cred-tally"]')?.textContent).toContain(
      m.admin_lydia_cred_check_tally({ ok: 3, refused: 1, skipped: 0, superseded: 2 })
    );
  });

  it('filters the associations by name', async () => {
    const target = await render();
    const search = target.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = 'spo';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    expect(target.querySelectorAll('[data-testid="lydia-cred-business"]')).toHaveLength(1);
  });

  it('a refused paste says the previous value is kept', async () => {
    const target = await render();
    state.save.mockRejectedValue(new LydiaCredentialRefused('key-mismatch'));
    [...target.querySelectorAll('button')]
      .find((b) => b.textContent?.trim() === m.admin_lydia_cred_replace_key())!
      .click();
    flushSync();
    const field = target.querySelector<HTMLInputElement>('li input[type="password"]')!;
    field.value = 'pasted';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    target.querySelector<HTMLFormElement>('li form')!.requestSubmit();
    await settleUntilStable(() => target.textContent);
    expect(target.querySelector('li [role="alert"]')?.textContent).toBe(
      m.admin_lydia_cred_err_key_mismatch()
    );
  });
});
