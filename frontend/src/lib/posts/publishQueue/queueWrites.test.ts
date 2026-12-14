import { describe, expect, it, vi } from 'vitest';
import type { QueuedPost } from './publishQueueStore';

const enqueued: Array<{ userId: string; post: QueuedPost; files: File[] }> = [];
vi.mock('./publishQueue.svelte', () => ({
  enqueuePost: async (userId: string, post: QueuedPost, files: File[]) => {
    enqueued.push({ userId, post, files });
  },
}));

import { queueComment, queueEdit } from './queueWrites';

const KEPT = {
  type: 'image' as const,
  mediaId: 'kept',
  key: 'k',
  iv: 'i',
  mimeType: 'image/webp',
  size: 1,
};

describe('queueEdit', () => {
  it('records the edit under its own id, with the kept media apart from the new files and their captions', async () => {
    const photo = new File([new Uint8Array([1, 2])], 'a.jpg', { type: 'image/jpeg' });
    const id = await queueEdit('alice', {
      postId: 'p1',
      keep: [KEPT],
      base: { markdown: 'before', mediaIds: ['kept'] },
      payload: { markdown: 'text' },
      files: [{ file: photo, caption: '  a view ' }],
    });
    const { userId, post, files } = enqueued.at(-1)!;
    expect(userId).toBe('alice');
    expect(post).toMatchObject({
      kind: 'edit',
      id,
      postId: 'p1',
      keep: [KEPT],
      base: { markdown: 'before', mediaIds: ['kept'] },
      payload: { markdown: 'text' },
      landing: null,
    });
    expect(post.media).toEqual([{ name: 'a.jpg', type: 'image/jpeg', size: 2, caption: 'a view' }]);
    expect(files).toEqual([photo]);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('queueEdit - a video prepared before the queue', () => {
  it('queues the PREPARED file and its shape instead of the raw one', async () => {
    const raw = new File([new Uint8Array(9)], 'clip.mp4', { type: 'video/mp4' });
    const prepared = new File([new Uint8Array(2)], 'clip.mp4', { type: 'video/mp4' });
    await queueEdit('alice', {
      postId: 'p1',
      keep: [],
      base: { markdown: '', mediaIds: [] },
      payload: { markdown: 't' },
      files: [
        {
          file: raw,
          early: { file: prepared, prepared: { name: 'clip.mp4', type: 'video/mp4', size: 2 } },
        },
      ],
    });
    const { post, files } = enqueued.at(-1)!;
    expect(files).toEqual([prepared]);
    expect(files[0]).not.toBe(raw);
    expect(post.media[0]).toMatchObject({ size: 9, prepared: { size: 2 } });
  });
});

describe('queueComment', () => {
  it('records the comment under a client id with its picture already prepared, so the queue never prepares it again', async () => {
    const picture = new File([new Uint8Array([1, 2, 3])], 'c.webp', { type: 'image/webp' });
    const id = await queueComment('alice', {
      postId: 'p1',
      payload: { text: 'nice', anonymous: true },
      picture,
      dims: { width: 40, height: 30 },
    });
    const { post, files } = enqueued.at(-1)!;
    expect(post).toMatchObject({
      kind: 'comment',
      id,
      postId: 'p1',
      payload: { text: 'nice', anonymous: true },
    });
    expect(post.media[0].prepared).toEqual({
      name: 'c.webp',
      type: 'image/webp',
      size: 3,
      width: 40,
      height: 30,
    });
    expect(files).toEqual([picture]);
  });
});

describe('queueComment of text alone', () => {
  it('is a comment record with no media, under the id the caller already sent it with', async () => {
    const id = await queueComment('alice', {
      postId: 'p1',
      id: 'c-fixed',
      payload: { text: 'hi', parentId: 'root' },
    });
    expect(id).toBe('c-fixed');
    const { post, files } = enqueued.at(-1)!;
    expect(post).toMatchObject({
      kind: 'comment',
      id: 'c-fixed',
      postId: 'p1',
      payload: { text: 'hi', parentId: 'root' },
      media: [],
    });
    expect(files).toEqual([]);
  });
});
