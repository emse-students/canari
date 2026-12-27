/// <reference types="jest" />

/**
 * THE OPERATOR'S FRESH-INDEX ONE-SHOT (cli/mark-fresh-index.ts, media-index.ts `judgeFreshMark`): an
 * empty index beside a populated bucket is never accepted silently, rows without a mark are a lost
 * import, and the mark is idempotent.
 */
import { Logger } from '@nestjs/common';
import {
  FRESH_START_DIGEST,
  FreshMarkRefusedError,
  ImportMarkMissingError,
} from '../media/media-index';
import { MemoryIndexBackend } from '../media/media-index-memory';
import { MediaIndex } from '../media/media-index';
import { parseAcknowledged, runMarkFresh } from './mark-fresh-index';

beforeEach(() => {
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
});
afterEach(() => jest.restoreAllMocks());

const noMark = (): MemoryIndexBackend<object> => {
  const backend = new MemoryIndexBackend<object>();
  backend.marks.import = null;
  return backend;
};

describe('mark-fresh-index', () => {
  it('marks an empty index beside an empty bucket, so the boot then passes', async () => {
    const backend = noMark();
    await expect(runMarkFresh(backend, async () => 0, [])).resolves.toBe('marked');
    expect(backend.marks.import?.digest).toBe(FRESH_START_DIGEST);
    const index = new MediaIndex<object>(backend);
    await expect(index.boot(false)).resolves.toBeUndefined();
  });

  it('refuses a populated bucket unless the exact count is acknowledged', async () => {
    const backend = noMark();
    await expect(runMarkFresh(backend, async () => 7, [])).rejects.toThrow(FreshMarkRefusedError);
    await expect(
      runMarkFresh(backend, async () => 7, ['--acknowledge-bucket-objects=6'])
    ).rejects.toThrow(/holds 7 object/);
    expect(backend.marks.import).toBeNull();
    await expect(
      runMarkFresh(backend, async () => 7, ['--acknowledge-bucket-objects=7'])
    ).resolves.toBe('marked');
  });

  it('refuses when the index has rows but no mark (a lost import), whatever is acknowledged', async () => {
    const backend = noMark();
    backend.entries.set('11111111-1111-4111-8111-111111111111', { value: {}, seq: 3, at: 0 });
    await expect(
      runMarkFresh(backend, async () => 0, ['--acknowledge-bucket-objects=0'])
    ).rejects.toThrow(/lost import/);
    expect(backend.marks.import).toBeNull();
    await expect(new MediaIndex<object>(backend).boot(false)).rejects.toThrow(
      ImportMarkMissingError
    );
  });

  it('is idempotent: an existing mark is left alone, even over rows and a full bucket', async () => {
    const backend = new MemoryIndexBackend<object>();
    backend.entries.set('11111111-1111-4111-8111-111111111111', { value: {}, seq: 3, at: 0 });
    await expect(runMarkFresh(backend, async () => 9, [])).resolves.toBe('already');
    expect(backend.marks.import?.digest).toBe('spec');
  });

  it('parses the acknowledgement strictly', () => {
    expect(parseAcknowledged([])).toBeNull();
    expect(parseAcknowledged(['--acknowledge-bucket-objects=12'])).toBe(12);
    expect(() => parseAcknowledged(['--acknowledge-bucket-objects=x'])).toThrow(/whole number/);
  });
});
