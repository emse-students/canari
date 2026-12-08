import { describe, expect, it } from 'vitest';
import { hidesPhoneHeader } from './places';

describe('hidesPhoneHeader', () => {
  it('hides the Canari bar on the Mail tab, whose folder title is the page header', () => {
    expect(hidesPhoneHeader('/mail')).toBe(true);
    expect(hidesPhoneHeader('/mail/abc123')).toBe(true);
  });

  it('keeps it on every other tab, and on a path that only starts with the letters', () => {
    expect(hidesPhoneHeader('/posts')).toBe(false);
    expect(hidesPhoneHeader('/chat')).toBe(false);
    expect(hidesPhoneHeader('/mailing')).toBe(false);
  });
});
