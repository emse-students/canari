/// <reference types="jest" />
import { BadRequestException } from '@nestjs/common';
import { parseBody } from '../testing/bodyPipe';
import {
  CreateDistributionGroupBodyDto,
  MediaReferencesBodyDto,
  NotifyUserBodyDto,
  PresenceAudienceBodyDto,
  PublishDistributionGroupInfoBodyDto,
  RevokedLeavesListsBodyDto,
} from './internal-bodies.dto';

const accepted: Array<[string, new () => object, Record<string, unknown>]> = [
  [
    'push/notify',
    NotifyUserBodyDto,
    { userId: 'u', title: 't', body: '', data: { type: 'x' }, inline: { c: 'y' } },
  ],
  ['shared-conversations', PresenceAudienceBodyDto, { viewerId: 'v', userIds: ['a', 'b'] }],
  ['distribution-groups', CreateDistributionGroupBodyDto, { scope: 'community', scopeId: 'i' }],
  [
    'group-info',
    PublishDistributionGroupInfoBodyDto,
    { groupInfo: 'AAAA', baseEpoch: 3, userId: 'u', deviceId: 'd' },
  ],
  ['media-references', MediaReferencesBodyDto, { ids: ['a'] }],
  ['revoked-leaves-lists', RevokedLeavesListsBodyDto, { groupIds: ['g1', 'g2'] }],
];

describe('internal request bodies', () => {
  it.each(accepted)('%s: the real caller shape is accepted, values kept', async (_n, cls, body) => {
    expect(await parseBody(cls as never, body)).toMatchObject(body);
  });

  it.each(accepted)('%s: a stray key is a 400', async (_n, cls, body) => {
    await expect(parseBody(cls as never, { ...body, extra: 1 })).rejects.toBeInstanceOf(
      BadRequestException
    );
  });

  it('caps the audience at 999, the media ids at 500 and the GroupInfo string', async () => {
    await expect(
      parseBody(PresenceAudienceBodyDto, { userIds: Array.from({ length: 1000 }, () => 'a') })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(RevokedLeavesListsBodyDto, { groupIds: Array.from({ length: 51 }, () => 'a') })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(MediaReferencesBodyDto, { ids: Array.from({ length: 501 }, () => 'a') })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(PublishDistributionGroupInfoBodyDto, { groupInfo: 'A'.repeat(5_000_001) })
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
