import { describe, expect, it } from 'vitest';
import { assignMediaBatch, isMediaBatch } from './mediaBatch';

describe('isMediaBatch', () => {
  it('accepts an id with a count of two or more', () => {
    expect(isMediaBatch({ batchId: 'a', batchCount: 2 })).toBe(true);
  });

  it.each([
    ['no id', { batchId: '', batchCount: 3 }],
    ['a count of one', { batchId: 'a', batchCount: 1 }],
    ['no count', { batchId: 'a' }],
    ['a fractional count', { batchId: 'a', batchCount: 2.5 }],
    ['a string count', { batchId: 'a', batchCount: '3' }],
    ['null', null],
    ['a string', 'a'],
  ])('refuses %s: the media is read as sent alone', (_name, value) => {
    expect(isMediaBatch(value)).toBe(false);
  });
});

describe('assignMediaBatch - one send, one batch', () => {
  it('gives every photo and video of the send the SAME id and the count', () => {
    let calls = 0;
    const slots = assignMediaBatch(['image', 'video', 'image'], () => `id-${++calls}`);
    expect(calls).toBe(1);
    expect(slots).toEqual([
      { batchId: 'id-1', batchCount: 3 },
      { batchId: 'id-1', batchCount: 3 },
      { batchId: 'id-1', batchCount: 3 },
    ]);
  });

  it('two separate sends get two ids, whatever the gap between them', () => {
    let calls = 0;
    const makeId = () => `id-${++calls}`;
    const first = assignMediaBatch(['image', 'image'], makeId);
    const second = assignMediaBatch(['image', 'image'], makeId);
    expect(first[0]?.batchId).not.toBe(second[0]?.batchId);
  });

  it('a lone photo is no batch and never draws an id', () => {
    const makeId = () => {
      throw new Error('no id may be made for a single media');
    };
    expect(assignMediaBatch(['image'], makeId)).toEqual([null]);
  });

  it('keeps audio and documents out and counts only the photos and videos', () => {
    const slots = assignMediaBatch(['image', 'file', 'video', 'audio'], () => 'b');
    expect(slots).toEqual([
      { batchId: 'b', batchCount: 2 },
      null,
      { batchId: 'b', batchCount: 2 },
      null,
    ]);
  });

  it('a photo with a document is not a batch (one visual)', () => {
    expect(assignMediaBatch(['image', 'file'], () => 'b')).toEqual([null, null]);
  });
});
