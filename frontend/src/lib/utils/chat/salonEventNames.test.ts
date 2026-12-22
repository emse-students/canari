import { describe, expect, it } from 'vitest';
import { shouldRereadNames } from './salonEventNames';

describe('shouldRereadNames', () => {
  it('re-reads for a rename carrying the plaintext name', () => {
    expect(shouldRereadNames({ name: 'general' })).toBe(true);
  });

  it('re-reads for an id-only event, the shape the server will send once it carries no names', () => {
    expect(shouldRereadNames({})).toBe(true);
  });

  it('does not re-read for an access change carrying only a verdict or a policy', () => {
    expect(shouldRereadNames({ viewerCanWrite: false })).toBe(false);
    expect(shouldRereadNames({ writePolicy: 'managers' })).toBe(false);
  });

  it('re-reads when a name rides with a verdict', () => {
    expect(shouldRereadNames({ name: 'general', viewerCanWrite: true })).toBe(true);
  });
});
