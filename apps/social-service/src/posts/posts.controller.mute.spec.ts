import { ForbiddenException } from '@nestjs/common';
import { PostsController } from './posts.controller';

/**
 * THE MUTE COVERS A POLL VOTE AND A COMMENT LIKE (moderation-authority, decision 9).
 *
 * Driven through the real controller: a muted caller is refused before the post is even looked at,
 * an unmuted one reaches the write.
 */
describe('PostsController - the mute covers votes and comment likes', () => {
  function make(muted: boolean) {
    const service = {
      assertMayVote: jest.fn(() => Promise.resolve()),
      assertVisible: jest.fn(() => Promise.resolve({})),
      serveToReader: jest.fn((p: unknown) => Promise.resolve(p)),
    };
    const interactions = {
      votePoll: jest.fn(() => Promise.resolve({ id: 'p' })),
      likeComment: jest.fn(() => Promise.resolve({ ok: true })),
    };
    const controller = new PostsController(
      service as never,
      interactions as never,
      {} as never,
      {} as never,
      { isUserMuted: jest.fn(() => Promise.resolve(muted)) } as never
    );
    return { controller, service, interactions };
  }

  const routes = [
    [
      'votePoll',
      'assertMayVote',
      (c: PostsController) => c.votePoll('u', 'post', 'poll', {} as never),
    ],
  ] as const;

  describe.each(routes)('%s', (name, gate, call) => {
    it('refuses a muted caller before any read or write', async () => {
      const { controller, service, interactions } = make(true);
      await expect(call(controller)).rejects.toBeInstanceOf(ForbiddenException);
      expect(service[gate]).not.toHaveBeenCalled();
      expect(interactions[name]).not.toHaveBeenCalled();
    });

    it('lets an unmuted caller through', async () => {
      const { controller, interactions } = make(false);
      await expect(call(controller)).resolves.toBeDefined();
      expect(interactions[name]).toHaveBeenCalled();
    });
  });
});

describe('PostsController.likeComment - the mute is judged by state, so the controller hands over the verdict', () => {
  function make(muted: boolean) {
    const service = { assertVisible: jest.fn(() => Promise.resolve({})) };
    const interactions = { likeComment: jest.fn(() => Promise.resolve({ ok: true })) };
    const controller = new PostsController(
      service as never,
      interactions as never,
      {} as never,
      {} as never,
      { isUserMuted: jest.fn(() => Promise.resolve(muted)) } as never
    );
    return { controller, interactions };
  }

  it.each([true, false])(
    'passes muted=%s to the write that knows whether it adds',
    async (muted) => {
      const { controller, interactions } = make(muted);
      await controller.likeComment('u', undefined, 'post', 'c1');
      expect(interactions.likeComment).toHaveBeenCalledWith('post', 'c1', 'u', false, { muted });
    }
  );

  it('hands over the state wanted when the client names one, and none when it does not', async () => {
    const { controller, interactions } = make(false);
    await controller.likeComment('u', undefined, 'post', 'c1', { liked: false });
    expect(interactions.likeComment).toHaveBeenLastCalledWith('post', 'c1', 'u', false, {
      muted: false,
      liked: false,
    });
    await controller.likeComment('u', undefined, 'post', 'c1', {});
    expect(interactions.likeComment).toHaveBeenLastCalledWith('post', 'c1', 'u', false, {
      muted: false,
    });
  });
});

describe('PostsController.deleteComment - the precondition belongs to an owed delete only', () => {
  function make() {
    const service = {
      assertVisible: jest.fn(() => Promise.resolve({ post: {}, blockedIds: ['blocked-1'] })),
    };
    const interactions = { deleteComment: jest.fn(() => Promise.resolve({ ok: true })) };
    const controller = new PostsController(
      service as never,
      interactions as never,
      {} as never,
      {} as never,
      {} as never
    );
    return { controller, service, interactions };
  }

  it('a live delete (no body) asks nothing more and behaves as before', async () => {
    const { controller, service, interactions } = make();
    await controller.deleteComment('u', undefined, 'post', 'c1');
    expect(service.assertVisible).not.toHaveBeenCalled();
    expect(interactions.deleteComment).toHaveBeenCalledWith('post', 'c1', 'u', false, undefined);
  });

  it("an owed delete carries what was seen and the READER's own blocks", async () => {
    const { controller, interactions } = make();
    await controller.deleteComment('u', undefined, 'post', 'c1', '1', { seenReplyIds: ['r1'] });
    expect(interactions.deleteComment).toHaveBeenCalledWith('post', 'c1', 'u', false, {
      seenReplyIds: ['r1'],
      blockedIds: ['blocked-1'],
    });
  });

  it('the owed flag WITHOUT the list is refused 400 and deletes nothing (a lost body never reads as live)', async () => {
    const { controller, interactions } = make();
    await expect(controller.deleteComment('u', undefined, 'post', 'c1', '1')).rejects.toMatchObject(
      {
        status: 400,
      }
    );
    await expect(
      controller.deleteComment('u', undefined, 'post', 'c1', '1', {})
    ).rejects.toMatchObject({ status: 400 });
    expect(interactions.deleteComment).not.toHaveBeenCalled();
  });

  it('a body without the flag is NOT a precondition (the flag is the marker)', async () => {
    const { controller, service, interactions } = make();
    await controller.deleteComment('u', undefined, 'post', 'c1', undefined, {
      seenReplyIds: ['r1'],
    });
    expect(service.assertVisible).not.toHaveBeenCalled();
    expect(interactions.deleteComment).toHaveBeenCalledWith('post', 'c1', 'u', false, undefined);
  });
});
