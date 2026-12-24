import { describe, expect, it } from 'vitest';
import {
  clampPage,
  confirmationOf,
  pageIndexOf,
  pageIndexOfRefusal,
  pagesOf,
  resolvePage,
} from './formPages';
import { isFormBlock, newFormBlock, questionItemsOf } from './formBlocks';

const q = (id: string) => ({ id, type: 'short_text' });
const section = (id: string) => ({ id, type: 'section_block' });
const confirmation = { id: 'c', type: 'confirmation_block' };

describe('pagesOf - G-SECTIONS', () => {
  it('a form with no section is one page, the confirmation message in none', () => {
    const pages = pagesOf([q('a'), q('b'), confirmation]);
    expect(pages).toHaveLength(1);
    expect(pages[0].items.map((i) => i.id)).toEqual(['a', 'b']);
    expect(pages[0].section).toBeNull();
  });

  it('cuts at each section: the leading items, then one page per section', () => {
    const pages = pagesOf([q('a'), section('s1'), q('b'), q('c'), section('s2'), q('d')]);
    expect(pages.map((p) => [p.section?.id ?? null, p.items.map((i) => i.id)])).toEqual([
      [null, ['a']],
      ['s1', ['b', 'c']],
      ['s2', ['d']],
    ]);
  });

  it('a form that opens on a section has no empty leading page; an empty section has no page either', () => {
    expect(pagesOf([section('s1'), q('a')]).map((p) => p.key)).toEqual(['s1']);
    expect(pagesOf([q('a'), section('s1')]).map((p) => p.key)).toEqual(['first']);
  });

  it('finds the page of an item or of a section, and -1 for a stranger', () => {
    const pages = pagesOf([q('a'), section('s1'), q('b')]);
    expect(pageIndexOf(pages, 'a')).toBe(0);
    expect(pageIndexOf(pages, 'b')).toBe(1);
    expect(pageIndexOf(pages, 's1')).toBe(1);
    expect(pageIndexOf(pages, 'zzz')).toBe(-1);
  });

  it('keeps the page inside the range when a condition removed a page', () => {
    expect(clampPage(3, 2)).toBe(1);
    expect(clampPage(-1, 2)).toBe(0);
    expect(clampPage(1, 2)).toBe(1);
  });
});

describe('the new blocks are blocks - G-SECTIONS, G-CONFIRM', () => {
  it('neither is a question, and the confirmation is found', () => {
    expect(isFormBlock(section('s'))).toBe(true);
    expect(isFormBlock(confirmation)).toBe(true);
    expect(questionItemsOf([q('a'), section('s'), confirmation])).toHaveLength(1);
    expect(confirmationOf([q('a'), confirmation])).toBe(confirmation);
    expect(confirmationOf([q('a')])).toBeNull();
    expect(confirmationOf(undefined)).toBeNull();
  });

  it('a new section or confirmation starts with an empty paragraph, like a text block', () => {
    expect(newFormBlock('section_block')).toMatchObject({ type: 'section_block', description: '' });
    expect(newFormBlock('confirmation_block')).toMatchObject({
      type: 'confirmation_block',
      description: '',
    });
  });
});

describe('the reader is tracked by page key - nit 1', () => {
  const pages = (...ids: string[]) =>
    pagesOf(ids.flatMap((id) => (id.startsWith('s') ? [section(id), q(`${id}q`)] : [q(id)])));

  it('stays on the same page when an EARLIER page appears or goes', () => {
    const three = pages('a', 's1', 's2');
    expect(resolvePage(three, 's2', 2)).toBe(2);
    const fewer = pages('a', 's2'); // s1 was hidden by a condition
    expect(resolvePage(fewer, 's2', 2)).toBe(1);
    const more = pages('a', 's0', 's1', 's2');
    expect(resolvePage(more, 's2', 2)).toBe(3);
  });

  it('a null key is the first page; a vanished page falls back to the clamped last index', () => {
    const two = pages('a', 's1');
    expect(resolvePage(two, null, 5)).toBe(0);
    expect(resolvePage(two, 'gone', 5)).toBe(1);
    expect(resolvePage(two, 'gone', 0)).toBe(0);
  });
});

describe('a page with no item is dropped - nit 2', () => {
  it('a section with nothing under it, or with its items hidden, is no page', () => {
    expect(pagesOf([q('a'), section('s1'), section('s2'), q('b')]).map((p) => p.key)).toEqual([
      'first',
      's2',
    ]);
    expect(pagesOf([q('a'), section('s1')]).map((p) => p.key)).toEqual(['first']);
    expect(pagesOf([section('s1')]).map((p) => p.key)).toEqual(['first']);
    expect(pagesOf([]).map((p) => p.key)).toEqual(['first']);
  });
});

describe('the page of a refusal - nit 5', () => {
  const pages = pagesOf([q('a'), section('s1'), q('b')]);
  it('only the two refusals that name one question point at its page', () => {
    expect(pageIndexOfRefusal(pages, 'FORM_ANSWER_FORMAT_INVALID', 'b')).toBe(1);
    expect(pageIndexOfRefusal(pages, 'FORM_BLOCK_INVALID', 'a')).toBe(0);
    expect(pageIndexOfRefusal(pages, 'FORM_CLOSED', 'b')).toBe(-1);
    expect(pageIndexOfRefusal(pages, 'FORM_ANSWER_FORMAT_INVALID', null)).toBe(-1);
    expect(pageIndexOfRefusal(pages, 'FORM_ANSWER_FORMAT_INVALID', 'zzz')).toBe(-1);
  });
});
