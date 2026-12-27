import { ConflictException, ValidationPipe } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { Logger } from '@nestjs/common';
import * as signature from '../lives/live-report-signature';
import { LIVE_KEY_ENCRYPTION_SECRET_ENV, sealLiveKey } from '../lives/live-key-at-rest';
import { AUTO_HIDE_THRESHOLD, ModerationService } from './moderation.service';
import { ModerationController } from './moderation.controller';
import { CreateReportDto } from './dto/moderation.dto';
import { reportInBdeScopeSql } from '../spaces/bde-moderation';
import type { ContentReport } from './entities/content-report.entity';
import type { UserModeration } from './entities/user-moderation.entity';

/** The platform admin's scope: the lists unnarrowed. */
const ADMIN_SCOPE = { userId: 'admin', isGlobalAdmin: true };

/**
 * What the 2026-08-27 report reform changed, and therefore what must not regress:
 * a report is filed ONCE whatever becomes of it, the refusal carries a code rather than a sentence,
 * a person can be reported, and listing reports no longer deletes anything.
 */
describe('ModerationService - reports', () => {
  let service: ModerationService;
  let reportRepo: {
    findOne: jest.Mock;
    find: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    count: jest.Mock;
    manager: { query: jest.Mock; transaction: jest.Mock; getRepository: jest.Mock };
    createQueryBuilder: jest.Mock;
  };
  /** The queue's query builder: `getMany` answers what `find` is mocked to, `where` is recorded. */
  let reportQb: Record<string, jest.Mock>;
  let muteRepo: { findOne: jest.Mock; save: jest.Mock; create: jest.Mock; find: jest.Mock };

  beforeEach(() => {
    reportRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation((row) => row),
      save: jest.fn().mockImplementation((row) => Promise.resolve({ id: 'r1', ...row })),
      count: jest.fn().mockResolvedValue(1),
      manager: {
        query: jest.fn().mockResolvedValue([]),
        transaction: jest.fn(),
        getRepository: jest.fn(),
      },
      createQueryBuilder: jest.fn(() => reportQb),
    };
    reportQb = {};
    for (const m of ['orderBy', 'addOrderBy', 'take', 'skip', 'where'])
      reportQb[m] = jest.fn(() => reportQb);
    reportQb.getMany = jest.fn(() => reportRepo.find());
    // The hide and the republications it drops are one transaction, run on the same query mock.
    reportRepo.manager.transaction.mockImplementation((fn: (m: unknown) => unknown) =>
      fn(reportRepo.manager)
    );
    // A transaction's own view of the report store is the same mock.
    reportRepo.manager.getRepository.mockReturnValue(reportRepo);
    muteRepo = { findOne: jest.fn(), save: jest.fn(), create: jest.fn(), find: jest.fn() };
    service = new ModerationService(
      reportRepo as unknown as Repository<ContentReport>,
      muteRepo as unknown as Repository<UserModeration>,
      {} as never
    );
    answerGate();
  });

  const POST_ID = '00000000-0000-4000-8000-0000000000a1';

  /**
   * Answers the open-a-post gate (`readPostOpenVerdict`) the way the database would: the post row
   * (or the comment's, with its post), the audience term, and the reporter's blocks. Every other
   * query answers nothing. The audience SQL itself is proven against PostgreSQL in
   * `post-openable.integration.spec.ts`; here it is a switch.
   */
  function answerGate(
    opts: {
      post?: Record<string, unknown> | null;
      visible?: boolean;
      blocks?: string[];
      comment?: Record<string, unknown> | null;
    } = {}
  ) {
    const post =
      opts.post === null
        ? null
        : {
            id: POST_ID,
            authorId: 'author',
            associationId: null,
            anonymous: false,
            hiddenByModeration: false,
            scheduledAt: null,
            kind: 'post',
            expiresAt: null,
            ...opts.post,
          };
    reportRepo.manager.query.mockImplementation((sql: string) => {
      if (sql.includes('elem AS comment')) {
        return Promise.resolve(
          post && opts.comment !== null
            ? [{ ...post, comment: opts.comment ?? { id: 'c1', userId: 'real-writer' } }]
            : []
        );
      }
      if (sql.includes('FROM posts p WHERE p.id')) return Promise.resolve(post ? [post] : []);
      if (sql.includes('AS visible'))
        return Promise.resolve([{ visible: opts.visible ?? true, native: opts.visible ?? true }]);
      if (sql.includes('FROM user_blocks')) {
        return Promise.resolve((opts.blocks ?? []).map((otherId) => ({ otherId })));
      }
      return Promise.resolve([]);
    });
  }

  /** A report on `contentType` `contentId` by alice. */
  const report = (contentType: 'post' | 'comment', contentId: string) =>
    service.createReport({ reporterId: 'alice', contentType, contentId, reason: 'spam' });

  describe('a post or a comment is reported only by who may open it (the read gate)', () => {
    it('files a report on a post the reporter may open', async () => {
      await report('post', POST_ID);
      expect(reportRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ contentType: 'post', contentId: POST_ID })
      );
    });

    it.each([
      ['outside its audience', { visible: false }],
      ['hidden by moderation', { post: { hiddenByModeration: true } }],
      ['whose author the reporter blocked, or was blocked by', { blocks: ['author'] }],
      ['scheduled later', { post: { scheduledAt: new Date(Date.now() + 86_400_000) } }],
      ['that does not exist', { post: null }],
    ] as const)('refuses 404 CONTENT_NOT_FOUND on a post %s', async (_case, gate) => {
      answerGate(gate as Parameters<typeof answerGate>[0]);
      await expect(report('post', POST_ID)).rejects.toMatchObject({
        status: 404,
        response: { code: 'CONTENT_NOT_FOUND' },
      });
      expect(reportRepo.save).not.toHaveBeenCalled();
      expect(reportRepo.count).not.toHaveBeenCalled();
    });

    it('asks the audience with the LINK DOOR: a post opened by its link is reported like one opened from the feed', async () => {
      await report('post', POST_ID);
      const audience = (reportRepo.manager.query.mock.calls as [string][])
        .map(([sql]) => sql)
        .find((sql) => sql.includes('AS visible'));
      // The door's own marker (`postLinkDoorSql`): a replay has none.
      expect(audience).toContain("kind IS DISTINCT FROM 'replay'");
    });

    it('refuses a post id that is not one without asking the database', async () => {
      await expect(report('post', 'not-a-uuid')).rejects.toMatchObject({ status: 404 });
      expect(reportRepo.manager.query).not.toHaveBeenCalled();
    });

    it('keeps the block exemption of an anonymous post: a report is no oracle on its author', async () => {
      answerGate({ post: { anonymous: true }, blocks: ['author'] });
      await report('post', POST_ID);
      expect(reportRepo.save).toHaveBeenCalled();
    });

    it('files a report on a comment the reporter is shown', async () => {
      await report('comment', 'c1');
      expect(reportRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ contentType: 'comment', contentId: 'c1' })
      );
    });

    it.each([
      ['under a post outside their audience', { visible: false }],
      ['under a hidden post', { post: { hiddenByModeration: true } }],
      ['under a post whose author a block separates from them', { blocks: ['author'] }],
      ['by a writer a block separates from them', { blocks: ['real-writer'] }],
      ['that does not exist', { comment: null }],
    ] as const)('refuses 404 CONTENT_NOT_FOUND on a comment %s', async (_case, gate) => {
      answerGate(gate as Parameters<typeof answerGate>[0]);
      await expect(report('comment', 'c1')).rejects.toMatchObject({
        status: 404,
        response: { code: 'CONTENT_NOT_FOUND' },
      });
      expect(reportRepo.save).not.toHaveBeenCalled();
    });

    it('files a report on an anonymous comment whose writer is blocked: the read shows it', async () => {
      answerGate({
        blocks: ['real-writer'],
        comment: { id: 'c1', userId: 'real-writer', anonymous: true },
      });
      await report('comment', 'c1');
      expect(reportRepo.save).toHaveBeenCalled();
    });
  });

  describe('createReport', () => {
    it('takes the writer of a reported comment from the stored comment, never from the client', async () => {
      await service.createReport({
        reporterId: 'alice',
        contentType: 'comment',
        contentId: 'c1',
        reason: 'spam',
      });

      expect(reportRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ reportedUserId: 'real-writer' })
      );
    });

    it.each([
      ['a personal post: its author', {}, 'author'],
      [
        'an anonymous personal post: its author still, for the moderators',
        { anonymous: true },
        'author',
      ],
      ["a post in an association's name: nobody", { associationId: 'asso-1' }, null],
    ] as const)(
      'reads who a reported post is about from the post - %s',
      async (_case, post, about) => {
        answerGate({ post });
        await service.createReport({
          reporterId: 'alice',
          contentType: 'post',
          contentId: POST_ID,
          reason: 'spam',
        });

        expect(reportRepo.save).toHaveBeenCalledWith(
          expect.objectContaining({ contentType: 'post', reportedUserId: about })
        );
      }
    );

    describe('what the route takes and answers', () => {
      const route = () =>
        new ModerationController(
          service,
          { isContentModerator: jest.fn() } as never,
          { announceReport: jest.fn() } as never
        );

      it('drops a `reportedUserId` a client sends: who a report is about is not the reporter`s to say', async () => {
        // The service's global pipe (main.ts): unknown fields are stripped, not refused, so a
        // shipped client that still sends it is answered as before.
        const pipe = new ValidationPipe({ whitelist: true, transform: true });
        const dto = (await pipe.transform(
          { contentType: 'post', contentId: POST_ID, reason: 'spam', reportedUserId: 'mallory' },
          { type: 'body', metatype: CreateReportDto }
        )) as CreateReportDto;
        expect(dto).not.toHaveProperty('reportedUserId');

        await route().createReport('alice', dto);
        expect(reportRepo.save).toHaveBeenCalledWith(
          expect.objectContaining({ contentId: POST_ID, reportedUserId: 'author' })
        );
      });

      it('answers the reporter a receipt, never the account behind what they reported', async () => {
        // An anonymous comment is served without its writer; the stored report holds it, for the
        // moderators. The reporter is told the report exists, and nothing about who it names.
        answerGate({ comment: { id: 'c1', userId: 'real-writer', anonymous: true } });
        reportRepo.save.mockImplementation((row) =>
          Promise.resolve({ id: 'r1', status: 'pending', createdAt: new Date(0), ...row })
        );

        const answer = await route().createReport('alice', {
          contentType: 'comment',
          contentId: 'c1',
          reason: 'spam',
        } as CreateReportDto);

        expect(reportRepo.save).toHaveBeenCalledWith(
          expect.objectContaining({ reportedUserId: 'real-writer' })
        );
        expect(answer).toEqual({
          id: 'r1',
          contentType: 'comment',
          contentId: 'c1',
          status: 'pending',
          createdAt: new Date(0),
        });
        expect(JSON.stringify(answer)).not.toContain('real-writer');
      });
    });

    it('refuses a duplicate with a code, not with a sentence a client would have to read', async () => {
      reportRepo.findOne.mockResolvedValue({ id: 'r0', status: 'pending' });

      await expect(
        service.createReport({
          reporterId: 'alice',
          contentType: 'post',
          contentId: POST_ID,
          reason: 'spam',
        })
      ).rejects.toMatchObject({
        response: { code: 'ALREADY_REPORTED' },
      });
    });

    it('answers 409 so the status alone classifies the refusal', async () => {
      reportRepo.findOne.mockResolvedValue({ id: 'r0', status: 'pending' });

      await expect(
        service.createReport({
          reporterId: 'alice',
          contentType: 'post',
          contentId: POST_ID,
          reason: 'spam',
        })
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('refuses a second report even after the first was dismissed - a dismissal is an answer', async () => {
      // The check used to be scoped to `status: 'pending'`, which re-opened the door on every
      // dismissal and let one person file the same accusation indefinitely.
      reportRepo.findOne.mockResolvedValue({ id: 'r0', status: 'dismissed' });

      await expect(
        service.createReport({
          reporterId: 'alice',
          contentType: 'post',
          contentId: POST_ID,
          reason: 'spam',
        })
      ).rejects.toBeInstanceOf(ConflictException);

      expect(reportRepo.findOne).toHaveBeenCalledWith({
        where: { reporterId: 'alice', contentId: POST_ID },
      });
    });

    it('accepts a report targeting a person', async () => {
      await service.createReport({
        reporterId: 'alice',
        contentType: 'user',
        contentId: 'bob',
        reason: 'harassment',
      });

      expect(reportRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ contentType: 'user', contentId: 'bob', reportedUserId: 'bob' })
      );
    });

    it("refuses a report naming the reporter's own account, writing nothing", async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await expect(
        service.createReport({
          reporterId: 'alice',
          contentType: 'user',
          contentId: 'Alice',
          reason: 'harassment',
        })
      ).rejects.toMatchObject({ response: { code: 'REPORT_SELF' } });

      expect(reportRepo.save).not.toHaveBeenCalled();
    });

    describe('a nickname report CARRIES the text its reporter read (migration 258)', () => {
      const SUBJECT = '00000000-0000-4000-8000-0000000000b1@1700000000000';
      const report = (over: Record<string, unknown> = {}) => ({
        reporterId: 'alice',
        contentType: 'nickname' as const,
        contentId: SUBJECT,
        reason: 'harassment',
        ...over,
      });

      beforeEach(() => {
        // The version is shown to the reporter, set by `bob`. The check and the insert share ONE
        // transaction (the member row locked FOR SHARE): the transaction hands the same fakes.
        reportRepo.manager.query.mockResolvedValue([{ setBy: 'bob' }]);
        reportRepo.manager.transaction.mockImplementation(
          async (work: (tx: unknown) => Promise<unknown>) =>
            work({ query: reportRepo.manager.query, getRepository: () => reportRepo })
        );
        jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      });

      it('stores it in the server form of a nickname: normalized, never longer than the rule', async () => {
        await service.createReport(report({ carriedText: '  Chef\u200B du bar ' }));
        expect(reportRepo.save).toHaveBeenCalledWith(
          expect.objectContaining({ contentType: 'nickname', carriedText: 'Chef du bar' })
        );
      });

      it('stores nothing for a report that carries none, or only invisible characters', async () => {
        await service.createReport(report());
        await service.createReport(report({ reporterId: 'carol', carriedText: '\u200B  ' }));
        for (const call of reportRepo.save.mock.calls) {
          expect(call[0].carriedText).toBeNull();
        }
      });

      it('refuses a text past the nickname limit, writing nothing', async () => {
        await expect(
          service.createReport(report({ carriedText: 'x'.repeat(101) }))
        ).rejects.toMatchObject({ response: { code: 'nickname_too_long' } });
        expect(reportRepo.save).not.toHaveBeenCalled();
      });

      it('refuses a carried text on a live chat line too, before its own path stores it', async () => {
        await expect(
          service.createReport({
            reporterId: 'alice',
            contentType: 'live_chat',
            contentId: '33333333-3333-4333-8333-333333333333',
            reason: 'harassment',
            liveId: '22222222-2222-4222-8222-222222222222',
            message: 'line',
            carriedText: 'Chef',
          })
        ).rejects.toMatchObject({ response: { code: 'REPORT_CARRIED_TEXT_NOT_ALLOWED' } });
        expect(reportRepo.save).not.toHaveBeenCalled();
      });

      it('checks the version and files the report in ONE transaction, the member row locked FOR SHARE', async () => {
        await service.createReport(report({ carriedText: 'Chef' }));
        expect(reportRepo.manager.transaction).toHaveBeenCalledTimes(1);
        expect(reportRepo.manager.query.mock.calls[0][0]).toContain('FOR SHARE OF m');
      });

      it('refuses a carried text on any other type of report, writing nothing', async () => {
        // MUTATION: dropping the `else if` branch stores it on a post or a person.
        await expect(
          service.createReport({
            reporterId: 'alice',
            contentType: 'user',
            contentId: 'bob',
            reason: 'harassment',
            carriedText: 'Chef',
          })
        ).rejects.toMatchObject({ response: { code: 'REPORT_CARRIED_TEXT_NOT_ALLOWED' } });
        expect(reportRepo.save).not.toHaveBeenCalled();
      });
    });

    it('auto-hides a post at the threshold, and counts content_reports to decide it', async () => {
      reportRepo.count.mockResolvedValue(5);

      await service.createReport({
        reporterId: 'alice',
        contentType: 'post',
        contentId: POST_ID,
        reason: 'spam',
      });

      expect(reportRepo.count).toHaveBeenCalledWith({
        where: { contentId: POST_ID, status: 'pending' },
      });
      expect(reportRepo.manager.query).toHaveBeenCalledWith(
        expect.stringContaining('hiddenByModeration'),
        [POST_ID]
      );
      // D38: hiding the original removes every republication, in the same transaction.
      expect(reportRepo.manager.query).toHaveBeenCalledWith(
        expect.stringContaining('DELETE FROM post_republications'),
        [POST_ID]
      );
    });

    it('leaves a post alone below the threshold', async () => {
      reportRepo.count.mockResolvedValue(4);

      await service.createReport({
        reporterId: 'alice',
        contentType: 'post',
        contentId: POST_ID,
        reason: 'spam',
      });

      // Only the read gate asked the database: nothing was hidden.
      expect(reportRepo.manager.query).not.toHaveBeenCalledWith(
        expect.stringContaining('hiddenByModeration" = true'),
        expect.anything()
      );
      expect(reportRepo.manager.transaction).not.toHaveBeenCalled();
    });

    describe('a comment (decision 17: the post threshold, the same constant)', () => {
      /** The comments the post row holds under its lock, and what the UPDATE stored. */
      const stored = (comments: unknown[]) => {
        const base = reportRepo.manager.query.getMockImplementation()!;
        reportRepo.manager.query.mockImplementation((sql: string, params?: unknown[]) =>
          sql.includes('FOR UPDATE')
            ? Promise.resolve([{ comments, published: true }])
            : base(sql, params)
        );
      };
      const written = () =>
        reportRepo.manager.query.mock.calls.find(([sql]) =>
          String(sql).startsWith('UPDATE posts SET comments')
        );

      it('hides it on the fifth pending report, in its own transaction', async () => {
        stored([{ id: 'c1', userId: 'real-writer', text: 'x' }]);
        reportRepo.count.mockResolvedValue(AUTO_HIDE_THRESHOLD);
        await report('comment', 'c1');
        expect(reportRepo.count).toHaveBeenCalledWith({
          where: { contentType: 'comment', contentId: 'c1', status: 'pending' },
        });
        const [, params] = written()!;
        const next = JSON.parse(params[1] as string);
        expect(next[0].hidden).toEqual({ by: 'reports', at: expect.any(String) });
        // Nothing is erased: the words stay, to be restored.
        expect(next[0].text).toBe('x');
        expect(params[0]).toBe(POST_ID);
      });

      it('leaves it shown on the fourth report', async () => {
        stored([{ id: 'c1', userId: 'real-writer', text: 'x' }]);
        reportRepo.count.mockResolvedValue(AUTO_HIDE_THRESHOLD - 1);
        await report('comment', 'c1');
        expect(written()).toBeUndefined();
      });

      it('does not overwrite a hide that is already there', async () => {
        stored([{ id: 'c1', hidden: { by: 'author', at: 'earlier' } }]);
        reportRepo.count.mockResolvedValue(AUTO_HIDE_THRESHOLD + 3);
        await report('comment', 'c1');
        expect(written()).toBeUndefined();
      });

      it('never touches a post: a comment report is not a post report', async () => {
        stored([{ id: 'c1' }]);
        reportRepo.count.mockResolvedValue(AUTO_HIDE_THRESHOLD);
        await report('comment', 'c1');
        expect(reportRepo.manager.query).not.toHaveBeenCalledWith(
          expect.stringContaining('hiddenByModeration" = true'),
          expect.anything()
        );
      });
    });

    it('never auto-hides on a report that is not about a post', async () => {
      reportRepo.count.mockResolvedValue(50);

      await service.createReport({
        reporterId: 'alice',
        contentType: 'user',
        contentId: 'bob',
        reason: 'harassment',
      });

      expect(reportRepo.count).not.toHaveBeenCalled();
      expect(reportRepo.manager.query).not.toHaveBeenCalled();
    });
  });

  describe('createReport on a live (WP-L8)', () => {
    const LIVE = '22222222-2222-4222-8222-222222222222';

    it('stores the BROADCASTER read from the live, never the id the client sent, and hides nothing', async () => {
      reportRepo.manager.query
        .mockResolvedValueOnce([{ broadcasterId: 'bob', visible: true }]) // the live
        .mockResolvedValueOnce([]); // no block between alice and bob
      reportRepo.count.mockResolvedValue(50);

      await service.createReport({
        reporterId: 'alice',
        contentType: 'live',
        contentId: LIVE.toUpperCase(),
        reason: 'inappropriate',
      });

      expect(reportRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ contentType: 'live', contentId: LIVE, reportedUserId: 'bob' })
      );
      // A live is CUT by staff, never auto-hidden by a count (no policy says otherwise).
      expect(reportRepo.count).not.toHaveBeenCalled();
    });

    it('lets a viewer the broadcaster REMOVED report the live itself - what they watched before is theirs', async () => {
      reportRepo.manager.query
        .mockResolvedValueOnce([{ broadcasterId: 'bob', visible: true }]) // the live
        .mockResolvedValueOnce([]); // no block between alice and bob

      await service.createReport({
        reporterId: 'alice',
        contentType: 'live',
        contentId: LIVE,
        reason: 'inappropriate',
      });

      // The removal is a chat-line predicate only: the live's own read never consults the list.
      expect(String(reportRepo.manager.query.mock.calls[0][0])).not.toContain(
        'live_removed_viewers'
      );
      expect(reportRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ contentType: 'live', reportedUserId: 'bob' })
      );
    });

    it.each([
      ['an id that is not a uuid', 'not-a-uuid', []],
      ['a live with no row', LIVE, []],
      [
        'a live the reporter cannot see (the rule of a post)',
        LIVE,
        [{ broadcasterId: 'bob', visible: false }],
      ],
    ])('answers 404 LIVE_NOT_FOUND for %s, and files nothing', async (_what, id, rows) => {
      reportRepo.manager.query.mockResolvedValueOnce(rows);

      await expect(
        service.createReport({
          reporterId: 'alice',
          contentType: 'live',
          contentId: id,
          reason: 'spam',
        })
      ).rejects.toMatchObject({ status: 404, response: { code: 'LIVE_NOT_FOUND' } });
      expect(reportRepo.save).not.toHaveBeenCalled();
    });

    it('answers 404 across a block, in either direction, as the live itself does', async () => {
      reportRepo.manager.query
        .mockResolvedValueOnce([{ broadcasterId: 'bob', visible: true }])
        .mockResolvedValueOnce([{ '?column?': 1 }]);

      await expect(
        service.createReport({
          reporterId: 'alice',
          contentType: 'live',
          contentId: LIVE,
          reason: 'spam',
        })
      ).rejects.toMatchObject({ status: 404, response: { code: 'LIVE_NOT_FOUND' } });
    });
  });

  describe('a live chat line (WP-L8b)', () => {
    const LIVE = '22222222-2222-4222-8222-222222222222';
    const MSG = '33333333-3333-4333-8333-333333333333';
    const CLIENT = '44444444-4444-4444-8444-444444444444';
    const report = {
      reporterId: 'alice',
      contentType: 'live_chat' as const,
      contentId: MSG,
      reason: 'spam' as const,
      message: 'hello',
    };

    /** Answers each statement by its table, so the order of the service's reads is free. */
    function answer(opts: { afterRemoval?: boolean }) {
      reportRepo.manager.query.mockImplementation((sql: string) => {
        if (sql.includes('"liveId"::text FROM live_chat_messages')) return [{ liveId: LIVE }];
        // The live's key as migration 110 stores it: sealed, so `openLiveKey` opens it silently.
        if (sql.includes('FROM lives'))
          return [
            {
              broadcasterId: 'bob',
              ...sealLiveKey(LIVE, '00'.repeat(32)),
              liveKey: null,
              visible: true,
            },
          ];
        if (sql.includes('FROM live_chat_messages'))
          return [
            {
              seq: 1,
              authorId: 'carol',
              clientId: CLIENT,
              sealed: Buffer.alloc(40),
              createdAt: new Date(),
              afterRemoval: !!opts.afterRemoval,
            },
          ];
        return [];
      });
    }

    beforeEach(() => {
      process.env.LIVE_REPORT_SIGNING_KEY = 'k'.repeat(64);
      process.env[LIVE_KEY_ENCRYPTION_SECRET_ENV] = 's'.repeat(32);
    });

    afterEach(() => {
      delete process.env[LIVE_KEY_ENCRYPTION_SECRET_ENV];
      jest.restoreAllMocks();
    });

    it('answers 404 LIVE_NOT_FOUND for a line written AFTER the reporter was removed from the live', async () => {
      answer({ afterRemoval: true });

      await expect(service.createReport(report)).rejects.toMatchObject({
        status: 404,
        response: { code: 'LIVE_NOT_FOUND' },
      });
      expect(reportRepo.save).not.toHaveBeenCalled();
    });

    it('lets a removed viewer report a line written BEFORE the removal (the text check then decides)', async () => {
      answer({ afterRemoval: false });
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();

      // The sealed bytes are not a real seal, so passing the removal gate lands on the mismatch.
      await expect(service.createReport(report)).rejects.toMatchObject({
        status: 400,
        response: { code: 'LIVE_CHAT_REPORT_MISMATCH' },
      });
      const lineRead = reportRepo.manager.query.mock.calls.find(([sql]: [string]) =>
        sql.includes('AS "afterRemoval"')
      );
      expect(lineRead?.[1]).toEqual([MSG, 'alice']);
    });

    it('logs a content mismatch at warn ONCE per (reporter, message), then at debug', async () => {
      answer({});
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation();

      for (let i = 0; i < 3; i++) {
        await expect(service.createReport(report)).rejects.toMatchObject({
          status: 400,
          response: { code: 'LIVE_CHAT_REPORT_MISMATCH' },
        });
      }
      expect(warn).toHaveBeenCalledTimes(1);
      expect(debug.mock.calls.filter((c) => String(c[0]).includes('(repeat)'))).toHaveLength(2);

      await expect(service.createReport({ ...report, reporterId: 'dave' })).rejects.toMatchObject({
        status: 400,
      });
      expect(warn).toHaveBeenCalledTimes(2);
    });

    it('bounds the once-only set: past 1000 distinct pairs it is cleared, so the first pair warns again', async () => {
      answer({});
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      jest.spyOn(Logger.prototype, 'debug').mockImplementation();

      for (let i = 0; i < 1000; i++) {
        await expect(
          service.createReport({ ...report, reporterId: `r${i}` })
        ).rejects.toMatchObject({ status: 400 });
      }
      expect(warn).toHaveBeenCalledTimes(1000);
      // The first pair is still remembered while the set is full.
      await expect(service.createReport({ ...report, reporterId: 'r0' })).rejects.toMatchObject({
        status: 400,
      });
      expect(warn).toHaveBeenCalledTimes(1000);
      // The 1001st distinct pair clears the set, so the first pair warns once more.
      await expect(service.createReport({ ...report, reporterId: 'r1000' })).rejects.toMatchObject({
        status: 400,
      });
      await expect(service.createReport({ ...report, reporterId: 'r0' })).rejects.toMatchObject({
        status: 400,
      });
      expect(warn).toHaveBeenCalledTimes(1002);
    });

    it.each([
      ['verified', 'hello'],
      ['altered', null],
      ['key-rotated', null],
      ['unverifiable', null],
    ] as const)(
      'shows the staff preview of a kept line only when its content is verified (%s)',
      async (content, preview) => {
        reportRepo.find.mockResolvedValue([
          {
            id: 'r1',
            contentType: 'live_chat',
            contentId: MSG,
            reporterId: 'alice',
            reason: 'spam',
          },
        ]);
        reportRepo.manager.query.mockImplementation((sql: string) =>
          sql.includes('live_chat_reported_lines')
            ? [
                {
                  reportId: 'r1',
                  liveId: LIVE,
                  messageId: MSG,
                  seq: 1,
                  authorId: 'carol',
                  clientId: CLIENT,
                  sealedSha256: 'x',
                  text: Buffer.from('hello'),
                  messageCreatedAt: new Date(),
                  keptAt: new Date(),
                  authorName: 'Carol',
                },
              ]
            : []
        );
        jest
          .spyOn(signature, 'verifyReportedLine')
          .mockReturnValue({ content, author: 'verified', reporter: 'verified' });

        const [row] = await service.listAllReports(ADMIN_SCOPE);

        expect(row.contentPreview).toBe(preview);
        expect(row.liveChat?.text).toBe('hello');
      }
    );
  });

  describe('listAllReports', () => {
    it('deletes nothing - retention is the weekly cron and not a side effect of reading', async () => {
      reportRepo.find.mockResolvedValue([]);

      await service.listAllReports(ADMIN_SCOPE);

      const statements = reportRepo.manager.query.mock.calls.map((c) => String(c[0]));
      expect(statements.some((sql) => /DELETE/i.test(sql))).toBe(false);
    });

    it('previews a reported person by display name, so a moderator does not read a bare uuid', async () => {
      reportRepo.find.mockResolvedValue([
        { id: 'r1', contentType: 'user', contentId: 'bob', reason: 'harassment' },
      ]);
      reportRepo.manager.query.mockResolvedValue([{ id: 'bob', displayName: 'Bob Martin' }]);

      const [row] = await service.listAllReports(ADMIN_SCOPE);

      expect(row.contentPreview).toBe('Bob Martin');
      expect(row.postId).toBeNull();
    });

    it('falls back to the id when a reported account has no display name', async () => {
      reportRepo.find.mockResolvedValue([
        { id: 'r1', contentType: 'user', contentId: 'bob', reason: 'other' },
      ]);
      reportRepo.manager.query.mockResolvedValue([{ id: 'bob', displayName: null }]);

      const [row] = await service.listAllReports(ADMIN_SCOPE);

      expect(row.contentPreview).toBe('bob');
    });

    // Owner, 2026-11-02: MODERATE is scoped - a BDE reads the reports of its governed spaces only.
    it('narrows the queue to the BDE scope, in SQL, for a moderator who is not the platform admin', async () => {
      await service.listAllReports({ userId: 'bde-mod', isGlobalAdmin: false }, 50, 0);

      expect(reportQb.where).toHaveBeenCalledWith(reportInBdeScopeSql('r', ':scopeModerator'), {
        scopeModerator: 'bde-mod',
      });
    });

    it('leaves the queue whole for the platform admin', async () => {
      await service.listAllReports({ userId: 'admin', isGlobalAdmin: true }, 50, 0);

      expect(reportQb.where).not.toHaveBeenCalled();
    });
  });
});
