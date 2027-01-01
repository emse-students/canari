import { BadRequestException } from '@nestjs/common';
import { parseBody } from '../testing/bodyPipe';
import {
  AckMessagesBodyDto,
  BaseRefreshRequestBodyDto,
  ForegroundCommitBodyDto,
  HistoryBatchBodyDto,
  HistoryRequestBodyDto,
  IntegrityFindingBodyDto,
  NotifyReactionBodyDto,
  OPAQUE_BODY_MAX,
  RowHealthBodyDto,
  SendMessageBodyDto,
  SendWelcomeBodyDto,
  SenderMismatchBodyDto,
  StoreGroupInfoBodyDto,
  UninvitedEntryBodyDto,
  WelcomeRequestBodyDto,
} from './messaging-bodies.dto';

/**
 * The request bodies of the messaging routes: the shape each real client sends is accepted and a
 * key outside it is a 400 (`StrictBody`), so a body is never silently narrowed. The shapes come
 * from `mlsDeliveryApi.ts`, `BaseMlsService.ts`, `ackRetry.ts` and `reactionNotify.ts`.
 */
const refused = (promise: Promise<unknown>) =>
  expect(promise).rejects.toBeInstanceOf(BadRequestException);

describe('messaging request bodies', () => {
  it('POST mls/send: accepts the client frame, answers send_field_refused for a stray key', async () => {
    const body = {
      senderId: 'u1',
      senderDeviceId: 'd1',
      groupId: 'g1',
      proto: 'AAAA',
      silent: false,
      durable: true,
      recipientDevices: ['u2:d2'],
      messageId: 'm1',
      // Declared on the DTO or the whitelist strips it and a reaction wakes nobody.
      notifyUserId: 'u2',
    };
    await expect(parseBody(SendMessageBodyDto, body)).resolves.toMatchObject(body);
    const err = await parseBody(SendMessageBodyDto, { ...body, recipients: [] }).catch(
      (e: BadRequestException) => e
    );
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      error: 'send_field_refused',
    });
    await refused(
      parseBody(SendMessageBodyDto, { ...body, proto: 'x'.repeat(OPAQUE_BODY_MAX + 1) })
    );
    await refused(
      parseBody(SendMessageBodyDto, {
        ...body,
        recipientDevices: Array.from({ length: 993 }, () => 'a'),
      })
    );
  });

  it('POST mls/commit: accepts submitCommit with its Welcome, refuses any stray key', async () => {
    const body = {
      groupId: 'g1',
      deviceId: 'd1',
      baseEpoch: 3,
      proto: 'AAAA',
      senderId: 'u1',
      excludeDeviceIds: ['u1:d1'],
      groupInfo: 'BBBB',
      admits: [{ userId: 'u2', deviceId: 'd2' }],
      removes: [{ userId: 'u3' }, { userId: 'u4', deviceId: 'd4' }],
      invitationSeatGeneration: 2,
      afterDrain: true,
    };
    await expect(parseBody(ForegroundCommitBodyDto, body)).resolves.toMatchObject(body);
    const welcome = { userId: 'u2', deviceId: 'd2', payload: 'AAAA', ratchetTree: 'BBBB' };
    await expect(parseBody(ForegroundCommitBodyDto, { ...body, welcome })).resolves.toMatchObject({
      welcome,
    });
    await refused(parseBody(ForegroundCommitBodyDto, { ...body, welcome: { ...welcome, x: 1 } }));
    await refused(
      parseBody(ForegroundCommitBodyDto, {
        ...body,
        welcome: { ...welcome, payload: 'x'.repeat(OPAQUE_BODY_MAX + 1) },
      })
    );
    await refused(parseBody(ForegroundCommitBodyDto, { ...body, admits: [{ userId: 'u', x: 1 }] }));
    await refused(
      parseBody(ForegroundCommitBodyDto, { ...body, groupInfo: 'x'.repeat(OPAQUE_BODY_MAX + 1) })
    );
  });

  it('POST mls/group-info/:groupId', async () => {
    const body = { groupInfo: 'AAAA', baseEpoch: 4 };
    await expect(parseBody(StoreGroupInfoBodyDto, body)).resolves.toMatchObject(body);
    await refused(parseBody(StoreGroupInfoBodyDto, { ...body, extra: 1 }));
    await refused(
      parseBody(StoreGroupInfoBodyDto, { ...body, groupInfo: 'x'.repeat(OPAQUE_BODY_MAX + 1) })
    );
  });

  it('POST mls/welcome', async () => {
    const body = {
      targetDeviceId: 'd2',
      targetUserId: 'u2',
      senderUserId: 'u1',
      welcomePayload: 'AAAA',
      ratchetTreePayload: 'BBBB',
      groupId: 'g1',
    };
    await expect(parseBody(SendWelcomeBodyDto, body)).resolves.toMatchObject(body);
    await refused(parseBody(SendWelcomeBodyDto, { ...body, extra: 1 }));
    await refused(
      parseBody(SendWelcomeBodyDto, { ...body, welcomePayload: 'x'.repeat(OPAQUE_BODY_MAX + 1) })
    );
  });

  it('POST mls/welcome-request', async () => {
    const body = {
      groupId: 'g1',
      requesterUserId: 'u1',
      requesterDeviceId: 'd1',
      selfJoinIfNobody: true,
      asANewPerson: true,
      spentWelcomeId: 'w1',
      seatAnswers: true,
    };
    await expect(parseBody(WelcomeRequestBodyDto, body)).resolves.toMatchObject(body);
    await refused(parseBody(WelcomeRequestBodyDto, { ...body, extra: 1 }));
  });

  it('POST mls/base-refresh-request', async () => {
    const body = { groupId: 'g1', requesterUserId: 'u1', requesterDeviceId: 'd1' };
    await expect(parseBody(BaseRefreshRequestBodyDto, body)).resolves.toMatchObject(body);
    await refused(parseBody(BaseRefreshRequestBodyDto, { ...body, seatAnswers: true }));
  });

  it('POST mls/history-request', async () => {
    const body = {
      groupId: 'g1',
      requesterUserId: 'u1',
      requesterDeviceId: 'd1',
      exclude: ['u2:d2'],
    };
    await expect(parseBody(HistoryRequestBodyDto, body)).resolves.toMatchObject(body);
    await refused(parseBody(HistoryRequestBodyDto, { ...body, extra: 1 }));
    await refused(
      parseBody(HistoryRequestBodyDto, { ...body, exclude: Array.from({ length: 991 }, () => 'a') })
    );
  });

  it('POST mls/history/batch', async () => {
    const body = {
      groups: [
        { groupId: 'g1', after: '1-0' },
        { groupId: 'g2', limit: 10, until: '9-0' },
      ],
    };
    await expect(parseBody(HistoryBatchBodyDto, body)).resolves.toMatchObject(body);
    await refused(parseBody(HistoryBatchBodyDto, { groups: [{ groupId: 'g1', extra: 1 }] }));
    await refused(
      parseBody(HistoryBatchBodyDto, {
        groups: Array.from({ length: 251 }, () => ({ groupId: 'g' })),
      })
    );
    await refused(parseBody(HistoryBatchBodyDto, { ...body, extra: 1 }));
  });

  it('POST mls/messages/ack', async () => {
    const body = { userId: 'u1', deviceId: 'd1', messageIds: ['a', 'b'] };
    await expect(parseBody(AckMessagesBodyDto, body)).resolves.toMatchObject(body);
    await refused(parseBody(AckMessagesBodyDto, { ...body, extra: 1 }));
    await refused(
      parseBody(AckMessagesBodyDto, { ...body, messageIds: Array.from({ length: 998 }, () => 'a') })
    );
  });

  it('POST mls/notify-reaction', async () => {
    const body = {
      groupId: 'g1',
      targetSenderId: 'u2',
      emoji: 'x',
      messageId: 'm1',
      actorName: 'A',
      at: 5,
    };
    await expect(parseBody(NotifyReactionBodyDto, body)).resolves.toMatchObject(body);
    await refused(parseBody(NotifyReactionBodyDto, { ...body, messagePreview: 'secret' }));
    // Long legitimate emoji must not lose the reaction notice of a 1.12.4 client: a ZWJ family with skin
    // tones and selectors, a subdivision flag (Scotland), and a sequence past the old cap of 20. The
    // validator counts CODE POINTS (`isLength`), so the last one is the case that fails at a cap of 20.
    const family =
      '\u{1F469}\u{1F3FD}\u200D\u{1F469}\u{1F3FD}\u200D\u{1F467}\u{1F3FD}\u200D\u{1F466}\u{1F3FD}\uFE0F\uFE0F\uFE0F';
    const scotland = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}';
    const long = '\u{1F3F4}' + '\u{E0061}'.repeat(24) + '\u{E007F}';
    expect(Array.from(long).length).toBeGreaterThan(20);
    for (const emoji of [family, scotland, long]) {
      await expect(parseBody(NotifyReactionBodyDto, { ...body, emoji })).resolves.toMatchObject({
        emoji,
      });
    }
    await refused(parseBody(NotifyReactionBodyDto, { ...body, emoji: 'x'.repeat(65) }));
  });

  it('the four measurement reports', async () => {
    const mismatch = {
      groupId: 'g',
      path: 'p',
      kind: 'k',
      envelopeUserId: 'u',
      envelopeDeviceId: null,
      verifiedIdentity: null,
    };
    await expect(parseBody(SenderMismatchBodyDto, mismatch)).resolves.toMatchObject(mismatch);
    await refused(parseBody(SenderMismatchBodyDto, { ...mismatch, extra: 1 }));

    const entry = {
      groupId: 'g',
      entrant: 'u:d',
      epoch: 3,
      keyFingerprint: 'f',
      kind: 'returning',
      watchedFromEpoch: null,
    };
    await expect(parseBody(UninvitedEntryBodyDto, entry)).resolves.toMatchObject(entry);
    await refused(parseBody(UninvitedEntryBodyDto, { ...entry, extra: 1 }));

    const health = { kind: 'poison-row', count: 2, errorName: 'E', platform: 'web' };
    await expect(parseBody(RowHealthBodyDto, health)).resolves.toMatchObject(health);
    await refused(parseBody(RowHealthBodyDto, { ...health, extra: 1 }));

    const finding = { kind: 'fork', groupId: 'g', epoch: 1, peer: 'p', detail: 'd', proven: true };
    await expect(parseBody(IntegrityFindingBodyDto, finding)).resolves.toMatchObject(finding);
    await refused(parseBody(IntegrityFindingBodyDto, { ...finding, extra: 1 }));
  });
});
