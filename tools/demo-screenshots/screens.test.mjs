import { describe, expect, test } from 'bun:test';
import { SCREENS, centerOfText, rowRead, textShown } from './screens.mjs';

describe('the page-side snippets of the screens', () => {
  test('every snippet is valid JavaScript once the template literal has written it', () => {
    for (const code of [rowRead('Alex'), centerOfText('Alex'), textShown('Alex'), ...SCREENS.map((s) => s.proof).filter(Boolean)]) {
      expect(() => new Function(`return ${code}`)).not.toThrow();
    }
  });

  test('the unread proof keeps its escapes: a newline split and a digits-only line', () => {
    const code = rowRead('Alex');
    expect(code).toContain("split('\\n')");
    expect(code).toContain('/^\\d+$/');
  });
});
