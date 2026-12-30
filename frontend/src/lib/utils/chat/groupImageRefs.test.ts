import { beforeEach, describe, expect, it } from 'vitest';
import {
  forgetGroupImageRefs,
  groupImageRefOf,
  groupImageRefsReady,
  mediaRefOfGroupImage,
  rememberGroupImageRef,
  syncGroupImageRefs,
} from './groupImageRefs.svelte';

const REF = { key: 'a'.repeat(64), iv: 'b'.repeat(24), mimeType: 'image/jpeg', size: 3 };
const OTHER = { ...REF, key: 'c'.repeat(64), width: 4, height: 5 };

beforeEach(() => forgetGroupImageRefs());

describe('the group picture key registry', () => {
  it('holds what a frame remembered until a sync says no row holds it', () => {
    rememberGroupImageRef('g1', 'm1', REF);
    expect(groupImageRefOf('g1', 'm1')).toEqual(REF);
    syncGroupImageRefs([{ id: 'g1', imageMediaId: 'm2', imageRef: OTHER }]);
    expect(groupImageRefOf('g1', 'm1')).toBeUndefined();
    expect(groupImageRefOf('g1', 'm2')).toEqual(OTHER);
  });

  it('a sync replaces a changed key and ignores a public or empty row', () => {
    rememberGroupImageRef('g1', 'm1', REF);
    syncGroupImageRefs([
      { id: 'g1', imageMediaId: 'm1', imageRef: OTHER },
      { id: 'g2', imageMediaId: 'pub', imageRef: undefined },
      { id: 'g3', imageMediaId: null, imageRef: REF },
    ]);
    expect(groupImageRefOf('g1', 'm1')).toEqual(OTHER);
    expect(groupImageRefOf('g2', 'pub')).toBeUndefined();
  });

  // THE CROSS-GROUP OVERWRITE the review named: the registry is keyed by group AND media id, so a
  // frame in group X that names group Y's media id with a key of its own leaves Y's key alone.
  it("a key stated in one group never replaces another group's key for the same media id", () => {
    rememberGroupImageRef('y', 'shared-id', REF);
    rememberGroupImageRef('x', 'shared-id', OTHER);
    expect(groupImageRefOf('y', 'shared-id')).toEqual(REF);
    expect(groupImageRefOf('x', 'shared-id')).toEqual(OTHER);
  });

  it('is ready only once the rows were read, and not any more after a forget', () => {
    expect(groupImageRefsReady()).toBe(false);
    syncGroupImageRefs([]);
    expect(groupImageRefsReady()).toBe(true);
    forgetGroupImageRefs();
    expect(groupImageRefsReady()).toBe(false);
  });

  it('forget empties it, and the attachment ref carries the key material', () => {
    rememberGroupImageRef('g1', 'm1', OTHER);
    expect(mediaRefOfGroupImage('m1', OTHER)).toMatchObject({
      type: 'image',
      mediaId: 'm1',
      key: OTHER.key,
      width: 4,
      height: 5,
    });
    forgetGroupImageRefs();
    expect(groupImageRefOf('g1', 'm1')).toBeUndefined();
  });
});
