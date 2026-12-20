import { apiKeyMatches } from './api-key-matches';

describe('apiKeyMatches', () => {
  it('matches only the exact key', () => {
    expect(apiKeyMatches('secret-key', 'secret-key')).toBe(true);
    expect(apiKeyMatches('secret-key', 'secret-kez')).toBe(false);
    expect(apiKeyMatches('secret-key', 'secret-key-longer')).toBe(false);
    expect(apiKeyMatches('secret-key', 'secret')).toBe(false);
  });

  it('is closed: an unset or empty configured key matches nothing, not even an empty one', () => {
    expect(apiKeyMatches(undefined, undefined)).toBe(false);
    expect(apiKeyMatches('', '')).toBe(false);
    expect(apiKeyMatches('', 'anything')).toBe(false);
  });

  it('refuses a missing presented key', () => {
    expect(apiKeyMatches('secret-key', undefined)).toBe(false);
    expect(apiKeyMatches('secret-key', '')).toBe(false);
  });
});
