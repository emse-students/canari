import { describe, expect, test } from 'bun:test';
import { SCREENS, centerOfText, fr, rowRead, textShown } from './screens.mjs';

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

  test('a screen waits for a text read from the French catalogue, and an unknown key is refused', () => {
    expect(fr('calendar_heading')).toBeString();
    expect(() => fr('no_such_message_key')).toThrow('not in messages/fr.json');
    for (const s of SCREENS) expect(s.ready.length).toBeGreaterThan(0);
  });
});
