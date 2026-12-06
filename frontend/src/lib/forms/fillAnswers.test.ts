import { m } from '$lib/paraglide/messages';
import type { FormItem } from './api';
import {
  allRequiredAnswered,
  editedAnswers,
  firstMissingAnswer,
  initialSelections,
  isItemAnswered,
  isOrderEmpty,
  missingAnswerMessage,
  pricedQuestionsAwaitingAnswer,
  selectionsFromAnswers,
  visibleAnswers,
  visibleItems,
} from './fillAnswers';

const q = (over: Partial<FormItem> & { id: string }): FormItem => ({
  label: over.id,
  required: false,
  type: 'short_text',
  ...over,
});

describe('initialSelections', () => {
  it('gives each type the empty shape its inputs bind to', () => {
    const selections = initialSelections([
      q({ id: 't' }),
      q({ id: 'm', type: 'multiple_choice' }),
      q({ id: 'g', type: 'matrix_multiple', rows: ['r1'] }),
      q({ id: 's', type: 'matrix_single', rows: ['r1'] }),
    ]);
    expect(selections).toEqual({ t: '', m: [], g: { r1: [] }, s: { r1: '' } });
  });
});

describe('isItemAnswered and firstMissingAnswer agree', () => {
  // The defect the extraction closed: the bar counted a 0 as answered and the button refused it.
  it('counts 0 on a linear scale as an answer, on both sides', () => {
    const scale = q({ id: 'n', type: 'linear_scale', required: true });
    expect(isItemAnswered(scale, 0)).toBe(true);
    expect(firstMissingAnswer([scale], { n: 0 }, true)).toBeNull();
  });

  it('names the first required question left empty, and skips optional ones', () => {
    const items = [q({ id: 'a' }), q({ id: 'b', required: true, label: 'Nom' })];
    expect(firstMissingAnswer(items, { a: '', b: '' }, true)).toEqual({
      itemId: 'b',
      kind: 'answer',
      label: 'Nom',
    });
  });

  it('asks for a selection on an empty choice list', () => {
    const items = [q({ id: 'm', type: 'multiple_choice', required: true })];
    expect(firstMissingAnswer(items, { m: [] }, true)?.kind).toBe('select');
  });

  // D5 (decided 2026-11-06): a required grid wants ONE row, unless it asks for every row.
  it('takes a required grid answered by one row', () => {
    const item = q({ id: 'g', type: 'matrix_single', required: true, rows: ['r1', 'r2'] });
    expect(firstMissingAnswer([item], { g: { r1: 'x', r2: '' } }, true)).toBeNull();
    expect(isItemAnswered(item, { r1: 'x', r2: '' })).toBe(true);
    expect(firstMissingAnswer([item], { g: { r1: '', r2: '' } }, true)).toEqual({
      itemId: 'g',
      kind: 'matrix',
      label: 'g',
    });
  });

  it('names the row left empty of a grid that asks for every row', () => {
    const item = q({
      id: 'g',
      type: 'matrix_single',
      required: true,
      rows: ['r1', 'r2'],
      requireEveryRow: true,
    });
    expect(firstMissingAnswer([item], { g: { r1: 'x', r2: '' } }, true)).toEqual({
      itemId: 'g',
      kind: 'row',
      label: 'g',
      row: 'r2',
    });
    expect(isItemAnswered(item, { r1: 'x', r2: '' })).toBe(false);
  });

  it('holds a REQUIRED priced grid on its own card until one unit is ordered', () => {
    const grid = q({ id: 'pg', type: 'product_grid', required: true, label: 'Sweat' });
    expect(initialSelections([grid])).toEqual({ pg: {} });
    expect(isItemAnswered(grid, {})).toBe(false);
    expect(isItemAnswered(grid, { 'r:c': 0 })).toBe(false);
    const missing = firstMissingAnswer([grid], { pg: {} }, true);
    expect(missing).toEqual({ itemId: 'pg', kind: 'grid', label: 'Sweat' });
    expect(missingAnswerMessage(missing!)).toBe(m.form_view_error_grid_empty({ label: 'Sweat' }));
    expect(isItemAnswered(grid, { 'r:c': 2 })).toBe(true);
    expect(firstMissingAnswer([grid], { pg: { 'r:c': 2 } }, true)).toBeNull();
    expect(visibleAnswers([grid], { pg: {} })).toEqual({});
    expect(visibleAnswers([grid], { pg: { 'r:c': 2 } })).toEqual({ pg: { 'r:c': 2 } });
  });

  it('sends a form whose grids are all OPTIONAL and empty: no rule over the whole order', () => {
    const sweat = q({ id: 'sweat', type: 'product_grid', label: 'Sweat' });
    const veste = q({ id: 'veste', type: 'product_grid', label: 'Veste' });
    const name = q({ id: 'nom', type: 'short_text', required: true, label: 'Nom' });
    const items = [name, sweat, veste];
    const empty = initialSelections(items);
    expect(firstMissingAnswer(items, empty, true)).toEqual({
      itemId: 'nom',
      kind: 'answer',
      label: 'Nom',
    });
    const named = { ...empty, nom: 'Ada' };
    expect(firstMissingAnswer(items, named, true)).toBeNull();
    expect(allRequiredAnswered(items, named, true)).toBe(true);
    expect(visibleAnswers(items, named)).toEqual({ nom: 'Ada' });
  });

  it('a required grid is not rescued by an order in another grid', () => {
    const sweat = q({ id: 'sweat', type: 'product_grid', label: 'Sweat' });
    const veste = q({ id: 'veste', type: 'product_grid', required: true, label: 'Veste' });
    const sweatOnly = { sweat: { 'r:c': 1 }, veste: {} };
    expect(firstMissingAnswer([sweat, veste], sweatOnly, true)).toEqual({
      itemId: 'veste',
      kind: 'grid',
      label: 'Veste',
    });
    expect(allRequiredAnswered([sweat, veste], sweatOnly, true)).toBe(false);
    expect(allRequiredAnswered([sweat, veste], { sweat: {}, veste: { 'r:c': 1 } }, true)).toBe(
      true
    );
  });

  it('never demands a required grid hidden by an answer condition', () => {
    const want = q({
      id: 'want',
      type: 'single_choice',
      label: 'Une veste ?',
      options: [{ id: 'oui', label: 'Oui', priceModifier: 0 }],
    });
    const veste = q({
      id: 'veste',
      type: 'product_grid',
      required: true,
      label: 'Veste',
      showIf: { answer: { questionId: 'want', optionIds: ['oui'] } },
    });
    const items = [want, veste];
    const none = { want: '', veste: {} };
    expect(firstMissingAnswer(visibleItems(items, none), none, true)).toBeNull();
    const yes = { want: 'oui', veste: {} };
    expect(firstMissingAnswer(visibleItems(items, yes), yes, true)).toMatchObject({
      itemId: 'veste',
    });
  });

  // [LEGACY] An estate older than each grid's switch (`gridRequiredSwitchOn` false): it stores every
  // grid required and means nothing by it, and refuses an EMPTY ORDER across the visible grids.
  it("before the switch, ignores a grid's flag and holds the empty order instead", () => {
    const sweat = q({ id: 'sweat', type: 'product_grid', label: 'Sweat' });
    const veste = q({ id: 'veste', type: 'product_grid', required: true, label: 'Veste' });
    const items = [sweat, veste];
    const empty = { sweat: {}, veste: {} };
    const missing = firstMissingAnswer(items, empty, false);
    expect(missing).toEqual({ itemId: null, kind: 'order' });
    expect(missingAnswerMessage(missing!)).toBe(m.form_view_error_order_empty());
    expect(isOrderEmpty(items, empty)).toBe(true);
    expect(allRequiredAnswered(items, empty, false)).toBe(false);
    // One unit in EITHER grid sends - the required flag of the other is not read.
    const sweatOnly = { sweat: { 'r:c': 1 }, veste: {} };
    expect(firstMissingAnswer(items, sweatOnly, false)).toBeNull();
    expect(allRequiredAnswered(items, sweatOnly, false)).toBe(true);
    // A form without a grid has no order to hold; a required question still comes first.
    const name = q({ id: 'nom', required: true, label: 'Nom' });
    expect(firstMissingAnswer([name], { nom: 'Ada' }, false)).toBeNull();
    expect(firstMissingAnswer([name, ...items], { nom: '', ...empty }, false)).toMatchObject({
      itemId: 'nom',
    });
    // A hidden grid is out of the order, as before.
    expect(isOrderEmpty([], {})).toBe(false);
  });

  it('asks to update the app for a required question of a type it does not know', () => {
    const item = q({ id: 'p', type: 'gift_card', required: true, label: 'Carte' });
    expect(firstMissingAnswer([item], { p: { a: 1 } }, true)).toEqual({
      itemId: 'p',
      kind: 'update',
      label: 'Carte',
    });
  });
});

describe('visibleItems', () => {
  const items = [
    q({ id: 'menu', type: 'single_choice' }),
    q({ id: 'veg', showIf: { answer: { questionId: 'menu', optionIds: ['v'] } } }),
    q({ id: 'legacy', dependsOn: 'menu', dependsValue: 'v' }),
  ];

  it('shows a conditional question only on the answer it waits for', () => {
    expect(visibleItems(items, { menu: 'm' }).map((i) => i.id)).toEqual(['menu']);
    expect(visibleItems(items, { menu: 'v' }).map((i) => i.id)).toEqual(['menu', 'veg', 'legacy']);
  });

  it('hides what the server hid, and what depends on it', () => {
    expect(visibleItems(items, { menu: 'v' }, new Set(['menu'])).map((i) => i.id)).toEqual([]);
  });

  it('sends only the answers to visible questions', () => {
    const shown = visibleItems(items, { menu: 'm', veg: 'stale' });
    expect(visibleAnswers(shown, { menu: 'm', veg: 'stale' })).toEqual({ menu: 'm' });
  });
});

describe('pricedQuestionsAwaitingAnswer', () => {
  // Mi 9T, v1.2.9-alpha.3: "Combinaison indisponible" before any answer was chosen.
  const formation = q({ id: 'formation', type: 'single_choice', required: true });
  const promo = q({ id: 'promo', type: 'single_choice' });

  it('a required priced question left blank has chosen no cell yet', () => {
    const pending = pricedQuestionsAwaitingAnswer([formation, promo], ['formation', 'promo'], {
      formation: '',
      promo: '',
    });
    expect([...pending]).toEqual(['formation']);
  });

  it('an answer, an optional blank, a hidden or an unpriced question awaits nothing', () => {
    expect(
      pricedQuestionsAwaitingAnswer([formation], ['formation'], { formation: 'icm' }).size
    ).toBe(0);
    expect(pricedQuestionsAwaitingAnswer([promo], ['promo'], { promo: '' }).size).toBe(0);
    expect(pricedQuestionsAwaitingAnswer([], ['formation'], { formation: '' }).size).toBe(0);
    expect(pricedQuestionsAwaitingAnswer([formation], [], { formation: '' }).size).toBe(0);
  });
});

describe('visibleAnswers sends only what is answered (D1, D3)', () => {
  it('leaves out empty questions and a grid with no answered row, and strips empty rows', () => {
    const items = [
      q({ id: 't' }),
      q({ id: 'm', type: 'multiple_choice' }),
      q({ id: 'n', type: 'linear_scale' }),
      q({ id: 'g', type: 'matrix_single', rows: ['r1', 'r2'] }),
      q({ id: 'e', type: 'matrix_multiple', rows: ['r1'] }),
    ];
    const sent = visibleAnswers(items, {
      t: '',
      m: [],
      n: 0,
      g: { r1: 'c1', r2: '' },
      e: { r1: [] },
    });
    expect(sent).toEqual({ n: 0, g: { r1: 'c1' } });
  });

  it('sends no key for a form of many unanswered questions', () => {
    const items = Array.from({ length: 80 }, (_, i) => q({ id: `q${i}` }));
    expect(visibleAnswers(items, initialSelections(items))).toEqual({});
  });
});

describe('editedAnswers', () => {
  it('sends the visible answers less the locked questions, which the server keeps', () => {
    const items = [q({ id: 't' }), q({ id: 'meal', type: 'single_choice' })];
    expect(editedAnswers(items, { t: 'new', meal: 'o-meal' }, ['meal'])).toEqual({ t: 'new' });
    expect(editedAnswers(items, { t: 'new', meal: 'o-meal' }, [])).toEqual({
      t: 'new',
      meal: 'o-meal',
    });
  });

  it('sends no key for a question the person cleared, which the server stores as no answer', () => {
    // "Effacer ma reponse" leaves `''` (and the comment emptied): the edit simply omits the question.
    const items = [
      q({ id: 't' }),
      q({
        id: 'size',
        type: 'single_choice',
        allowComment: true,
        options: [{ id: 's', label: 'S', priceModifier: 0 }],
      }),
    ];
    expect(editedAnswers(items, { t: 'x', size: '', 'size#comment': '' }, [])).toEqual({ t: 'x' });
  });
});

describe('selectionsFromAnswers', () => {
  it('seeds the rows a stored grid answer left out, so every row input binds', () => {
    const items = [q({ id: 'g', type: 'matrix_single', rows: ['r1', 'r2'] }), q({ id: 't' })];
    expect(selectionsFromAnswers(items, { g: { r1: 'c1' } })).toEqual({
      g: { r1: 'c1', r2: '' },
      t: '',
    });
  });
});

describe('the comment and "Autre" texts of a choice question', () => {
  const colour = q({
    id: 'c',
    type: 'single_choice',
    allowComment: true,
    options: [
      { id: 'red', label: 'Rouge', priceModifier: 0 },
      { id: 'oth', label: 'Autre', priceModifier: 0, other: true },
    ],
  });
  const plain = q({
    id: 'p',
    type: 'single_choice',
    options: [{ id: 'a', label: 'A', priceModifier: 0 }],
  });

  it('sends the comment and the text typed beside a picked "Autre", trimmed', () => {
    expect(
      visibleAnswers([colour], { c: 'oth', 'c#other': ' Vert ', 'c#comment': ' merci ' })
    ).toEqual({ c: 'oth', 'c#other': 'Vert', 'c#comment': 'merci' });
  });

  it('leaves out a text left behind by a changed mind, and blank ones', () => {
    expect(visibleAnswers([colour], { c: 'red', 'c#other': 'Vert', 'c#comment': '  ' })).toEqual({
      c: 'red',
    });
  });

  it('sends no comment for a question that takes none', () => {
    expect(visibleAnswers([plain], { p: 'a', 'p#comment': 'x' })).toEqual({ p: 'a' });
  });

  it('keeps a comment given with no answer, as the question itself is optional', () => {
    expect(visibleAnswers([colour], { c: '', 'c#comment': 'seulement ca' })).toEqual({
      'c#comment': 'seulement ca',
    });
  });

  it('leaves the text of a locked question out of an edit, as the question itself', () => {
    const answers = { c: 'oth', 'c#other': 'Vert', 'c#comment': 'hi' };
    expect(editedAnswers([colour], answers, ['c'])).toEqual({ 'c#comment': 'hi' });
  });

  it('reads the texts back from a stored answer', () => {
    expect(selectionsFromAnswers([colour], { c: 'oth', 'c#other': 'Vert' })).toMatchObject({
      c: 'oth',
      'c#other': 'Vert',
    });
  });
});

describe('the format of a short answer', () => {
  const age = q({ id: 'age', label: 'Age', format: 'number', min: 16, max: 99 });
  const tel = q({ id: 'tel', label: 'Tel', format: 'phone' });

  it('holds the send on an answer that does not fit, required or not', () => {
    expect(firstMissingAnswer([age], { age: 'oui' }, true)).toMatchObject({
      itemId: 'age',
      kind: 'format',
      problem: 'not_a_number',
    });
    expect(firstMissingAnswer([age], { age: '12' }, true)).toMatchObject({
      kind: 'format',
      problem: 'below_min',
      min: 16,
      max: 99,
    });
  });

  it('lets a fitting answer and a blank one through', () => {
    expect(firstMissingAnswer([age, tel], { age: '21', tel: '06 12 34 56 78' }, true)).toBeNull();
    expect(firstMissingAnswer([age, tel], { age: '', tel: '' }, true)).toBeNull();
  });

  it('says what is wrong with the bound it broke', () => {
    const missing = firstMissingAnswer([age], { age: '120' }, true)!;
    expect(missingAnswerMessage(missing)).toBe(
      m.form_view_error_format_max({ label: 'Age', max: 99 })
    );
  });

  it('judges a required blank as missing, not as a format fault', () => {
    expect(firstMissingAnswer([{ ...age, required: true }], { age: '' }, true)).toMatchObject({
      kind: 'answer',
    });
  });
});
