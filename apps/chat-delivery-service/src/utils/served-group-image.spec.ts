/// <reference types="jest" />

import { servedGroupImageAt, servedGroupImageMediaId } from './served-group-image';

describe('served group picture', () => {
  it('a sealed picture is never served by id, a public one is', () => {
    expect(servedGroupImageMediaId({ imageMediaId: 'm', imageSealed: true })).toBeNull();
    expect(servedGroupImageMediaId({ imageMediaId: 'm', imageSealed: false })).toBe('m');
  });

  it('the date is served as a number (the bigint column reads as a string), null when undated', () => {
    expect(servedGroupImageAt({ imageAt: '1798658303229' })).toBe(1798658303229);
    expect(servedGroupImageAt({ imageAt: null })).toBeNull();
    expect(servedGroupImageAt({})).toBeNull();
  });

  it('a date that is not a time is not served', () => {
    expect(servedGroupImageAt({ imageAt: 'abc' })).toBeNull();
    expect(servedGroupImageAt({ imageAt: '-5' })).toBeNull();
  });
});
