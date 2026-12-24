import { ValidationPipe } from '@nestjs/common';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../../validation-pipe-options';
import {
  ALUMNI_DUPLICATES_MAX,
  AlumniDuplicatesFoundBodyDto,
  BioErasedBodyDto,
  ChannelReadBodyDto,
  QUEUE_DELETE_MEDIA_IDS_MAX,
  QueueMediaDeleteBodyDto,
} from '../../internal/internal-bodies.dto';
import { ChannelVoteBodyDto } from './channel-bodies.dto';
import {
  CHANNEL_ACCESS_USER_IDS_MAX,
  CHANNEL_MENTION_IDS_MAX,
  CHANNEL_ORDER_IDS_MAX,
  CHANNEL_POLL_OPTIONS_MAX,
  CHANNEL_VOTE_OPTIONS_MAX,
  ReorderChannelsDto,
  ReorderWorkspacesDto,
  SendChannelMessageDto,
  UpdateChannelAccessDto,
} from './channel.dto';
import { SetRoleLabelDto } from './channel-permission.dto';

const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
const run = (metatype: new () => object, value: unknown) =>
  pipe.transform(value, { type: 'body', metatype });
const ids = (n: number) => Array.from({ length: n }, (_, i) => `id-${i}`);

describe('channel and internal bodies are classes the WAF guard can measure', () => {
  it.each([
    ['ReorderChannelsDto', ReorderChannelsDto, 'orderedIds', CHANNEL_ORDER_IDS_MAX, {}],
    ['ReorderWorkspacesDto', ReorderWorkspacesDto, 'orderedIds', CHANNEL_ORDER_IDS_MAX, {}],
    [
      'UpdateChannelAccessDto',
      UpdateChannelAccessDto,
      'allowedUserIds',
      CHANNEL_ACCESS_USER_IDS_MAX,
      { isPrivate: true },
    ],
    [
      'SendChannelMessageDto',
      SendChannelMessageDto,
      'mentionedUserIds',
      CHANNEL_MENTION_IDS_MAX,
      {},
    ],
    ['ChannelVoteBodyDto', ChannelVoteBodyDto, 'optionIds', CHANNEL_VOTE_OPTIONS_MAX, {}],
    [
      'AlumniDuplicatesFoundBodyDto',
      AlumniDuplicatesFoundBodyDto,
      'duplicateUuids',
      ALUMNI_DUPLICATES_MAX,
      {},
    ],
    [
      'QueueMediaDeleteBodyDto',
      QueueMediaDeleteBodyDto,
      'mediaIds',
      QUEUE_DELETE_MEDIA_IDS_MAX,
      {},
    ],
  ] as const)(
    '%s: accepts a full array and refuses one more entry',
    async (_n, dto, key, max, rest) => {
      await expect(run(dto, { ...rest, [key]: ids(max) })).resolves.toBeDefined();
      await expect(run(dto, { ...rest, [key]: ids(max + 1) })).rejects.toMatchObject({
        status: 400,
      });
    }
  );

  it('keeps every leaf under the ceiling when the arrays that share a body are full', () => {
    // The scalar leaves beside the access list are isPrivate, writePolicy and baseAccessRevision.
    expect(CHANNEL_ACCESS_USER_IDS_MAX + 3).toBeLessThanOrEqual(1000);
    expect(CHANNEL_ORDER_IDS_MAX).toBeLessThanOrEqual(1000);
    // A message: mentions + poll options + 13 scalars + the poll's two scalars.
    expect(CHANNEL_MENTION_IDS_MAX + CHANNEL_POLL_OPTIONS_MAX + 15).toBeLessThanOrEqual(1000);
  });

  it('never refuses a message for a mention list the service truncates at 500', async () => {
    await expect(run(SendChannelMessageDto, { mentionedUserIds: ids(600) })).resolves.toBeDefined();
  });

  it('leaves a wrong type to the handler, so its typed refusal stays reachable', async () => {
    await expect(run(AlumniDuplicatesFoundBodyDto, { duplicateUuids: 'x' })).resolves.toMatchObject(
      {
        duplicateUuids: 'x',
      }
    );
    await expect(run(QueueMediaDeleteBodyDto, { mediaIds: { a: 1 } })).resolves.toBeDefined();
    // Above the handler's own bound (200 and 50) and under the ceiling: the handler answers.
    await expect(
      run(AlumniDuplicatesFoundBodyDto, { duplicateUuids: ids(201) })
    ).resolves.toBeDefined();
    await expect(run(QueueMediaDeleteBodyDto, { mediaIds: ids(51) })).resolves.toBeDefined();
    await expect(run(SendChannelMessageDto, { poll: 'x' })).resolves.toBeDefined();
    await expect(run(BioErasedBodyDto, { place: 'x' })).resolves.toBeDefined();
  });

  it('bounds the options of a poll nested in a message', async () => {
    const base = { senderId: 'u', ciphertext: 'c', nonce: 'n' };
    await expect(
      run(SendChannelMessageDto, {
        ...base,
        poll: { optionIds: ids(CHANNEL_POLL_OPTIONS_MAX), multipleChoice: false },
      })
    ).resolves.toBeDefined();
    await expect(
      run(SendChannelMessageDto, {
        ...base,
        poll: { optionIds: ids(CHANNEL_POLL_OPTIONS_MAX + 1) },
      })
    ).rejects.toMatchObject({ status: 400 });
  });

  it('keeps every field a message send reads and drops the ones it does not', async () => {
    const sent = {
      senderId: 'u',
      ciphertext: 'c',
      nonce: 'n',
      senderSessionId: 's',
      messageIndex: 3,
      signature: 'sig',
      messageId: 'm',
      poll: { optionIds: ['a', 'b'], multipleChoice: true, endsAt: null },
      reelMediaId: 'r',
      mentionedUserIds: ['x'],
      mentionsEveryone: true,
      silent: false,
      seedFrame: 'f',
      seedGroupId: 'g',
    };
    const out = (await run(SendChannelMessageDto, { ...sent, stray: 1 })) as Record<
      string,
      unknown
    >;
    expect(out).toMatchObject(sent);
    expect(out).not.toHaveProperty('stray');
  });

  it('lets a null label and an absent body field through, so the handler keeps its typed 400', async () => {
    await expect(run(SetRoleLabelDto, { label: null })).resolves.toMatchObject({ label: null });
    await expect(run(ChannelReadBodyDto, {})).resolves.toBeDefined();
  });

  it('keeps the place of a bio erasure as a two-leaf object', async () => {
    const out = (await run(BioErasedBodyDto, {
      erasureId: 'e',
      place: { kind: 'space', name: 'N', stray: 1 },
      reason: 'r',
    })) as { place: Record<string, unknown> };
    expect(out.place).toMatchObject({ kind: 'space', name: 'N' });
    expect(out.place).not.toHaveProperty('stray');
  });
});
