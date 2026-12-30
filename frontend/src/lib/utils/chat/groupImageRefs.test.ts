import { beforeEach, describe, expect, it } from 'vitest';
import {
  forgetGroupImageRefs,
  groupImageRefOf,
  mediaRefOfGroupImage,
  rememberGroupImageRef,
  syncGroupImageRefs,
} from './groupImageRefs.svelte';

const REF = { key: 'a'.repeat(64), iv: 'b'.repeat(24), mimeType: 'image/jpeg', size: 3 };
const OTHER = { ...REF, key: 'c'.repeat(64), width: 4, height: 5 };

beforeEach(() => forgetGroupImageRefs());

describe('the group picture key registry', () => {
  it('holds what a frame remembered until a sync says no row holds it', () => {
    rememberGroupImageRef('m1', REF);
    expect(groupImageRefOf('m1')).toEqual(REF);
    syncGroupImageRefs([{ imageMediaId: 'm2', imageRef: OTHER }]);
    expect(groupImageRefOf('m1')).toBeUndefined();
    expect(groupImageRefOf('m2')).toEqual(OTHER);
  });

  it('a sync replaces a changed key and ignores a public or empty row', () => {
    rememberGroupImageRef('m1', REF);
    syncGroupImageRefs([
      { imageMediaId: 'm1', imageRef: OTHER },
      { imageMediaId: 'pub', imageRef: undefined },
      { imageMediaId: null, imageRef: REF },
    ]);
    expect(groupImageRefOf('m1')).toEqual(OTHER);
    expect(groupImageRefOf('pub')).toBeUndefined();
  });

  it('forget empties it, and the attachment ref carries the key material', () => {
    rememberGroupImageRef('m1', OTHER);
    expect(mediaRefOfGroupImage('m1', OTHER)).toMatchObject({
      type: 'image',
      mediaId: 'm1',
      key: OTHER.key,
      width: 4,
      height: 5,
    });
    forgetGroupImageRefs();
    expect(groupImageRefOf('m1')).toBeUndefined();
  });
});
