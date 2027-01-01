import { Logger } from '@nestjs/common';
import {
  lookupFullHashes,
  resetFullHashRefusalWindow,
  takeSafeBrowsingRefusalCount,
} from './safe-browsing';

const FULL = 'ab'.repeat(32);
const FULL_B64 = Buffer.from(FULL, 'hex').toString('base64');

function fakeResponse(ok: boolean, status: number, body: unknown): Response {
  return { ok, status, json: async () => body } as Response;
}

describe('lookupFullHashes (partial-hash link safety)', () => {
  const originalKey = process.env.GOOGLE_SAFE_BROWSING_API_KEY;

  beforeEach(() => {
    resetFullHashRefusalWindow();
    takeSafeBrowsingRefusalCount();
    jest.spyOn(Logger.prototype, 'debug').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalKey === undefined) delete process.env.GOOGLE_SAFE_BROWSING_API_KEY;
    else process.env.GOOGLE_SAFE_BROWSING_API_KEY = originalKey;
  });

  it('makes no call without a key', async () => {
    delete process.env.GOOGLE_SAFE_BROWSING_API_KEY;
    const fetchSpy = jest.spyOn(global, 'fetch');
    const verdict = await lookupFullHashes(['abababab']);
    expect(verdict).toEqual({ hashes: [], cacheTtlMs: 5 * 60 * 1000, kind: 'unconfigured' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sends only the prefixes, base64, to the full-hash endpoint and never an address', async () => {
    process.env.GOOGLE_SAFE_BROWSING_API_KEY = 'test-key';
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(fakeResponse(true, 200, {}));
    await lookupFullHashes(['abababab', '01020304']);
    const [url, init] = fetchSpy.mock.calls[0] as [string, { body: string }];
    expect(url).toContain('/v4/fullHashes:find');
    const sent = JSON.parse(init.body);
    expect(sent.threatInfo.threatEntries).toEqual([
      { hash: Buffer.from('abababab', 'hex').toString('base64') },
      { hash: Buffer.from('01020304', 'hex').toString('base64') },
    ]);
    expect(sent.threatInfo.threatEntryTypes).toEqual(['URL']);
    expect(init.body).not.toContain('url');
  });

  it('returns the full hashes as lowercase hex, deduplicated, with the shortest cache', async () => {
    process.env.GOOGLE_SAFE_BROWSING_API_KEY = 'test-key';
    jest.spyOn(global, 'fetch').mockResolvedValue(
      fakeResponse(true, 200, {
        matches: [
          { threat: { hash: FULL_B64 }, cacheDuration: '600s' },
          { threat: { hash: FULL_B64 }, cacheDuration: '120s' },
        ],
      })
    );
    const verdict = await lookupFullHashes(['abababab']);
    expect(verdict).toEqual({ hashes: [FULL], cacheTtlMs: 120_000, kind: 'answered' });
  });

  it('drops a hash that is not 32 bytes', async () => {
    process.env.GOOGLE_SAFE_BROWSING_API_KEY = 'test-key';
    jest.spyOn(global, 'fetch').mockResolvedValue(
      fakeResponse(true, 200, {
        matches: [{ threat: { hash: 'AAAA' } }, { cacheDuration: '5s' }],
      })
    );
    const verdict = await lookupFullHashes(['abababab']);
    expect(verdict.hashes).toEqual([]);
  });

  it('uses the negative cache duration for a clean answer', async () => {
    process.env.GOOGLE_SAFE_BROWSING_API_KEY = 'test-key';
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(fakeResponse(true, 200, { negativeCacheDuration: '900s' }));
    const verdict = await lookupFullHashes(['abababab']);
    expect(verdict).toEqual({ hashes: [], cacheTtlMs: 900_000, kind: 'answered' });
  });

  it('classifies a 403 as a refusal, counts it and never logs the key', async () => {
    process.env.GOOGLE_SAFE_BROWSING_API_KEY = 'secret-test-key';
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        fakeResponse(false, 403, { error: { status: 'PERMISSION_DENIED', message: 'off' } })
      );
    const verdict = await lookupFullHashes(['abababab']);
    expect(verdict.kind).toBe('refused');
    expect(String(errorSpy.mock.calls[0][0])).not.toContain('secret-test-key');
    expect(takeSafeBrowsingRefusalCount()).toBe(1);
  });

  it('counts a 400 as a refusal: on this route it can only mean our request shape is wrong', async () => {
    process.env.GOOGLE_SAFE_BROWSING_API_KEY = 'test-key';
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        fakeResponse(false, 400, { error: { status: 'INVALID_ARGUMENT', message: 'bad hash' } })
      );
    const verdict = await lookupFullHashes(['abababab']);
    expect(verdict).toEqual({ hashes: [], cacheTtlMs: 5 * 60 * 1000, kind: 'refused' });
    expect(String(errorSpy.mock.calls[0][0])).toContain('INVALID_ARGUMENT');
    // The daily report names it (`takeSafeBrowsingRefusalCount`), not a log nobody reads.
    expect(takeSafeBrowsingRefusalCount()).toBe(1);
  });

  it('a refusal silences Google and the repeat ERROR for a window, still counting', async () => {
    process.env.GOOGLE_SAFE_BROWSING_API_KEY = 'test-key';
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(fakeResponse(false, 403, { error: { status: 'PERMISSION_DENIED' } }));
    for (let i = 0; i < 3; i += 1) {
      expect((await lookupFullHashes(['abababab'])).kind).toBe('refused');
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(takeSafeBrowsingRefusalCount()).toBe(3);
    resetFullHashRefusalWindow();
    await lookupFullHashes(['abababab']);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('fails open on a 5xx and on a network error, each logged', async () => {
    process.env.GOOGLE_SAFE_BROWSING_API_KEY = 'test-key';
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(fakeResponse(false, 503, {}));
    expect((await lookupFullHashes(['abababab'])).kind).toBe('unavailable');
    jest.spyOn(global, 'fetch').mockRejectedValueOnce(new Error('boom'));
    const verdict = await lookupFullHashes(['abababab']);
    expect(verdict).toEqual({ hashes: [], cacheTtlMs: 5 * 60 * 1000, kind: 'unavailable' });
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });
});
