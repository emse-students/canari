import {
  BLOB_CHUNK_STORED_BYTES,
  BLOBS_PER_DOSSIER,
  chunkProblem,
  chunkVerdict,
} from './vss-blobs';

const chunk = (over: Partial<{ count: number; index: number; data: Buffer }> = {}) => ({
  count: 4,
  index: 1,
  data: Buffer.alloc(BLOB_CHUNK_STORED_BYTES, 7),
  ...over,
});

describe('a chunk of an attachment', () => {
  it('is one size, in one of the classes, at an index of its file', () => {
    expect(chunkProblem(chunk())).toBeNull();
    for (const bad of [
      chunk({ count: 3 }),
      chunk({ count: 48 }),
      chunk({ index: 4 }),
      chunk({ index: -1 }),
      chunk({ data: Buffer.alloc(BLOB_CHUNK_STORED_BYTES - 1) }),
      chunk({ data: Buffer.alloc(BLOB_CHUNK_STORED_BYTES + 1) }),
    ]) {
      expect(chunkProblem(bad)).toBe('blob-size');
    }
  });

  it('is kept once, its class fixed by the first, and a sixth file is refused', () => {
    const sent = chunk();
    expect(chunkVerdict(sent, null, 0)).toBe('keep');
    expect(chunkVerdict(sent, null, BLOBS_PER_DOSSIER)).toBe('too-many-files');
    expect(chunkVerdict(sent, { count: 4, data: null }, BLOBS_PER_DOSSIER)).toBe('keep');
    expect(chunkVerdict(sent, { count: 8, data: null }, 1)).toBe('blob-size');
    expect(chunkVerdict(sent, { count: 4, data: Buffer.from(sent.data) }, 1)).toBe('same');
    expect(chunkVerdict(sent, { count: 4, data: Buffer.alloc(sent.data.length) }, 1)).toBe('taken');
  });
});
