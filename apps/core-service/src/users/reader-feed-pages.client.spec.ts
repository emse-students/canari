import { Logger } from '@nestjs/common';

import { ReaderFeedPagesClient } from './reader-feed-pages.client';

const mockPost = jest.fn();
jest.mock('axios', () => ({
  __esModule: true,
  default: { post: (...args: unknown[]) => mockPost(...args) },
}));

/** The drop is best-effort and loud: a social-service outage never fails a correction. */
describe('ReaderFeedPagesClient', () => {
  const post = mockPost;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    post.mockReset();
  });
  afterEach(() => jest.restoreAllMocks());

  it("posts to the reader's own invalidation route with the internal secret", async () => {
    post.mockResolvedValue({ data: { dropped: 3 } });
    await new ReaderFeedPagesClient().dropFor('u 1', 'a profile correction');
    const [url, , config] = post.mock.calls[0];
    expect(String(url)).toContain('internal/users/u%201/feed-pages/invalidate');
    expect(config.headers['x-internal-secret']).toBeDefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it('logs an outage as a warning and never throws', async () => {
    post.mockRejectedValue(new Error('connect ECONNREFUSED'));
    await expect(new ReaderFeedPagesClient().dropFor('u-1', 'a profile correction')).resolves.toBe(
      undefined
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('NOT dropped'));
  });
});
