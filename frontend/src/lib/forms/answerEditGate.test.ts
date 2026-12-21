import { describe, expect, it } from 'vitest';
import { offersAnswerEdit } from './answerEditGate';

describe('offersAnswerEdit', () => {
  const form = { allowAnswerEdit: true, anonymous: false };

  it('offers the change on a form that allows it, to a signed-in caller', () => {
    expect(offersAnswerEdit(form, true)).toBe(true);
  });

  it('never offers it on a form that does not allow it, an anonymous one, or signed out', () => {
    expect(offersAnswerEdit({ ...form, allowAnswerEdit: false }, true)).toBe(false);
    expect(offersAnswerEdit({}, true)).toBe(false);
    expect(offersAnswerEdit({ ...form, anonymous: true }, true)).toBe(false);
    expect(offersAnswerEdit(form, false)).toBe(false);
  });
});
