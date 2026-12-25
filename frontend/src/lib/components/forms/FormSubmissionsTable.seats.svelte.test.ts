// @vitest-environment happy-dom
/**
 * G-SEATS in the responses table: an answer that took several seats says how many and names its
 * guests under the date; a one-seat answer (and one from before seats existed) says nothing.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { Submission } from '$lib/forms/api';
import FormSubmissionsTable from './FormSubmissionsTable.svelte';
import { m } from '$lib/paraglide/messages';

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

describe('FormSubmissionsTable seats', () => {
  it('names the party of a several-seat answer', () => {
    const body = render([submission({ seats: 3, seatNames: ['Grace Hopper', 'Alan Turing'] })]);
    const text = document.querySelector('table')!.textContent ?? '';
    expect(body.querySelector('table [data-testid="answer-seats"]')).not.toBeNull();
    expect(text).toContain(m.form_answer_party_seats({ count: 3 }));
    expect(text).toContain(m.form_answer_party_guests({ names: 'Grace Hopper, Alan Turing' }));
  });

  it('says nothing for one seat or an answer from before seats', () => {
    const body = render([submission({ seats: 1 }), submission({ id: 's2' })]);
    expect(body.querySelector('[data-testid="answer-seats"]')).toBeNull();
  });
});
