// @vitest-environment happy-dom
/**
 * The referent's life cycle buttons: a closure never guesses the retention years, so Close stays
 * disabled until the scheme's document has loaded.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import type { SchemeDocument } from '$lib/vss/document';

vi.mock('$lib/vss/referent/space.svelte', () => ({ referentSession: { account: 'root' } }));
vi.mock('$lib/stores/confirm.svelte', () => ({ showConfirm: vi.fn() }));

const { default: ReferentLife } = await import('./ReferentLife.svelte');

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const dossier = {
  view: {
    holdsKey: true,
    case: {
      state: 'taken',
      by: 'ana',
      years: null,
      erasePending: false,
      consentOpen: false,
      life: [],
    },
  },
  weeks: null,
  report: null,
};

function closeButton(filedYears: number | null): HTMLButtonElement | undefined {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(ReferentLife, {
    target,
    props: {
      dossier: { ...dossier, filedYears } as never,
      // The document may be lost: Close never waits for it.
      document: null as SchemeDocument | null,
      nameOf: (account: string) => account,
      onfailure: () => undefined,
    },
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return [...target.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === m.vss_ref_life_close()
  );
}

describe('closing a dossier from the referent space', () => {
  it('waits for the retention the dossier was filed under: no years are guessed', () => {
    expect(closeButton(null)?.disabled).toBe(true);
  });

  it('is open once the server served it, with no document at all', () => {
    expect(closeButton(6)?.disabled).toBe(false);
  });
});

describe('extending the retention of a closed dossier', () => {
  function closedForm(years: number) {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const app = mount(ReferentLife, {
      target,
      props: {
        dossier: {
          ...dossier,
          view: { holdsKey: true, case: { ...dossier.view.case, state: 'closed', years } },
          filedYears: years,
        } as never,
        document: null as SchemeDocument | null,
        nameOf: (account: string) => account,
        onfailure: () => undefined,
      },
    });
    mounted.push(() => void unmount(app));
    flushSync();
    const input = target.querySelector('input') as HTMLInputElement;
    const submit = [...target.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === m.vss_ref_life_extend()
    ) as HTMLButtonElement;
    const type = (value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      flushSync();
    };
    return { target, submit, type };
  }

  it('refuses 3 years on a 5 year retention before any confirmation, and shows the minimum', () => {
    const { target, submit, type } = closedForm(5);
    type('3');
    expect(submit.disabled).toBe(true);
    expect(target.querySelector('[data-testid="vss-ref-extend-problem"]')?.textContent).toContain(
      m.vss_ref_life_extend_min({ years: 5 })
    );
    type('');
    expect(target.querySelector('[data-testid="vss-ref-extend-problem"]')).toBeNull();
    expect(submit.disabled).toBe(true);
    type('7');
    expect(submit.disabled).toBe(false);
    expect(target.querySelector('[data-testid="vss-ref-extend-problem"]')).toBeNull();
  });
});
