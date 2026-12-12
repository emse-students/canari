import { describe, expect, it } from 'vitest';
import { wholeConfirmText } from './mailWholeConfirm';

describe('wholeConfirmText', () => {
  it('names N for a delete and a trash', () => {
    expect(wholeConfirmText('delete', 1234)).toContain('1234');
    expect(wholeConfirmText('trash', 777)).toContain('777');
  });

  it('asks nothing for the reversible actions', () => {
    for (const a of ['archive', 'read', 'unread', 'move', 'flag', 'spam']) {
      expect(wholeConfirmText(a, 500)).toBeNull();
    }
  });
});
