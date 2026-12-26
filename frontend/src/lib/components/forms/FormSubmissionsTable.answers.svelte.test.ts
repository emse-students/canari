// @vitest-environment happy-dom
/**
 * THE RESPONSES TABLE ACTUALLY SHOWS THE ANSWERS, WHICH IS THE ONE THING READING IT CANNOT PROVE.
 *
 * `submissionTable.ts` decides which questions become columns and `answerText.ts` reads a stored
 * value; both have their own unit tests and both can be perfectly right while the screen shows
 * nothing. What is asserted here is the rendering between them: that a chosen column arrives as a
 * header AND a cell, that a question no column could hold is reachable in the panel, that the panel
 * is shut until somebody opens it, and that the row spanning the table spans ALL of it.
 *
 * THE COLSPAN IS THE CASE THAT CANNOT BE SEEN BY READING EITHER FILE. It is a number written beside
 * a list of columns built somewhere else, so it is correct exactly until a column is added to the
 * header and not to it - and a short colspan does not throw, it silently leaves the panel ending
 * mid-table. It is the arithmetic here that ties the two together.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { FormItem, Submission } from '$lib/forms/api';
import FormSubmissionsTable from './FormSubmissionsTable.svelte';
import { m } from '$lib/paraglide/messages';
import { formatAnonymousAnswerWeek } from '$lib/forms/answerWeek';

const mounted: (() => void)[] = [];

/**
 * HAPPY-DOM LAYS NOTHING OUT: every element reports width 0, so no cell could ever be clipped and the
 * control that depends on it would be disabled in every test whatever the text.
 *
 * These stubs ARE the browser for this file. A cell is clipped past `CELL_CHARS` characters, which
 * is a stand-in for the measurement `reportClipped` makes - and it lives HERE, in the test, rather
 * than in the component, which is the whole point: the app must not know a number like this.
 */
const CELL_CHARS = 25;

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(CELL_CHARS);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return (this.textContent ?? '').trim().length;
  });
});

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const item = (over: Partial<FormItem> = {}): FormItem => ({
  id: 'q1',
  label: 'Question',
  required: false,
  type: 'short_text',
  ...over,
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

function render(
  items: FormItem[],
  submissions: Submission[],
  requiresPayment = true,
  anonymous = false
) {
  const component = mount(FormSubmissionsTable, {
    target: document.body,
    props: {
      formId: 'f1',
      items,
      requiresPayment,
      anonymous,
      submissions,
      deletingId: null,
      onDelete: vi.fn(),
    },
  });
  mounted.push(() => unmount(component));
  flushSync();
  return document.body;
}

/** The table layout only exists from `sm` up; the cards below it are a second subtree. */
function table(): HTMLTableElement {
  const found = document.querySelector('table');
  if (!found) throw new Error('no table rendered');
  return found as HTMLTableElement;
}

/** Opens the first row's answer panel the way a reader does. */
function openFirstPanel() {
  const control = table().querySelector('tbody button') as HTMLButtonElement;
  control.click();
  flushSync();
}

const ASSO = item({
  id: 'asso',
  label: 'Ton asso ?',
  type: 'single_choice',
  options: [
    { id: 'o1', label: "Humani'Mines", priceModifier: 0 },
    { id: 'o2', label: 'BDS', priceModifier: 0 },
  ],
});
const WHY = item({ id: 'why', label: 'Pourquoi ?', type: 'long_text' });

describe('the responses table, rendered', () => {
  it('gives a short question its own column, header and cell', () => {
    render([ASSO], [submission({ answers: { asso: 'o1' } })]);

    const headers = [...table().querySelectorAll('thead th')].map((th) => th.textContent?.trim());
    expect(headers).toContain('Ton asso ?');
    // The cell holds the LABEL, never the stored option id.
    const row = table().querySelector('tbody tr')!.textContent ?? '';
    expect(row).toContain("Humani'Mines");
    expect(row).not.toContain('o1');
  });

  it('says how a paid answer paid, from the stored shape: online stores no method, cash does', () => {
    render(
      [ASSO],
      [
        submission({ id: 'on', paymentStatus: 'paid', totalPaid: 500, paymentMethod: null }),
        submission({ id: 'ca', paymentStatus: 'paid', totalPaid: 500, paymentMethod: 'cash' }),
        submission({ id: 'fr', paymentStatus: 'paid', totalPaid: 0, paymentMethod: null }),
      ]
    );
    const pills = [...table().querySelectorAll('tbody tr')].map((tr) => tr.textContent ?? '');
    expect(pills[0]).toContain('· Lydia');
    expect(pills[1]).toContain('· sur place');
    expect(pills[2]).not.toContain('·');
  });

  it('tells the manager a waiting answer whose person paid over capacity is owed a refund', () => {
    render(
      [ASSO],
      [
        submission({ id: 'w1', paymentStatus: 'waiting', paidTwinOverCapacity: true }),
        submission({ id: 'w2', paymentStatus: 'waiting' }),
      ]
    );
    const rows = [...table().querySelectorAll('tbody tr')].map((tr) => tr.textContent ?? '');
    expect(rows[0]).toContain('remboursement dû');
    expect(rows[1]).not.toContain('remboursement');
  });

  it('gives a paragraph no column, and still shows it in the panel', () => {
    render([WHY], [submission({ answers: { why: 'Parce que le projet porte sur le handicap' } })]);

    const headers = [...table().querySelectorAll('thead th')].map((th) => th.textContent?.trim());
    expect(headers).not.toContain('Pourquoi ?');

    expect(document.body.textContent).not.toContain('porte sur le handicap');
    openFirstPanel();
    expect(document.body.textContent).toContain('Parce que le projet porte sur le handicap');
  });

  it('shows a matrix answer as row/value pairs rather than as JSON', () => {
    const matrix = item({
      id: 'dispo',
      label: 'Disponibilites',
      type: 'matrix_single',
      rows: ['Lundi', 'Mardi'],
      options: [
        { id: 'y', label: 'Oui', priceModifier: 0 },
        { id: 'n', label: 'Non', priceModifier: 0 },
      ],
    });
    render([matrix], [submission({ answers: { dispo: { Lundi: 'y', Mardi: 'n' } } })]);
    openFirstPanel();

    expect(document.body.textContent).toContain('Lundi: Oui; Mardi: Non');
    expect(document.body.textContent).not.toContain('{');
  });

  // A form can have more questions than the table has room for; none of them may be lost.
  it('puts every question past the column cap into the panel', () => {
    const items = Array.from({ length: 5 }, (_, n) =>
      item({ id: `q${n}`, label: `Question ${n}`, type: 'short_text' })
    );
    const answers = Object.fromEntries(items.map((q, n) => [q.id, `Reponse ${n}`]));
    render(items, [submission({ answers })]);

    const headers = [...table().querySelectorAll('thead th')].map((th) => th.textContent?.trim());
    expect(headers).not.toContain('Question 4');

    openFirstPanel();
    expect(document.body.textContent).toContain('Reponse 4');
  });

  it('spans the whole table with the panel, however many columns the form added', () => {
    render([ASSO, WHY], [submission({ answers: { asso: 'o1', why: 'Un texte' } })]);
    openFirstPanel();

    const headerCount = table().querySelectorAll('thead th').length;
    const panelCell = table().querySelector('tbody td[colspan]') as HTMLTableCellElement;
    expect(panelCell.colSpan).toBe(headerCount);
  });

  it('keeps the panel shut until it is opened', () => {
    render([WHY], [submission({ answers: { why: 'Un texte' } })]);
    expect(table().querySelector('tbody td[colspan]')).toBeNull();
    openFirstPanel();
    expect(table().querySelector('tbody td[colspan]')).not.toBeNull();
  });

  // On an ANONYMOUS form: a named form's panel always opens, it holds the manager's review (G-REVIEW).
  it('refuses to open a response that answered nothing', () => {
    render([WHY], [submission({ answers: {} })], true, true);
    const control = table().querySelector('tbody button') as HTMLButtonElement;
    expect(control.disabled).toBe(true);
  });

  it('refuses to open a row whose panel would only repeat its own line', () => {
    render([ASSO], [submission({ answers: { asso: 'o1' } })], true, true);
    const control = table().querySelector('tbody button') as HTMLButtonElement;
    expect(control.disabled).toBe(true);
  });

  // The same row, one answer the cell is clipping: the panel is the only place it can be read in
  // full, so the control comes back. What decides it is the CELL's report - `scrollWidth >
  // clientWidth`, stubbed above - and never the answer's length, which is what the component
  // counted until 2026-09-22 and what gave a reader rows that expanded beside rows that did not.
  it('opens a row again as soon as its cell cannot show an answer in full', () => {
    const libre = item({ id: 'libre', label: 'Ton idee ?', type: 'short_text' });
    render([libre], [submission({ answers: { libre: 'a'.repeat(60) } })]);
    const control = table().querySelector('tbody button') as HTMLButtonElement;
    expect(control.disabled).toBe(false);
  });

  // The cell is bounded by a DIV, not by the cell: `max-width` on a `<td>` is a suggestion under
  // auto table layout and the browser widens it anyway, so the column was never bounded, `truncate`
  // never fired, and the panel repeated a line the reader could already see in full.
  it('bounds an answer column inside the cell, where max-width is honoured', () => {
    render([item({ id: 'asso', label: 'Asso' })], [submission({ answers: { asso: 'BDS' } })]);
    const cell = table().querySelector('tbody td:nth-child(4)') as HTMLElement;
    expect(cell.classList.contains('max-w-48')).toBe(false);
    expect(cell.querySelector('div.max-w-48.truncate')).not.toBeNull();
  });

  // Below `sm` NOTHING is a column, so the same answer that costs the table row its chevron is
  // reachable only through the card's.
  it('keeps the card control where the table row has none', () => {
    render([ASSO], [submission({ answers: { asso: 'o1' } })]);
    const card = document.querySelector('ul.sm\\:hidden > li button') as HTMLButtonElement;
    expect(card.disabled).toBe(false);
  });

  // Below `sm` the same rows are cards, and they are a separate subtree - a change to one that
  // forgets the other is the drift this asserts against.
  it('renders the same response as a card for a phone', () => {
    render([ASSO], [submission({ answers: { asso: 'o2' } })]);
    const cards = document.querySelectorAll('ul.sm\\:hidden > li');
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain('Ada LOVELACE');
  });
});

/**
 * A FILE ANSWER IS A NAME TO DOWNLOAD OR THE WORDS "FILE DELETED" - never its id, and never a column.
 */
describe('the responses table of a form that asks for a file', () => {
  const FILE_ID = '11111111-1111-4111-8111-111111111111';
  const CV = item({ id: 'cv', label: 'Ton CV', type: 'file' });

  it('draws no column for it, and offers the file under its name in the panel', () => {
    render(
      [CV],
      [submission({ answers: { cv: FILE_ID }, fileNames: { [FILE_ID]: 'cv-ada.pdf' } })],
      false
    );
    const headers = [...table().querySelectorAll('thead th')].map((th) => th.textContent?.trim());
    expect(headers).not.toContain('Ton CV');
    openFirstPanel();
    const download = [...table().querySelectorAll('tbody td[colspan] button')].find((b) =>
      b.textContent?.includes('cv-ada.pdf')
    );
    expect(download).toBeDefined();
    expect(document.body.textContent).not.toContain(FILE_ID);
  });

  it('reads a purged file as deleted, with nothing to download', () => {
    render([CV], [submission({ answers: { cv: FILE_ID }, deletedFileIds: [FILE_ID] })], false);
    openFirstPanel();
    const panel = table().querySelector('tbody td[colspan]')!;
    expect(panel.textContent).toContain(m.form_answer_file_deleted());
    // Nothing to download: the only buttons left are the manager's review controls.
    expect(
      [...panel.querySelectorAll('button')].filter(
        (b) => !b.closest('[data-testid="answer-review"]')
      )
    ).toEqual([]);
    expect(document.body.textContent).not.toContain(FILE_ID);
  });
});

/**
 * A FREE FORM DRAWS NEITHER STATUS NOR AMOUNT, and spends the width on a question instead.
 *
 * Both columns are one repeated value when `requiresPayment` is false, and the colspan is the case
 * neither file shows: it is a number written beside a header list that now has two lengths.
 */
describe('the responses table of a form that asks for no money', () => {
  const questions = Array.from({ length: 6 }, (_, n) =>
    item({ id: `q${n}`, label: `Question ${n}`, type: 'short_text' })
  );
  const answers = Object.fromEntries(questions.map((q, n) => [q.id, `Reponse ${n}`]));

  it('draws neither the status column nor the amount one', () => {
    render([ASSO], [submission({ answers: { asso: 'o1' } })], false);
    const headers = [...table().querySelectorAll('thead th')].map((th) => th.textContent?.trim());
    expect(headers).not.toContain(m.form_list_col_status());
    expect(headers).not.toContain(m.form_list_col_amount());
  });

  it('spends the width the two of them cost on a fourth question', () => {
    render(questions, [submission({ answers })], false);
    const headers = [...table().querySelectorAll('thead th')].map((th) => th.textContent?.trim());
    expect(headers).toContain('Question 3');
    expect(headers).not.toContain('Question 4');
  });

  it('is the ONLY reason that fourth question is drawn - a paid form stops at three', () => {
    render(questions, [submission({ answers })], true);
    const headers = [...table().querySelectorAll('thead th')].map((th) => th.textContent?.trim());
    expect(headers).toContain('Question 2');
    expect(headers).not.toContain('Question 3');
  });

  it('still spans the whole table with the panel, two columns shorter', () => {
    render([ASSO, WHY], [submission({ answers: { asso: 'o1', why: 'Un texte' } })], false);
    openFirstPanel();

    const headerCount = table().querySelectorAll('thead th').length;
    const panelCell = table().querySelector('tbody td[colspan]') as HTMLTableCellElement;
    expect(panelCell.colSpan).toBe(headerCount);
  });

  it('shows no payment status on the card either', () => {
    render([ASSO], [submission({ answers: { asso: 'o1' } })], false);
    const card = document.querySelector('ul.sm\\:hidden > li')!;
    expect(card.textContent).not.toContain(m.form_status_free());
  });

  it('opens the panel for a comment left beside a short answer, and shows it under the answer', () => {
    const asso = item({
      ...ASSO,
      allowComment: true,
      options: [
        { id: 'o1', label: "Humani'Mines", priceModifier: 0 },
        { id: 'oth', label: 'Autre', priceModifier: 0, other: true },
      ],
    });
    render(
      [asso],
      [
        submission({
          answers: { asso: 'oth', 'asso#other': 'Club photo', 'asso#comment': 'Merci' },
        }),
      ],
      false
    );
    expect(table().textContent).toContain('Autre: Club photo');
    const control = table().querySelector('tbody button') as HTMLButtonElement;
    expect(control.disabled).toBe(false);
    openFirstPanel();
    expect(table().querySelector('[data-testid="answer-comment"]')?.textContent?.trim()).toBe(
      'Merci'
    );
  });
});

describe("an anonymous form's date, rendered", () => {
  it('reads as the week of the answer, under a week header, never as a day or a time', () => {
    // A Thursday: the week it belongs to began on Monday 2026-11-16.
    const createdAt = '2026-11-19T00:00:00.000Z';
    render([WHY], [submission({ userId: null, createdAt })], false, true);

    const headers = [...table().querySelectorAll('thead th')].map((th) => th.textContent?.trim());
    expect(headers).toContain(m.form_list_col_week());
    expect(headers).not.toContain(m.form_list_col_date());
    const row = table().querySelector('tbody tr')!.textContent ?? '';
    expect(row).toContain(formatAnonymousAnswerWeek(createdAt));
    expect(row).not.toContain('19/11');
    expect(row).not.toMatch(/\d{1,2}:\d{2}/);
  });
});
