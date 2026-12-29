import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  CreateFormDto,
  FORM_ITEM_OPTIONS_BODY_MAX,
  FORM_ITEM_ROWS_BODY_MAX,
  FORM_ITEMS_BODY_MAX,
  FORM_PAYMENT_METHODS_BODY_MAX,
  FormItemDto,
} from './form.dto';
import { FORM_MAX_QUESTIONS, GRID_MAX_ROWS } from '../answer-bounds';
import { SUPPORTED_QUESTION_TYPES } from './question-types';

/**
 * The array ceilings of a form definition body (the WAF guard used to record them as unbounded):
 * a body AT the ceiling validates, one over is refused by the validator, and each ceiling sits above
 * the product rule whose typed refusal the service keeps answering.
 */
const item = (extra: object = {}) => ({
  label: 'Q',
  required: false,
  type: SUPPORTED_QUESTION_TYPES[0],
  ...extra,
});
const form = (extra: object = {}) => ({
  title: 'T',
  basePrice: 0,
  currency: 'EUR',
  items: [item()],
  ...extra,
});
const failed = (cls: new () => object, body: object) =>
  validateSync(plainToInstance(cls, body)).map((e) => e.property);
const many = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));

describe('form definition body ceilings', () => {
  it('items: the ceiling passes, one over is refused', () => {
    expect(failed(CreateFormDto, form({ items: many(FORM_ITEMS_BODY_MAX, () => item()) }))).toEqual(
      []
    );
    expect(
      failed(CreateFormDto, form({ items: many(FORM_ITEMS_BODY_MAX + 1, () => item()) }))
    ).toContain('items');
  });

  it('payment methods: the ceiling passes, one over is refused', () => {
    const methods = (n: number) => many(n, (i) => `m${i}`);
    expect(
      failed(CreateFormDto, form({ paymentMethods: methods(FORM_PAYMENT_METHODS_BODY_MAX) }))
    ).toEqual([]);
    expect(
      failed(CreateFormDto, form({ paymentMethods: methods(FORM_PAYMENT_METHODS_BODY_MAX + 1) }))
    ).toContain('paymentMethods');
  });

  it('options: the ceiling passes, one over is refused', () => {
    const options = (n: number) => many(n, (i) => ({ label: `o${i}`, priceModifier: 0 }));
    expect(failed(FormItemDto, item({ options: options(FORM_ITEM_OPTIONS_BODY_MAX) }))).toEqual([]);
    expect(
      failed(FormItemDto, item({ options: options(FORM_ITEM_OPTIONS_BODY_MAX + 1) }))
    ).toContain('options');
  });

  it('rows: the ceiling passes, one over is refused', () => {
    const rows = (n: number) => many(n, (i) => `r${i}`);
    expect(failed(FormItemDto, item({ rows: rows(FORM_ITEM_ROWS_BODY_MAX) }))).toEqual([]);
    expect(failed(FormItemDto, item({ rows: rows(FORM_ITEM_ROWS_BODY_MAX + 1) }))).toContain(
      'rows'
    );
  });

  it('questions and rows keep the service its typed refusal for the first form over the product rule', () => {
    expect(FORM_ITEMS_BODY_MAX).toBeGreaterThan(FORM_MAX_QUESTIONS);
    expect(FORM_ITEM_ROWS_BODY_MAX).toBeGreaterThan(GRID_MAX_ROWS);
    expect(
      failed(CreateFormDto, form({ items: many(FORM_MAX_QUESTIONS + 1, () => item()) }))
    ).toEqual([]);
  });

  it('options keep a measured margin over the largest production question (2026-12-29: 10)', () => {
    expect(FORM_ITEM_OPTIONS_BODY_MAX).toBeGreaterThanOrEqual(4 * 10);
  });
});
