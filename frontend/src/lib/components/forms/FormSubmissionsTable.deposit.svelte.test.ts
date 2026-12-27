// @vitest-environment happy-dom
/**
 * G-DEPOSIT in the responses table: an answer paid in two times says its deposit and whether the
 * balance came; an answer paid once (and one from before the plan) says nothing.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { Submission } from '$lib/forms/api';
import FormSubmissionsTable from './FormSubmissionsTable.svelte';
import { m } from '$lib/paraglide/messages';
import { intlLocale } from '$lib/utils/intlLocale';

/** The deposit as the table writes it. */
const thirty = (30).toLocaleString(intlLocale(), { style: 'currency', currency: 'eur' });

const mounted: (() => void)[] = [];

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
});

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

const submission = (over: Partial<Submission> = {}): Submission => ({
  id: 's1',
  formId: 'f1',
  userId: 'u1',
  firstName: 'Ada',
  lastName: 'LOVELACE',
  answers: {},
  totalPaid: 0,
  paymentStatus: 'free',
  createdAt: new Date(2026, 8, 20, 15, 7).toISOString(),
  ...over,
});

function render(submissions: Submission[]) {
  const component = mount(FormSubmissionsTable, {
    target: document.body,
    props: {
      formId: 'f1',
      items: [],
      requiresPayment: false,
      anonymous: false,
      submissions,
      deletingId: null,
      onDelete: vi.fn(),
    },
  });
  mounted.push(() => unmount(component));
  flushSync();
  return document.body;
}

describe('FormSubmissionsTable deposit', () => {
  it('says the balance is owed while only the deposit landed', () => {
    render([submission({ depositCents: 3000, paymentStatus: 'paid_deposit', totalPaid: 10000 })]);
    const mark = document.querySelector('table [data-testid="answer-deposit"]');
    expect(mark?.textContent).toContain(m.form_answer_deposit_owed({ deposit: thirty }));
  });

  it('says the balance is settled once it was paid', () => {
    render([
      submission({
        depositCents: 3000,
        balancePaidAt: new Date(2026, 9, 1).toISOString(),
        paymentStatus: 'paid',
        totalPaid: 10000,
      }),
    ]);
    const mark = document.querySelector('table [data-testid="answer-deposit"]');
    expect(mark?.textContent).toContain(m.form_answer_deposit_settled({ deposit: thirty }));
  });

  it('says nothing on an answer paid once', () => {
    render([submission({ paymentStatus: 'paid', totalPaid: 5000 })]);
    expect(document.querySelector('[data-testid="answer-deposit"]')).toBeNull();
  });
});
