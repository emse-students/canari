import { occurrenceScopeOf } from './occurrence-scope';

describe('occurrenceScopeOf', () => {
  it('defaults to one and accepts the two scopes', () => {
    expect(occurrenceScopeOf(undefined)).toBe('one');
    expect(occurrenceScopeOf('one')).toBe('one');
    expect(occurrenceScopeOf('following')).toBe('following');
  });

  it('refuses anything else with a typed 400', () => {
    expect(() => occurrenceScopeOf('followng')).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'OCCURRENCE_SCOPE_INVALID' }),
      })
    );
  });
});
