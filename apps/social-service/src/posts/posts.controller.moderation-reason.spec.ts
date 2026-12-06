import 'reflect-metadata';

import { PostsController } from './posts.controller';

/**
 * THE REASON OF A HIDE AND A DELETE REACHES THE JOURNAL IN THE SHAPE THE NOTICE READS (decision 14).
 *
 * Driven through the real controller: a given code and words arrive at the service as
 * `'<code>: <words>'`, and an absent body (a removal never blocked on the form) arrives as no reason.
 */
describe('PostsController - the moderator reason of a hide and a delete', () => {
  function make() {
    const service = {
      hidePostByModeration: jest.fn(() => Promise.resolve({ ok: true })),
      deletePost: jest.fn(() => Promise.resolve({ ok: true })),
    };
    const assoc = { mayModeratePost: jest.fn(() => Promise.resolve(true)) };
    const controller = new PostsController(
      service as never,
      {} as never,
      {} as never,
      assoc as never,
      {} as never
    );
    return { controller, service };
  }

  it('hide: a given reason lands on the service as code and words, an absent one as none', async () => {
    const { controller, service } = make();
    await controller.hidePost('u1', 'true', 'p1', { reason: 'spam', note: 'ads' });
    await controller.hidePost('u1', 'true', 'p1');
    await controller.hidePost('u1', 'true', 'p1', { reason: 'other' });
    const reasons = service.hidePostByModeration.mock.calls.map((c: unknown[]) => c[2]);
    expect(reasons).toEqual(['spam: ads', undefined, 'other']);
  });

  it('delete: a given reason lands in the options, an absent one as none', async () => {
    const { controller, service } = make();
    await controller.deletePost('u1', 'true', 'p1', { note: 'only words' });
    await controller.deletePost('u1', 'true', 'p1');
    const opts = service.deletePost.mock.calls.map((c: unknown[]) => c[3]);
    expect(opts).toEqual([{ reason: ': only words' }, { reason: undefined }]);
  });
});
