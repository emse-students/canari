/**
 * The feed a list request runs: `reels` is the CanaReels viewer, and the shape every installed
 * client sends for it - `kind=reel` with no feed, or `all` - is read as `reels` (the shim in
 * docs/wiki/legacy-compatibility.md). No tab sends `kind`, so no tab is moved by it.
 */
import { listKind } from './list-feed';

describe('listKind', () => {
  it('is always "reel" on the viewer, whatever was asked, and the request\'s own elsewhere', () => {
    expect(listKind({ feed: 'reels', kind: undefined })).toBe('reel');
    expect(listKind({ feed: 'reels', kind: 'post' })).toBe('reel');
    expect(listKind({ feed: 'all', kind: undefined })).toBeUndefined();
    expect(listKind({ feed: 'followed', kind: 'post' })).toBe('post');
  });
});
