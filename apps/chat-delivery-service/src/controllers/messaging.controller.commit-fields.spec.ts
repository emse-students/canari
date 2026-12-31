/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import { MessagingController } from './messaging.controller';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { UserThrottlerGuard } from '../guards/user-throttler.guard';
import { MessagingService } from '../services/messaging.service';

/**
 * `POST /mls/commit` hands the gate the fields the web client sends (`submitCommit`) and nothing
 * else. `ValidateCommitBody.welcome` rides the foreground route only for the ONE device the commit's
 * `admits` names, so a Welcome is never stored for a device the commit does not put in the tree.
 */
describe('MessagingController - POST mls/commit passes a client commit only', () => {
  let controller: MessagingController;
  const validateCommit = jest.fn().mockResolvedValue({ accepted: true, newEpoch: 6 });

  const clientCommit = {
    groupId: 'g1',
    deviceId: 'web-a',
    baseEpoch: 5,
    proto: 'Y29tbWl0',
    senderId: 'alice',
    excludeDeviceIds: ['alice:web-a'],
    groupInfo: 'Z2k=',
    admits: [{ userId: 'bob', deviceId: 'web-b' }],
    removes: [{ userId: 'carol' }],
  };

  beforeEach(async () => {
    validateCommit.mockClear();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [MessagingController],
      providers: [
        {
          provide: MessagingService,
          useValue: { validateCommit } as unknown as MessagingService,
        },
      ],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(UserThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(HeaderAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(MessagingController);
  });

  it('passes every field the web client sends, unchanged', async () => {
    await controller.validateCommit(clientCommit, 'alice');

    expect(validateCommit).toHaveBeenCalledWith(clientCommit, 'alice');
  });

  it('passes afterDrain only when it is exactly true', async () => {
    await controller.validateCommit({ ...clientCommit, afterDrain: true }, 'alice');
    expect(validateCommit).toHaveBeenLastCalledWith({ ...clientCommit, afterDrain: true }, 'alice');
    await controller.validateCommit(
      { ...clientCommit, afterDrain: 'yes' as unknown as boolean },
      'alice'
    );
    expect(validateCommit).toHaveBeenLastCalledWith(clientCommit, 'alice');
  });

  describe('the Welcome of the one device the commit adds', () => {
    const welcome = {
      userId: 'bob',
      deviceId: 'web-b',
      payload: 'd2VsY29tZQ==',
      ratchetTree: 'dHJlZQ==',
    };

    it('is handed to the gate as userId, deviceId, payload and tree, and nothing else', async () => {
      await controller.validateCommit(
        { ...clientCommit, welcome: { ...welcome, extra: 1 } } as never,
        'alice'
      );

      expect(validateCommit).toHaveBeenCalledWith({ ...clientCommit, welcome }, 'alice');
    });

    it('may omit the tree, as the background re-add may', async () => {
      const { ratchetTree: _tree, ...bare } = welcome;
      await controller.validateCommit({ ...clientCommit, welcome: bare }, 'alice');

      expect(validateCommit).toHaveBeenCalledWith({ ...clientCommit, welcome: bare }, 'alice');
    });

    it.each([
      ['a target the commit does not admit', { ...welcome, deviceId: 'web-other' }, undefined],
      ['another person than the one admitted', { ...welcome, userId: 'mallory' }, undefined],
      [
        'a commit that admits two devices',
        welcome,
        [
          { userId: 'bob', deviceId: 'web-b' },
          { userId: 'bob', deviceId: 'web-c' },
        ],
      ],
      ['a commit that admits nobody', welcome, []],
      ['an empty payload', { ...welcome, payload: '' }, undefined],
      ['no payload', { ...welcome, payload: undefined }, undefined],
    ])('is refused with a typed 400 before the gate for %s', async (_why, w, admits) => {
      await expect(
        controller.validateCommit(
          { ...clientCommit, ...(admits ? { admits } : {}), welcome: w } as never,
          'alice'
        )
      ).rejects.toMatchObject({ response: { error: 'welcome_not_admitted' } });
      expect(validateCommit).not.toHaveBeenCalled();
    });

    it('a commit with no admits at all, naming a Welcome, is refused', async () => {
      const { admits: _admits, ...noAdmits } = clientCommit;
      await expect(
        controller.validateCommit({ ...noAdmits, welcome }, 'alice')
      ).rejects.toMatchObject({ response: { error: 'welcome_not_admitted' } });
      expect(validateCommit).not.toHaveBeenCalled();
    });

    it('is absent from what the gate receives when the client sent none', async () => {
      await controller.validateCommit(clientCommit, 'alice');

      expect(validateCommit.mock.calls[0][0]).not.toHaveProperty('welcome');
    });
  });
});
