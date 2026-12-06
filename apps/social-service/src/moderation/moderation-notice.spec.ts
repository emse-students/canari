import { composeActReason, splitReason } from './moderation-notice';

describe('composeActReason - the journal shape splitReason reads back', () => {
  it.each([
    ['harassment', 'said more', 'harassment: said more', 'harassment', 'said more'],
    ['spam', undefined, 'spam', 'spam', null],
    [undefined, 'just words', ': just words', null, 'just words'],
    // Words that start like a code are still words, never a code.
    [undefined, 'other: x', ': other: x', null, 'other: x'],
    ['other', '   ', 'other', 'other', null],
  ])('%s + %s', (code, note, composed, readCode, readNote) => {
    expect(composeActReason(code, note)).toBe(composed);
    expect(splitReason(composed as string)).toEqual({ code: readCode, note: readNote });
  });

  it('gives no reason when neither a code nor words were given', () => {
    expect(composeActReason()).toBeUndefined();
    expect(composeActReason(null, '  ')).toBeUndefined();
    expect(splitReason(composeActReason() ?? null)).toEqual({ code: null, note: null });
  });
});
