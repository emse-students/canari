/**
 * The direct upload of a comment's picture (an estate without `queuedWrites`): encrypted under the
 * caller's token as an `archive` object, and handed on as the comment route's reference - the media
 * fields without the `type` the upload adds.
 */
import { describe, expect, it, vi } from 'vitest';

const uploads = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('$lib/media', () => ({
  MediaService: class {
    encryptAndUpload(...args: unknown[]) {
      uploads.calls.push(args);
      return Promise.resolve({
        type: 'image',
        mediaId: 'm1',
        key: 'k',
        iv: 'i',
        mimeType: 'image/webp',
        size: 3,
        width: 40,
        height: 30,
      });
    }
  },
}));
vi.mock('$lib/stores/auth', () => ({ getToken: () => Promise.resolve('fresh-token') }));

import { uploadCommentPicture } from './commentPicture';

describe('uploadCommentPicture', () => {
  it('uploads the prepared file as an archive object under a fresh token and drops the type', async () => {
    const file = new File([new Uint8Array([1, 2, 3])], 'c.webp', { type: 'image/webp' });
    const ref = await uploadCommentPicture({ file, dims: { width: 40, height: 30 } });
    expect(uploads.calls[0]).toEqual([file, 'fresh-token', { width: 40, height: 30 }, 'archive']);
    expect(ref).toEqual({
      mediaId: 'm1',
      key: 'k',
      iv: 'i',
      mimeType: 'image/webp',
      size: 3,
      width: 40,
      height: 30,
    });
    expect(ref).not.toHaveProperty('type');
  });
});
