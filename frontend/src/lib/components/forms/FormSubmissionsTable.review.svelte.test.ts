// @vitest-environment happy-dom
/**
 * A MANAGER'S REVIEW OF AN ANSWER, DRAWN IN THE RESPONSES TABLE (G-REVIEW).
 *
 * What the screen must hold: a named form's row opens a panel with the review control even when the
 * answer adds nothing else (otherwise a one-word answer could never be reviewed); the status shows
 * as a pill beside the name; saving the note asks the server for exactly the note; an anonymous
 * form draws no review at all (the server refuses it there).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { FormItem, Submission } from '$lib/forms/api';

const reviewSubmission = vi.fn();
vi.mock('$lib/forms/api', async (importActual) => ({
  ...(await importActual<typeof import('$lib/forms/api')>()),
  reviewSubmission: (...args: unknown[]) => reviewSubmission(...args),
}));

import FormSubmissionsTable from './FormSubmissionsTable.svelte';

const mounted: (() => void)[] = [];

beforeEach(() => {
  reviewSubmission.mockReset();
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

const items: FormItem[] = [{ id: 'q1', label: 'Nom', required: false, type: 'short_text' }];

const submission = (over: Partial<Submission> = {}): Submission => ({
  id: 's1',
  formId: 'f1',
  userId: 'u1',
  firstName: 'Ada',
  lastName: 'LOVELACE',
  answers: { q1: 'Ada' },
  totalPaid: 0,
  paymentStatus: 'free',
  createdAt: new Date(2026, 8, 20, 15, 7).toISOString(),
  ...over,
});

function render(submissions: Submission[], anonymous = false) {
  const component = mount(FormSubmissionsTable, {
    target: document.body,
    props: {
      formId: 'f1',
      items,
      requiresPayment: false,
      anonymous,
      submissions,
      deletingId: null,
      onDelete: vi.fn(),
    },
  });
  mounted.push(() => unmount(component));
  flushSync();
}

const openFirstPanel = () => {
  (document.querySelector('table tbody button') as HTMLButtonElement).click();
  flushSync();
};

describe('the review of an answer in the responses table', () => {
  it('opens a review panel on a named form even when the answer adds nothing', () => {
    render([submission()]);
    const control = document.querySelector('table tbody button') as HTMLButtonElement;
    expect(control.disabled).toBe(false);
    openFirstPanel();
    expect(document.querySelector('[data-testid="answer-review"]')).not.toBeNull();
  });

  it('shows the status as a pill beside the name', () => {
    render([submission({ reviewStatus: 'accepted' })]);
    expect(document.querySelector('table [data-testid="review-pill"]')?.textContent).toContain(
      'Accept'
    );
  });

  it('draws no pill on an answer that is not reviewed', () => {
    render([submission()]);
    expect(document.querySelector('[data-testid="review-pill"]')).toBeNull();
  });

  it('saves the note alone, then the pill and the saved note follow the server', async () => {
    reviewSubmission.mockResolvedValue({ reviewStatus: 'shortlisted', reviewNote: 'a rappeler' });
    render([submission()]);
    openFirstPanel();
    const area = document.querySelector('textarea') as HTMLTextAreaElement;
    area.value = 'a rappeler';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    const save = [...document.querySelectorAll('[data-testid="answer-review"] button')].find((b) =>
      /note|Enregistrer|Save/i.test(b.textContent ?? '')
    ) as HTMLButtonElement;
    save.click();
    await vi.waitFor(() => expect(reviewSubmission).toHaveBeenCalledTimes(1));
    expect(reviewSubmission).toHaveBeenCalledWith('f1', 's1', { note: 'a rappeler' });
    await vi.waitFor(() =>
      expect(document.querySelector('table [data-testid="review-pill"]')).not.toBeNull()
    );
  });

  it('draws no review on an anonymous form', () => {
    render([submission({ userId: null, answers: { q1: 'x'.repeat(200) } })], true);
    openFirstPanel();
    expect(document.querySelector('[data-testid="answer-review"]')).toBeNull();
    expect(document.querySelector('[data-testid="review-pill"]')).toBeNull();
  });
});
