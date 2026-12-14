import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { fetchMediaMaxBytes, mediaLimitUrl } from './media-limit';

/** The upload ceiling as media-service reads it from the platform setting, through the relay. */
describe('fetchMediaMaxBytes', () => {
  const logger = new Logger('test');
  const realFetch = global.fetch;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    global.fetch = realFetch;
    warn.mockRestore();
    error.mockRestore();
  });

  const answer = (status: number, body: unknown) =>
    (global.fetch = jest.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    }));

  it('turns the relayed MB into bytes, whatever the platform holds', async () => {
    answer(200, { maxMb: 200 });
    await expect(fetchMediaMaxBytes(logger)).resolves.toBe(200 * 1024 * 1024);
    answer(200, { maxMb: 10 });
    await expect(fetchMediaMaxBytes(logger)).resolves.toBe(10 * 1024 * 1024);
  });

  it('asks social-service with the internal secret, once per call (no cache)', async () => {
    process.env.INTERNAL_SECRET = 's3cret';
    const fetchMock = answer(200, { maxMb: 200 });
    await fetchMediaMaxBytes(logger);
    await fetchMediaMaxBytes(logger);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe(mediaLimitUrl());
    expect(fetchMock.mock.calls[0][1].headers['x-internal-secret']).toBe('s3cret');
  });

  it('fails closed with a logged 503 when the relay is down or answers an error', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(fetchMediaMaxBytes(logger)).rejects.toBeInstanceOf(ServiceUnavailableException);
    answer(500, {});
    await expect(fetchMediaMaxBytes(logger)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it.each([0, -5, 1.5, '200', null, undefined, 1001])(
    'refuses an unusable value (%p) instead of defaulting',
    async (maxMb) => {
      answer(200, { maxMb });
      await expect(fetchMediaMaxBytes(logger)).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(error).toHaveBeenCalledTimes(1);
    }
  );
});
