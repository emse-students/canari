import { ForbiddenException } from '@nestjs/common';
import { PIN_SPACES_FOR_VIEWER_SQL } from './space-pins';
import { Repository } from 'typeorm';
import { PostsService } from './posts.service';
import { READ_ONLY_CAPABILITIES } from './post-openable';
import { Post } from './entities/post.entity';
import { RedisService } from '../common/redis/redis.service';
import { FollowsService } from '../follows/follows.service';
import { AssociationsService } from '../associations/associations.service';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { PostNotificationsService } from './post-notifications.service';
import { PostMediaRetentionService } from './post-media-retention.service';

/**
 * Who may edit a post, and - just as important - who is TOLD they may.
 *
 * The defect this pins: a post published in an association's name has its `authorId` stripped from
 * every response, on purpose. The client compared `authorId` against its own user id to draw the
 * pencil, so it compared against a field that is never there: NOBODY but a global admin could edit
 * an association's post from the app, including the officer who wrote it minutes earlier. The
 * server now answers the question itself, as `canManage`, from the same predicate that guards the
 * write.
 */
describe('PostsService post management rights', () => {
  const ASSO = 'asso-1';

  /**
   * `flagHolders` maps a user id to the associations where they hold POST_AS_ASSO; `moderators`
   * lists the users holding MODERATE in a BDE whose governed spaces hold the post; `elsewhere` those
   * holding it in a BDE that does NOT govern the post (owner, 2026-11-02: MODERATE is scoped).
   * `ordinaryReaders` are the platform admins who see the post as an ORDINARY reader (the
   * `participableIds` read, 2026-11-14); any other admin reaches it by the moderation read alone.
   */
  function makeService(
    post: Partial<Post>,
    flagHolders: Record<string, string[]> = {},
    moderators: string[] = [],
    elsewhere: string[] = [],
    ordinaryReaders: string[] = [],
    muters: string[] = []
  ) {
    const postRepo = {
      findOne: jest.fn(() => Promise.resolve(post)),
      save: jest.fn(() => Promise.resolve({ ...post } as Post)),
      remove: jest.fn(() => Promise.resolve(undefined)),
      // The one-row visibility read (WP6b) says yes: these are about rights, not audiences.
      // WP-PIN: the governed spaces where the post is visible - one, for a platform admin and for a
      // BDE moderator here (`moderators` doubles as the governors of the post's space).
      manager: {
        // The delete's transaction (its moderator journals itself in it), on the same repository.
        transaction: jest.fn((fn: (m: unknown) => unknown) =>
          fn({
            query: postRepo.manager.query,
            withRepository: () => postRepo,
            getRepository: () => postRepo,
          })
        ),
        query: jest.fn((sql: string, params: unknown[] = []) => {
          if (sql === PIN_SPACES_FOR_VIEWER_SQL) {
            const governs = params[2] === true || moderators.includes(params[1] as string);
            return Promise.resolve(
              governs
                ? (params[0] as string[]).map((postId) => ({
                    postId,
                    spaceId: 'space-1',
                    formation: 'ICM',
                    campus: 'saint-etienne',
                    rank: null,
                  }))
                : []
            );
          }
          if (sql.startsWith('SELECT posts.id FROM posts WHERE posts.id = ANY')) {
            return Promise.resolve(
              ordinaryReaders.includes(params[1] as string)
                ? (params[0] as string[]).map((id) => ({ id }))
                : []
            );
          }
          // The own-content test of the read-only view (`viewerHoldsContent`): the author's door holds.
          if (sql.includes('AS holds')) return Promise.resolve([{ holds: true }]);
          return Promise.resolve(sql.includes('AS visible') ? [{ visible: true }] : []);
        }),
      },
    };

    const holds = (userId: string | undefined, associationId: string) =>
      !!userId && (flagHolders[userId] ?? []).includes(associationId);

    const associations = {
      mayAct: jest.fn((userId: string, associationId: string, flag: AssociationPermissionFlag) =>
        Promise.resolve(
          flag === AssociationPermissionFlag.POST_AS_ASSO && holds(userId, associationId)
        )
      ),
      mayActOnAny: jest.fn((userId: string | undefined, ids: string[]) =>
        Promise.resolve(new Set(ids.filter((id) => holds(userId, id))))
      ),
      isContentModerator: jest.fn((userId: string, opts?: { isGlobalAdmin?: boolean }) =>
        Promise.resolve(
          opts?.isGlobalAdmin === true || moderators.includes(userId) || elsewhere.includes(userId)
        )
      ),
      moderatedPostIds: jest.fn((userId: string | undefined, ids: string[]) =>
        Promise.resolve(new Set(userId && moderators.includes(userId) ? ids : []))
      ),
      moderatedUserIds: jest.fn(
        (userId: string | undefined, ids: string[], opts?: { isGlobalAdmin?: boolean }) =>
          Promise.resolve(
            new Set(opts?.isGlobalAdmin === true || (userId && muters.includes(userId)) ? ids : [])
          )
      ),
      mayModeratePost: jest.fn((userId: string | undefined) =>
        Promise.resolve(!!userId && moderators.includes(userId))
      ),
      mayReadToModeratePost: jest.fn(
        (userId: string | undefined, _postId: string, opts?: { isGlobalAdmin?: boolean }) =>
          Promise.resolve(opts?.isGlobalAdmin === true || (!!userId && moderators.includes(userId)))
      ),
      refuseModeration: jest.fn(() =>
        Promise.reject(new ForbiddenException({ code: 'MODERATION_OUT_OF_SCOPE' }))
      ),
      findValidatedCalendarEventSummary: jest.fn(() => Promise.resolve(null)),
    };

    const service = new PostsService(
      postRepo as unknown as Repository<Post>,
      {
        del: jest.fn(),
        setex: jest.fn(),
        get: jest.fn(),
        deleteByPattern: jest.fn(() => Promise.resolve(0)),
      } as unknown as RedisService,
      {} as FollowsService,
      associations as unknown as AssociationsService,
      { resolveMentionedUserIds: () => [] } as unknown as PostNotificationsService,
      { release: jest.fn() } as unknown as PostMediaRetentionService
    );
    return { service, postRepo, associations };
  }

  const assoPost = {
    id: 'p1',
    authorId: 'officer',
    associationId: ASSO,
    markdown: 'Barbecue de rentree',
    hiddenByModeration: false,
    scheduledAt: null,
  } as Partial<Post>;

  const personalPost = {
    id: 'p2',
    authorId: 'someone',
    associationId: null,
    markdown: 'Hello',
    hiddenByModeration: false,
    scheduledAt: null,
  } as unknown as Partial<Post>;

  describe('canManage, as served on the post', () => {
    it('is true for an officer holding POST_AS_ASSO - the case the app could not express', async () => {
      const { service } = makeService(assoPost, { officer: [ASSO] });
      await expect(service.getById('p1', { viewerId: 'officer' })).resolves.toMatchObject({
        canManage: true,
      });
    });

    it('is true for another officer who did not write it - the post is the association speaking', async () => {
      const { service } = makeService(assoPost, { colleague: [ASSO] });
      await expect(service.getById('p1', { viewerId: 'colleague' })).resolves.toMatchObject({
        canManage: true,
      });
    });

    it('is false for a member of the association without the flag', async () => {
      const { service } = makeService(assoPost, {});
      await expect(service.getById('p1', { viewerId: 'plain-member' })).resolves.toMatchObject({
        canManage: false,
      });
    });

    it('is false for the author once the association took the flag back', async () => {
      const { service } = makeService(assoPost, {});
      await expect(service.getById('p1', { viewerId: 'officer' })).resolves.toMatchObject({
        canManage: false,
      });
    });

    it('is true for a global admin, member or not', async () => {
      const { service } = makeService(assoPost, {});
      await expect(
        service.getById('p1', { viewerId: 'admin', isGlobalAdmin: true })
      ).resolves.toMatchObject({ canManage: true });
    });

    it('is false for an anonymous reader', async () => {
      const { service } = makeService(assoPost, {});
      await expect(service.getById('p1')).resolves.toMatchObject({ canManage: false });
    });

    it("never serves an association post's writer to another holder of its flag", async () => {
      const { service } = makeService(assoPost, { officer: [ASSO], colleague: [ASSO] });
      await expect(service.getById('p1', { viewerId: 'colleague' })).resolves.not.toHaveProperty(
        'authorId'
      );
    });

    it('follows authorship for a personal post', async () => {
      const { service } = makeService(personalPost, {});
      await expect(service.getById('p2', { viewerId: 'someone' })).resolves.toMatchObject({
        canManage: true,
      });
      await expect(service.getById('p2', { viewerId: 'anyone-else' })).resolves.toMatchObject({
        canManage: false,
      });
    });
  });

  describe('the write guard agrees with what was served', () => {
    const edit = { markdown: 'corrected' };

    it('accepts an officer holding POST_AS_ASSO who did not write the post', async () => {
      const { service, postRepo } = makeService(assoPost, { colleague: [ASSO] });
      await service.updatePost('p1', 'colleague', edit);
      expect(postRepo.save).toHaveBeenCalled();
    });

    it('refuses a member of the association without the flag', async () => {
      const { service } = makeService(assoPost, {});
      await expect(service.updatePost('p1', 'plain-member', edit)).rejects.toThrow(
        ForbiddenException
      );
    });

    it('refuses the author once the association took the flag back', async () => {
      const { service } = makeService(assoPost, {});
      await expect(service.updatePost('p1', 'officer', edit)).rejects.toThrow(ForbiddenException);
    });

    it('deletes for an officer holding the flag', async () => {
      const { service, postRepo } = makeService(assoPost, { colleague: [ASSO] });
      await expect(service.deletePost('p1', 'colleague', false)).resolves.toEqual({ ok: true });
      expect(postRepo.remove).toHaveBeenCalled();
    });

    it('refuses the delete to everyone else', async () => {
      const { service } = makeService(assoPost, {});
      await expect(service.deletePost('p1', 'stranger', false)).rejects.toThrow(ForbiddenException);
    });

    it('keeps a personal post to its author', async () => {
      const { service } = makeService(personalPost, { intruder: [ASSO] });
      await expect(service.updatePost('p2', 'intruder', edit)).rejects.toThrow(ForbiddenException);
    });

    it('answers the edit with a post the editor is still told they manage', async () => {
      const { service } = makeService(assoPost, { colleague: [ASSO] });
      await expect(service.updatePost('p1', 'colleague', edit)).resolves.toMatchObject({
        canManage: true,
      });
    });
  });

  /**
   * The BDE moderates the posts of the spaces it governs (owner, 2026-11-02, amending the
   * 2026-08-27 request that also let it edit): it deletes, pins, unmasks and reads the anonymous
   * author there - and EDITS NOTHING, anywhere: "tout sauf changer l'integrite du post".
   */
  describe('the content moderator tier (BDE MODERATE, scoped)', () => {
    it('may delete and pin a post of its spaces, may report it, and never edit it', async () => {
      // A reader of the post too: a report is a reader's act (owner, 2026-11-15).
      const { service } = makeService(assoPost, {}, ['bde'], [], ['bde']);
      await expect(service.getById('p1', { viewerId: 'bde' })).resolves.toMatchObject({
        canManage: true,
        canEdit: false,
        canPin: true,
        canReport: true,
      });
    });

    it('reaches a personal post of its spaces the same way', async () => {
      const { service } = makeService(personalPost, {}, ['bde']);
      await expect(service.getById('p2', { viewerId: 'bde' })).resolves.toMatchObject({
        canManage: true,
        canEdit: false,
        canPin: true,
      });
    });

    it('keeps the author the DELETE of their own hidden post and no pencil (principle 1, Art. 17)', async () => {
      const hidden = { ...personalPost, hiddenByModeration: true } as never;
      const { service, postRepo } = makeService(hidden, {});
      await expect(service.deletePost('p2', 'someone', false)).resolves.toEqual({ ok: true });
      expect(postRepo.remove).toHaveBeenCalled();
      // What the read-only view serves: the pencil goes, the bin stays - `canManage` is the computed
      // answer (`READ_ONLY_CAPABILITIES` does not carry it), the same test the delete just passed.
      expect(await service.getById('p2', { viewerId: 'someone' })).toMatchObject({
        hiddenReadOnly: true,
        canManage: true,
        canEdit: false,
      });
      expect(READ_ONLY_CAPABILITIES).not.toHaveProperty('canManage');
    });

    it('keeps a POST_AS_ASSO holder the bin of their association hidden post, and no pencil', async () => {
      const hidden = { ...assoPost, hiddenByModeration: true } as never;
      const { service } = makeService(hidden, { holder: [ASSO] });
      expect(await service.getById('p1', { viewerId: 'holder' })).toMatchObject({
        hiddenReadOnly: true,
        canManage: true,
        canEdit: false,
      });
      await expect(service.deletePost('p1', 'holder', false)).resolves.toEqual({ ok: true });
    });

    it('offers no bin on a hidden association post to an author who lost POST_AS_ASSO: the delete would answer 403', async () => {
      const hidden = { ...assoPost, authorId: 'former', hiddenByModeration: true } as never;
      const { service } = makeService(hidden, {});
      const refusal = await service.deletePost('p1', 'former', false).catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(ForbiddenException);
      // The same test fills `canManage` on the served view, which `READ_ONLY_CAPABILITIES` leaves alone.
      const served = await service.getById('p1', { viewerId: 'former' });
      expect(served).toMatchObject({ hiddenReadOnly: true, canManage: false, canEdit: false });
    });

    it('draws no pencil on a hidden post to a moderator who wrote it either (the route would answer 403)', async () => {
      const own = { ...personalPost, authorId: 'bde', hiddenByModeration: true } as never;
      const { service } = makeService(own, {}, ['bde']);
      const served = await service.getById('p2', { viewerId: 'bde' });
      expect(served).toMatchObject({ canManage: true, canEdit: false });
    });

    it("refuses its author's edit of a post moderation hid, with the typed read-only 403", async () => {
      const { service, postRepo } = makeService(
        { ...personalPost, hiddenByModeration: true } as never,
        {}
      );
      const refusal = await service
        .updatePost('p2', 'someone', { markdown: 'corrected' })
        .catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({
        code: 'POST_HIDDEN_READ_ONLY',
      });
      expect(postRepo.save).not.toHaveBeenCalled();
    });

    it('has its delete accepted and its edit REFUSED with the typed 403', async () => {
      const { service, postRepo } = makeService(assoPost, {}, ['bde']);
      const refusal = await service
        .updatePost('p1', 'bde', { markdown: 'corrected' })
        .catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({
        code: 'POST_EDIT_PUBLISHER_ONLY',
      });
      expect(postRepo.save).not.toHaveBeenCalled();
      await expect(service.deletePost('p1', 'bde', false)).resolves.toEqual({ ok: true });
    });

    it('is offered nothing on a post OUTSIDE its governed spaces', async () => {
      const { service } = makeService(personalPost, {}, [], ['bde-other']);
      await expect(service.getById('p2', { viewerId: 'bde-other' })).resolves.toMatchObject({
        canManage: false,
        canEdit: false,
        canPin: false,
      });
    });

    it('has its delete outside its scope refused with the typed 403', async () => {
      const { service, postRepo } = makeService(personalPost, {}, [], ['bde-other']);
      await expect(service.deletePost('p2', 'bde-other', false)).rejects.toMatchObject({
        response: { code: 'MODERATION_OUT_OF_SCOPE' },
      });
      expect(postRepo.remove).not.toHaveBeenCalled();
    });

    it('never reads the anonymous author outside its scope', async () => {
      const anon = { ...personalPost, id: 'p9', anonymous: true } as unknown as Partial<Post>;
      const { service } = makeService(anon, {}, [], ['bde-other']);
      await expect(service.getById('p9', { viewerId: 'bde-other' })).resolves.not.toHaveProperty(
        'authorId'
      );
    });
  });

  /**
   * A POST'S INTEGRITY: ONLY ITS AUTHOR CHANGES ITS TEXT (owner, 2026-11-02). The platform admin
   * keeps every other control and loses this one, unless they ARE the author.
   */
  describe('the platform admin edits no post but its own', () => {
    it('is refused the edit of a personal post by somebody else, with the typed 403', async () => {
      const { service, postRepo } = makeService(personalPost, {});
      const refusal = await service
        .updatePost('p2', 'admin', { markdown: 'rewritten' }, true)
        .catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({
        code: 'POST_EDIT_PUBLISHER_ONLY',
      });
      expect(postRepo.save).not.toHaveBeenCalled();
    });

    it('is refused the edit of an association post it does not speak for', async () => {
      const { service, postRepo } = makeService(assoPost, {});
      await expect(
        service.updatePost('p1', 'admin', { markdown: 'rewritten' }, true)
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(postRepo.save).not.toHaveBeenCalled();
    });

    it('is not offered the pencil, and keeps the bin and the pin', async () => {
      const { service } = makeService(personalPost, {});
      await expect(
        service.getById('p2', { viewerId: 'admin', isGlobalAdmin: true })
      ).resolves.toMatchObject({ canManage: true, canEdit: false, canPin: true });
    });

    it('still edits its OWN post', async () => {
      const own = { ...personalPost, authorId: 'admin' } as unknown as Partial<Post>;
      const { service, postRepo } = makeService(own, {});
      await service.updatePost('p2', 'admin', { markdown: 'mine' }, true);
      expect(postRepo.save).toHaveBeenCalled();
    });

    it('is offered the pencil on an association post it holds POST_AS_ASSO in', async () => {
      const { service } = makeService(assoPost, { admin: [ASSO] });
      await expect(
        service.getById('p1', { viewerId: 'admin', isGlobalAdmin: true })
      ).resolves.toMatchObject({ canEdit: true });
    });
  });

  describe('canPin and canReport, for everyone else', () => {
    it('withholds the pin from the association officer who published the post', async () => {
      const { service } = makeService(assoPost, { officer: [ASSO] });
      await expect(service.getById('p1', { viewerId: 'officer' })).resolves.toMatchObject({
        canPin: false,
      });
    });

    it('withholds the report from that same officer - reporting yourself means nothing', async () => {
      const { service } = makeService(assoPost, { officer: [ASSO] });
      await expect(service.getById('p1', { viewerId: 'officer' })).resolves.toMatchObject({
        canReport: false,
      });
    });

    it('offers the report to a reader with no claim on the post', async () => {
      const { service } = makeService(assoPost, {});
      await expect(service.getById('p1', { viewerId: 'reader' })).resolves.toMatchObject({
        canManage: false,
        canPin: false,
        canReport: true,
      });
    });

    it('offers nothing at all to an anonymous reader', async () => {
      const { service } = makeService(assoPost, {});
      await expect(service.getById('p1')).resolves.toMatchObject({
        canManage: false,
        canPin: false,
        canReport: false,
      });
    });

    it('gives a platform administrator every control', async () => {
      const { service } = makeService(assoPost, {});
      await expect(
        service.getById('p1', { viewerId: 'admin', isGlobalAdmin: true })
      ).resolves.toMatchObject({ canManage: true, canPin: true });
    });

    it('serves the participation of every signed-in reader, and refuses an anonymous one', async () => {
      const { service } = makeService(assoPost, {});
      await expect(service.getById('p1', { viewerId: 'reader' })).resolves.toMatchObject({
        canParticipate: true,
      });
      await expect(service.getById('p1')).resolves.toMatchObject({ canParticipate: false });
    });

    it('a platform admin outside the audience (moderation read only): no participation, no report (2026-11-14)', async () => {
      const { service } = makeService(assoPost, {});
      await expect(
        service.getById('p1', { viewerId: 'admin', isGlobalAdmin: true })
      ).resolves.toMatchObject({ canParticipate: false, canReport: false });
    });

    it('a platform admin inside their own audience participates and reports as the reader they are', async () => {
      const { service } = makeService(assoPost, {}, [], [], ['admin']);
      await expect(
        service.getById('p1', { viewerId: 'admin', isGlobalAdmin: true })
      ).resolves.toMatchObject({ canParticipate: true, canReport: true });
    });

    it('a BDE moderator outside the audience (moderation read only): no participation, no report (owner, 2026-11-15)', async () => {
      const { service } = makeService(assoPost, {}, ['bdeMod']);
      await expect(service.getById('p1', { viewerId: 'bdeMod' })).resolves.toMatchObject({
        canParticipate: false,
        canReport: false,
      });
    });

    it('a BDE moderator inside their own audience participates and reports as the reader they are', async () => {
      const { service } = makeService(assoPost, {}, ['bdeMod'], [], ['bdeMod']);
      await expect(service.getById('p1', { viewerId: 'bdeMod' })).resolves.toMatchObject({
        canParticipate: true,
        canReport: true,
      });
    });
  });

  /**
   * Anonymous posts (user request, 2026-09-17): a regular reader never gets `authorId` on an
   * anonymous post, a content moderator/platform admin does, and only that same tier may clear the
   * flag - `canUnmaskAnonymous` is drawn from the moderation tier (`canPin` is a per-space promotion since WP-PIN).
   */
  describe('anonymous posts', () => {
    const anonPost = {
      id: 'p3',
      authorId: 'someone',
      associationId: null,
      anonymous: true,
      markdown: 'Secret',
      hiddenByModeration: false,
      scheduledAt: null,
    } as unknown as Partial<Post>;

    it('strips authorId from a regular reader, but never the anonymous flag itself', async () => {
      const { service } = makeService(anonPost, {});
      const shaped = await service.getById('p3', { viewerId: 'reader' });
      expect(shaped).not.toHaveProperty('authorId');
      expect(shaped).toMatchObject({ anonymous: true });
    });

    it('strips authorId from an anonymous reader with no viewerId at all', async () => {
      const { service } = makeService(anonPost, {});
      await expect(service.getById('p3')).resolves.not.toHaveProperty('authorId');
    });

    it('keeps authorId for a content moderator', async () => {
      const { service } = makeService(anonPost, {}, ['bde']);
      await expect(service.getById('p3', { viewerId: 'bde' })).resolves.toMatchObject({
        authorId: 'someone',
      });
    });

    it('keeps authorId for a platform admin', async () => {
      const { service } = makeService(anonPost, {});
      await expect(
        service.getById('p3', { viewerId: 'admin', isGlobalAdmin: true })
      ).resolves.toMatchObject({ authorId: 'someone' });
    });

    it('keeps authorId on a NON-anonymous personal post for everyone, unaffected by this feature', async () => {
      const { service } = makeService(personalPost, {});
      await expect(service.getById('p2', { viewerId: 'reader' })).resolves.toMatchObject({
        authorId: 'someone',
      });
    });

    it("keeps authorId for the post's own author - a moderator is not the only one who may know it was them", async () => {
      // User request, 2026-09-17: "pareil pour le posteur lui-meme quand il voit son post" -
      // the author sees their own real name/avatar too, not the generic anonymous treatment.
      const { service } = makeService(anonPost, {});
      await expect(service.getById('p3', { viewerId: 'someone' })).resolves.toMatchObject({
        authorId: 'someone',
        anonymous: true,
      });
    });

    it('grants canUnmaskAnonymous to a content moderator on an anonymous post', async () => {
      const { service } = makeService(anonPost, {}, ['bde']);
      await expect(service.getById('p3', { viewerId: 'bde' })).resolves.toMatchObject({
        canUnmaskAnonymous: true,
      });
    });

    it('grants canUnmaskAnonymous to a platform admin on an anonymous post', async () => {
      const { service } = makeService(anonPost, {});
      await expect(
        service.getById('p3', { viewerId: 'admin', isGlobalAdmin: true })
      ).resolves.toMatchObject({ canUnmaskAnonymous: true });
    });

    it("withholds canUnmaskAnonymous from the post's own author", async () => {
      const { service } = makeService(anonPost, {});
      await expect(service.getById('p3', { viewerId: 'someone' })).resolves.toMatchObject({
        canUnmaskAnonymous: false,
      });
    });

    it('withholds canUnmaskAnonymous on a post that is not anonymous, even for a moderator', async () => {
      const { service } = makeService(personalPost, {}, ['bde']);
      await expect(service.getById('p2', { viewerId: 'bde' })).resolves.toMatchObject({
        canUnmaskAnonymous: false,
      });
    });
  });

  /**
   * THE WRITER OF AN ASSOCIATION'S POST IS SEEN BY ITS MODERATORS (decision 11 of
   * docs/wiki/moderation-authority.md, owner 2026-11-15) - and by the writer, as an anonymous post's
   * is. Before, the card deleted it for every reader while `/posts/hidden` served it as a raw
   * column: the two screens disagreed about one post.
   */
  describe("an association post's writer (decision 11)", () => {
    const READERS: [string, boolean, { viewerId?: string; isGlobalAdmin?: boolean }][] = [
      ['a BDE moderator whose spaces hold it', true, { viewerId: 'bde' }],
      ['the platform admin', true, { viewerId: 'admin', isGlobalAdmin: true }],
      ['its own writer', true, { viewerId: 'officer' }],
      ['a BDE moderator out of scope', false, { viewerId: 'otherBde' }],
      ['another holder of POST_AS_ASSO', false, { viewerId: 'colleague' }],
      ['a reader', false, { viewerId: 'reader' }],
      ['a signed-out reader', false, {}],
    ];

    it.each(READERS)('by id, %s: writer served = %s', async (_who, served, reader) => {
      const { service } = makeService(
        assoPost,
        { officer: [ASSO], colleague: [ASSO] },
        ['bde'],
        ['otherBde']
      );
      const row = await service.getById('p1', reader);
      expect(row.authorId).toBe(served ? 'officer' : undefined);
      expect('authorId' in row).toBe(served);
    });

    it('a by-id gate asks the audience WITH the link door (owner, 2026-12-23)', async () => {
      const { service, postRepo } = makeService(assoPost, {}, [], []);
      await service.assertVisible('p1', 'reader', 'READ_OR_REACT');
      const audience = ((postRepo.manager.query as jest.Mock).mock.calls as [string][])
        .map(([sql]) => sql)
        .find((sql) => sql.includes('AS visible'));
      // The door's own marker (`postLinkDoorSql`); `post-link-door.integration.spec.ts` runs it.
      expect(audience).toContain("kind IS DISTINCT FROM 'replay'");
    });

    it.each(READERS)('in /posts/hidden, %s: writer served = %s', async (_who, served, reader) => {
      const { service, postRepo } = makeService(
        assoPost,
        { officer: [ASSO], colleague: [ASSO] },
        ['bde'],
        ['otherBde']
      );
      // The list's own statement is not asked here (its scope is the PostgreSQL spec's,
      // `post-openable.integration.spec.ts`): what it returns is a row, and the row is served.
      (postRepo.manager.query as jest.Mock).mockImplementation((sql: string) =>
        Promise.resolve(
          sql.includes('"hiddenByModeration" = true')
            ? [{ ...assoPost, anonymous: false, pendingReportCount: 2 }]
            : []
        )
      );
      const [row] = await service.getHiddenPosts({
        userId: reader.viewerId ?? '',
        isGlobalAdmin: reader.isGlobalAdmin === true,
      });
      expect(row).toMatchObject({ id: 'p1', pendingReportCount: 2 });
      expect(row.authorId).toBe(served ? 'officer' : undefined);
      expect('authorId' in row).toBe(served);
    });

    it.each([
      ['a platform admin', { userId: 'admin', isGlobalAdmin: true }, true],
      ['a moderator whose scope holds the writer', { userId: 'bde', isGlobalAdmin: false }, true],
      ['a moderator who may mute nobody', { userId: 'inst', isGlobalAdmin: false }, false],
    ])('/posts/hidden tells %s whether the writer may be muted: %s', async (_who, scope, can) => {
      const { service, postRepo } = makeService(assoPost, {}, ['bde', 'inst'], [], [], ['bde']);
      (postRepo.manager.query as jest.Mock).mockImplementation((sql: string) =>
        Promise.resolve(
          sql.includes('"hiddenByModeration" = true') ? [{ ...assoPost, anonymous: false }] : []
        )
      );
      const [row] = await service.getHiddenPosts(scope);
      expect(row.canMuteAuthor).toBe(can);
    });

    it('/posts/hidden carries the publishing association (id, name, logo) read from the associations table', async () => {
      const { service, postRepo } = makeService(assoPost, {}, ['bde']);
      const statements: string[] = [];
      (postRepo.manager.query as jest.Mock).mockImplementation((sql: string) => {
        if (!sql.includes('"hiddenByModeration" = true')) return Promise.resolve([]);
        statements.push(sql);
        return Promise.resolve([
          {
            ...assoPost,
            anonymous: false,
            associationName: 'Bureau des Eleves',
            associationLogoUrl: '/api/media/public/bde-logo',
          },
        ]);
      });
      const [row] = await service.getHiddenPosts({ userId: 'bde', isGlobalAdmin: false });
      expect(statements[0]).toContain('LEFT JOIN associations a ON a.id = p."associationId"');
      expect(statements[0]).toContain('a.name AS "associationName"');
      expect(row).toMatchObject({
        associationName: 'Bureau des Eleves',
        associationLogoUrl: '/api/media/public/bde-logo',
      });
    });

    it('/posts/hidden builds every row through the shaping that serves the card - a raw column cannot pass', async () => {
      const { service, postRepo } = makeService(assoPost, {}, ['bde']);
      const rows = [
        { ...assoPost, anonymous: false },
        { ...personalPost, anonymous: true },
      ];
      (postRepo.manager.query as jest.Mock).mockImplementation((sql: string) =>
        Promise.resolve(sql.includes('"hiddenByModeration" = true') ? rows : [])
      );
      const shaping = jest.spyOn(service as never, 'withholdWriterUnlessSeen' as never);
      await service.getHiddenPosts({ userId: 'bde', isGlobalAdmin: false });
      expect(shaping).toHaveBeenCalledTimes(rows.length);
    });
  });
});
