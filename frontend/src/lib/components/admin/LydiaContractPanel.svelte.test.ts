// @vitest-environment happy-dom
/**
 * THE LYDIA CONTRACT PANEL ON /admin/platform: what is not entered is SAID to be not configured
 * (never a default), the counter shows the flux against the target and the band, and a save sends
 * the whole set in cents and basis points. Every number here is made up for the test.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => 'https://core.test' }));

import Panel from './LydiaContractPanel.svelte';
import { m } from '$lib/paraglide/messages';

const EMPTY = {
  anniversary: '2031-03-05',
  fluxTargetCents: null,
  vatBps: null,
  fees: {},
  bands: [],
};

const COUNTER_UNSET = {
  today: '2031-06-01',
  year: { start: '2031-03-05', end: '2032-03-05', daysTotal: 366, daysLeft: 278 },
  flux: {
    paidCents: 0,
    paymentCount: 0,
    refundedCents: 0,
    refundCount: 0,
    fluxCents: 0,
    historicalCents: 0,
    historicalCount: 0,
    untraceableCents: 0,
    untraceableCount: 0,
    byAssociation: [] as unknown[],
  },
  targetCents: null,
  band: null,
  nextBand: null,
  missing: ['target', 'bands'],
};

const mounted: (() => void)[] = [];

function route(settings: unknown, counter: unknown) {
  apiFetch.mockImplementation((url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'PUT') {
      return Promise.resolve(new Response(init.body ?? '{}', { status: 200 }));
    }
    if (url.endsWith('/counter')) {
      return Promise.resolve(new Response(JSON.stringify(counter), { status: 200 }));
    }
    return Promise.resolve(new Response(JSON.stringify(settings), { status: 200 }));
  });
}

const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    flushSync();
    await tick();
  }
};

async function render() {
  const app = mount(Panel, { target: document.body });
  mounted.push(() => unmount(app));
  await settle();
}

function type(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(selector)!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  apiFetch.mockReset();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('LydiaContractPanel', () => {
  it('names what is not configured, and draws no progress without a target', async () => {
    route(EMPTY, COUNTER_UNSET);
    await render();

    expect(document.body.textContent).toContain(
      m.admin_lydia_counter_not_configured({
        fields: `${m.admin_lydia_field_target()}, ${m.admin_lydia_field_bands()}`,
      })
    );
    expect(document.querySelector('[role="progressbar"]')).toBeNull();
  });

  it('shows the flux against the target, the band reached and the next one', async () => {
    route(EMPTY, {
      ...COUNTER_UNSET,
      flux: { ...COUNTER_UNSET.flux, paidCents: 30_000, fluxCents: 25_000, refundedCents: 5_000 },
      targetCents: 100_000,
      band: { index: 0, fromCents: 0, fees: {} },
      nextBand: { index: 1, fromCents: 40_000, fees: {} },
      missing: [],
    });
    await render();

    expect(document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe(
      '25'
    );
    expect(document.body.textContent).toContain(m.admin_lydia_counter_in_person_note());
    expect(document.body.textContent).toMatch(/150,00/);
  });

  it('lists the part of the flux each association brings, its share, and what is not counted', async () => {
    const share = (over: Record<string, unknown>) => ({
      ...COUNTER_UNSET.flux,
      byAssociation: undefined,
      associationId: 'a',
      name: 'Alpha',
      type: 'association',
      ...over,
    });
    route(EMPTY, {
      ...COUNTER_UNSET,
      flux: {
        ...COUNTER_UNSET.flux,
        paidCents: 40_000,
        fluxCents: 40_000,
        historicalCents: 7_000,
        historicalCount: 1,
        byAssociation: [
          share({ associationId: 'a', name: 'Alpha', paidCents: 30_000, fluxCents: 30_000 }),
          share({
            associationId: 'b',
            name: 'Beta',
            type: 'list',
            paidCents: 10_000,
            fluxCents: 10_000,
          }),
          share({ associationId: 'c', name: 'Gamma', historicalCents: 7_000, historicalCount: 1 }),
        ],
      },
    });
    await render();

    const rows = [...document.querySelectorAll('[data-testid="lydia-flux-breakdown"] li')].map(
      (li) => li.textContent ?? ''
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('Alpha');
    expect(rows[0]).toContain('75');
    expect(rows[1]).toContain('Beta');
    expect(rows[1]).toContain(m.admin_lydia_breakdown_list());
    expect(rows[1]).toContain('25');
    expect(rows[2]).toContain('70,00');
  });

  it('saves the whole set in cents and basis points', async () => {
    route(EMPTY, COUNTER_UNSET);
    await render();
    type('#lydia-target', '1234,5');
    type('#lydia-vat', '12.5');
    await settle();
    document
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();

    const put = apiFetch.mock.calls.find(([, init]) => init?.method === 'PUT');
    expect(JSON.parse(put![1].body)).toEqual({
      anniversary: '2031-03-05',
      fluxTargetCents: 123_450,
      vatBps: 1_250,
      fees: {},
      bands: [],
    });
    const statuses = [...document.querySelectorAll('[role="status"]')].map((e) => e.textContent);
    expect(statuses).toContain(m.admin_lydia_saved());
  });
});

describe('LydiaContractPanel bands', () => {
  const withBands = (bands: unknown[]) => ({ ...EMPTY, bands });
  const band = (fromCents: number) => ({ fromCents, fees: {} });

  async function submit() {
    document
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
  }
  const bandInputs = () =>
    [...document.querySelectorAll<HTMLInputElement>('fieldset:last-of-type input')].filter(
      (i) => i.getAttribute('inputmode') === 'decimal'
    );

  it('sends bands ascending whatever order they were entered in, with no error', async () => {
    route(withBands([band(10_000), band(0)]), { ...COUNTER_UNSET, missing: ['target'] });
    await render();
    await submit();

    const put = apiFetch.mock.calls.find(([, init]) => init?.method === 'PUT');
    expect(JSON.parse(put![1].body).bands.map((b: { fromCents: number }) => b.fromCents)).toEqual([
      0, 10_000,
    ]);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('re-sorts the rows when focus leaves a band row', async () => {
    route(withBands([band(10_000), band(0)]), COUNTER_UNSET);
    await render();
    const rows = () =>
      bandInputs()
        .filter((_, i) => i % 7 === 0)
        .map((i) => i.value);
    expect(rows()).toEqual(['100', '0']);
    const row = document.querySelector('[role="group"]')!;
    row.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
    await settle();
    expect(rows()).toEqual(['0', '100']);
  });

  it('does not re-sort while focus moves from one band row to another', async () => {
    route(withBands([band(10_000), band(0)]), COUNTER_UNSET);
    await render();
    const rows = document.querySelectorAll('[role="group"]');
    rows[0].dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, relatedTarget: rows[1].querySelector('input') })
    );
    await settle();
    expect(bandInputs()[0].value).toBe('100');
  });

  it('sorts before saving, so an error names the row as shown', async () => {
    route(withBands([band(10_000), band(0)]), COUNTER_UNSET);
    await render();
    await submit();
    const put = apiFetch.mock.calls.find(([, init]) => init?.method === 'PUT');
    expect(JSON.parse(put![1].body).bands[0].fromCents).toBe(0);
    expect(bandInputs()[0].value).toBe('0');
  });

  it('says two bands at one threshold in words, never the field path', async () => {
    route(withBands([band(5_000), band(5_000)]), COUNTER_UNSET);
    await render();
    await submit();

    const alert = document.querySelector('[role="alert"]')!.textContent;
    expect(alert).toBe(m.admin_lydia_err_band_duplicate());
    expect(alert).not.toContain('bands[');
    expect(apiFetch.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  });

  it('turns a field core refuses into its own sentence, and logs an unknown one at error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    route(EMPTY, COUNTER_UNSET);
    await render();
    const refuse = (body: unknown) =>
      apiFetch.mockImplementationOnce(() =>
        Promise.resolve(new Response(JSON.stringify(body), { status: 400 }))
      );

    refuse({ field: 'vatBps' });
    await submit();
    expect(document.querySelector('[role="alert"]')!.textContent).toBe(m.admin_lydia_err_vat());

    refuse({ field: 'bands[1].fees.qr.percentBps' });
    await submit();
    expect(document.querySelector('[role="alert"]')!.textContent).toContain(
      m.admin_lydia_kind_qr()
    );

    expect(error).not.toHaveBeenCalled();
    refuse({ field: 'somethingNew' });
    await submit();
    expect(document.querySelector('[role="alert"]')!.textContent).toBe(m.admin_lydia_err_generic());
    expect(error).toHaveBeenCalledOnce();
  });

  it('updates the status line from a fresh counter after a save', async () => {
    let configured = false;
    apiFetch.mockImplementation((url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'PUT') {
        configured = true;
        return Promise.resolve(new Response(init.body ?? '{}', { status: 200 }));
      }
      if (url.endsWith('/counter')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ...COUNTER_UNSET, missing: configured ? [] : ['bands'] }), {
            status: 200,
          })
        );
      }
      return Promise.resolve(new Response(JSON.stringify(withBands([band(0)])), { status: 200 }));
    });
    await render();
    expect(document.body.textContent).toContain(
      m.admin_lydia_counter_not_configured({ fields: m.admin_lydia_field_bands() })
    );
    await submit();
    expect(document.body.textContent).not.toContain(
      m.admin_lydia_counter_not_configured({ fields: m.admin_lydia_field_bands() })
    );
  });
});
