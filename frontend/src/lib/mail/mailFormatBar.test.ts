import { describe, expect, it } from 'vitest';
import { applyMailFormat, type MailFormat } from './mailFormatBar';

describe('applyMailFormat', () => {
  it.each<[string, string, number, number, MailFormat, string, string]>([
    ['bold wraps the selection', 'a word b', 2, 6, 'bold', 'a **word** b', 'word'],
    ['italic wraps the selection', 'a word b', 2, 6, 'italic', 'a *word* b', 'word'],
    ['bold at the cursor opens an empty pair', 'ab', 1, 1, 'bold', 'a****b', ''],
    ['inline code on one line', 'run ls now', 4, 6, 'code', 'run `ls` now', 'ls'],
    ['a fence when the selection spans lines', 'x\ny', 0, 3, 'code', '```\nx\ny\n```', 'x\ny'],
    [
      'a link keeps the selection as its label',
      'see here',
      4,
      8,
      'link',
      'see [here](https://)',
      'https://',
    ],
    ['an empty link has an empty label', 'x', 1, 1, 'link', 'x[](https://)', 'https://'],
  ])('%s', (_name, text, start, end, format, expected, selected) => {
    const edit = applyMailFormat(text, start, end, format);
    expect(edit.text).toBe(expected);
    expect(edit.text.slice(edit.start, edit.end)).toBe(selected);
  });

  it('a list prefixes every touched line, and a second press undoes it', () => {
    const once = applyMailFormat('a\nb\nc', 2, 3, 'list');
    expect(once.text).toBe('a\n- b\nc');
    expect(applyMailFormat(once.text, once.start, once.end, 'list').text).toBe('a\nb\nc');
    expect(applyMailFormat('a\nb\nc', 0, 5, 'list').text).toBe('- a\n- b\n- c');
  });

  it('a quote prefixes the line of the cursor', () => {
    expect(applyMailFormat('one\ntwo', 5, 5, 'quote').text).toBe('one\n> two');
  });
});
