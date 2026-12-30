/// <reference types="jest" />

import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  MessagingService,
  readNotifyUserId,
  reactionNoticeFor,
  CLIENT_SEND_FIELDS,
} from './messaging.service';
import { QueuedMessage } from '../entities/queued-message.entity';
import { GroupMember } from '../entities/group-member.entity';
import { Group } from '../entities/group.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { OneTimeKeyPackage } from '../entities/one-time-key-package.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { PushToken } from '../entities/push-token.entity';
import { MlsCommitLog } from '../entities/mls-commit-log.entity';
import { MlsGroupInfo } from '../entities/mls-group-info.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { NotificationPreference } from '../entities/notification-preference.entity';

const G1 = '0b9f3d7e-1111-4222-8333-444455556666';
const AUTHOR = 'Author-Id';
const REACTOR = 'reactor-id';
const BYSTANDER = 'bystander-id';

/**
 * A REACTION FRAME STAYS SILENT FOR EVERYBODY BUT THE AUTHOR OF THE REACTED-TO MESSAGE (owner,
 * 2026-12-30): the sender names that author in a clear `notifyUserId`, the server wakes their devices
 * visibly - and only if their `reactions` category and the conversation's level allow it - and the
 * emoji never leaves the ciphertext.
 */
describe('a reaction frame names the one account it rings', () => {
  describe('readNotifyUserId', () => {
    it('canonicalises the named account', () => {
      expect(readNotifyUserId({ senderId: REACTOR, notifyUserId: AUTHOR })).toBe('author-id');
    });
    it.each([
      ['absent', {}],
      ['empty', { notifyUserId: '' }],
      ['not a string', { notifyUserId: 7 as unknown as string }],
      ['longer than an account id', { notifyUserId: 'x'.repeat(129) }],
      ['the sender itself', { senderId: 'Reactor-ID', notifyUserId: REACTOR }],
    ])('names nobody when it is %s', (_label, extra) => {
      expect(readNotifyUserId({ senderId: REACTOR, ...extra })).toBeNull();
    });
    it('marks only the named account row, and only on a silent non-handshake frame', () => {
      const body = { senderId: REACTOR, notifyUserId: AUTHOR, silent: true };
      expect(reactionNoticeFor(body, 'AUTHOR-id')).toBe(true);
      expect(reactionNoticeFor(body, BYSTANDER)).toBe(false);
      expect(reactionNoticeFor({ ...body, silent: false }, AUTHOR)).toBe(false);
      expect(reactionNoticeFor({ ...body, isCommit: true }, AUTHOR)).toBe(false);
      expect(reactionNoticeFor({ ...body, isWelcome: true }, AUTHOR)).toBe(false);
    });
    it('is a field a client may set, so the stray-key gate lets it through', () => {
      expect(CLIENT_SEND_FIELDS.has('notifyUserId')).toBe(true);
    });
  });

  describe('delivery', () => {
    let service: MessagingService;
    let disabled: string[];
    let level: string;
    const manager = {
      findOne: jest.fn(async (entity: unknown) => {
        if (entity === GroupMember) return { id: 1, notifLevel: level };
        if (entity === NotificationPreference) return { disabledCategories: disabled };
        return null;
      }),
      query: jest.fn(async () => []),
    };
    const unusedRepo = { find: jest.fn(), findOne: jest.fn(), delete: jest.fn(), save: jest.fn() };
    const row = (recipientId: string, deviceId: string) =>
      ({ id: `${recipientId}-${deviceId}`, recipientId, deviceId, groupId: G1 }) as QueuedMessage;
    const baseRows = [
      row(AUTHOR, 'phone'),
      row(AUTHOR, 'tablet'),
      row(BYSTANDER, 'phone'),
      row(REACTOR, 'phone'),
    ];
    let deliver: jest.SpyInstance;
    const silentOf = () =>
      Object.fromEntries(
        deliver.mock.calls.map(([q, o]) => [
          `${(q as QueuedMessage).recipientId}:${(q as QueuedMessage).deviceId}`,
          (o as { silent: boolean }).silent,
        ])
      );
    const run = (notify: string | null) =>
      (
        service as unknown as {
          deliverQueuedRows: (...a: unknown[]) => Promise<number>;
        }
      ).deliverQueuedRows(
        baseRows.map((r) => ({
          ...r,
          reactionNotice: reactionNoticeFor(
            { senderId: REACTOR, silent: true, ...(notify ? { notifyUserId: notify } : {}) },
            r.recipientId
          ),
        })),
        new Map(),
        true,
        true,
        'trace'
      );

    beforeEach(async () => {
      jest.clearAllMocks();
      disabled = [];
      level = 'all';
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          MessagingService,
          { provide: getRepositoryToken(PushToken), useValue: unusedRepo },
          { provide: getRepositoryToken(Group), useValue: { findOne: jest.fn(), manager } },
          { provide: getRepositoryToken(QueuedMessage), useValue: unusedRepo },
          { provide: getRepositoryToken(GroupMember), useValue: unusedRepo },
          { provide: getRepositoryToken(KeyPackage), useValue: unusedRepo },
          { provide: getRepositoryToken(OneTimeKeyPackage), useValue: unusedRepo },
          { provide: getRepositoryToken(DeviceGroupMembership), useValue: unusedRepo },
          { provide: getRepositoryToken(MlsCommitLog), useValue: unusedRepo },
          { provide: getRepositoryToken(MlsGroupInfo), useValue: unusedRepo },
          { provide: getRepositoryToken(RevokedDevice), useValue: unusedRepo },
          { provide: 'REDIS_CLIENT', useValue: {} },
        ],
      }).compile();
      service = module.get(MessagingService);
      deliver = jest
        .spyOn(
          service as unknown as { deliverQueuedFrame: () => Promise<boolean> },
          'deliverQueuedFrame'
        )
        .mockResolvedValue(false);
    });
    afterEach(() => jest.restoreAllMocks());

    it('rings every device of the named author and nobody else', async () => {
      await run('author-id');
      expect(silentOf()).toEqual({
        [`${AUTHOR}:phone`]: false,
        [`${AUTHOR}:tablet`]: false,
        [`${BYSTANDER}:phone`]: true,
        [`${REACTOR}:phone`]: true,
      });
    });

    it('rings nobody when the frame names nobody', async () => {
      await run(null);
      expect(Object.values(silentOf()).every((s) => s)).toBe(true);
    });

    it('stays silent for an author who switched the reactions category off', async () => {
      disabled = ['reactions'];
      await run('author-id');
      expect(silentOf()[`${AUTHOR}:phone`]).toBe(true);
    });

    it.each(['mentions', 'none'])('stays silent for an author whose level is %s', async (lvl) => {
      level = lvl;
      await run('author-id');
      expect(silentOf()[`${AUTHOR}:phone`]).toBe(true);
    });

    it('asks the preferences once for an author with two devices', async () => {
      await run('author-id');
      // One read of the switches and one of the level, however many devices the author has.
      expect(manager.findOne).toHaveBeenCalledTimes(2);
    });
  });
});
