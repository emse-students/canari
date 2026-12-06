import 'reflect-metadata';
import { BadRequestException, ForbiddenException, Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { AssociationsService } from '../associations/associations.service';
import * as moderationNotice from '../moderation/moderation-notice';
import { InternalModerationController } from './internal-moderation.controller';

/**
 * The question core-service asks before a BDE moderator erases a bio (owner, 2026-11-15, decision 16):
 * the route is internal-only, answers the ONE predicate the mute reads, and forwards its typed refusal.
 */
describe('InternalModerationController', () => {
  const env = { ...process.env };
  const assertModeratesUser = jest.fn();
  const transaction = jest.fn();
  const controller = new InternalModerationController(
    { assertModeratesUser } as unknown as AssociationsService,
    { transaction, manager: { query: jest.fn() } } as unknown as DataSource
  );

  beforeEach(() => {
    process.env.INTERNAL_SECRET = 'shared-secret';
    assertModeratesUser.mockReset().mockResolvedValue(undefined);
    transaction.mockReset();
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  it('answers allowed with the place the moderator acts from, asking in the lowercase spelling', async () => {
    const place = { kind: 'bde', name: 'BDE SE' };
    const read = jest
      .spyOn(moderationNotice, 'actingPlaceOfPersonAct')
      .mockResolvedValue(place as never);
    await expect(
      controller.mayModerateUser('shared-secret', 'TARGET', { moderatorId: 'Mod' })
    ).resolves.toEqual({ allowed: true, place });
    expect(read).toHaveBeenCalledWith(expect.anything(), 'mod', 'target');
    expect(assertModeratesUser).toHaveBeenCalledWith('mod', 'target');
  });

  it('forwards the typed 403 of the predicate untouched', async () => {
    assertModeratesUser.mockRejectedValue(
      new ForbiddenException({ code: 'MODERATION_OUT_OF_SCOPE', message: 'x' })
    );
    const refusal = await controller
      .mayModerateUser('shared-secret', 't', { moderatorId: 'm' })
      .catch((e: unknown) => e);
    expect((refusal as ForbiddenException).getResponse()).toMatchObject({
      code: 'MODERATION_OUT_OF_SCOPE',
    });
  });

  it('refuses a caller without the internal secret, before asking anything', async () => {
    for (const secret of [undefined, '', 'wrong']) {
      await expect(
        controller.mayModerateUser(secret, 't', { moderatorId: 'm' })
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(assertModeratesUser).not.toHaveBeenCalled();
  });

  it('refuses a question naming no moderator as a 400, never an answer', async () => {
    for (const body of [{}, { moderatorId: '  ' }, { moderatorId: 3 }]) {
      await expect(controller.mayModerateUser('shared-secret', 't', body)).rejects.toBeInstanceOf(
        BadRequestException
      );
    }
    expect(assertModeratesUser).not.toHaveBeenCalled();
  });

  describe('the notice of an erased bio', () => {
    const erasureId = '30000000-0000-4000-8000-000000000001';
    const place = { kind: 'bde', name: 'BDE SE' };
    const body = { erasureId, place, reason: ' insult ' };

    it('writes the notice in one transaction, in the lowercase spelling, with the place captured at act time', async () => {
      transaction.mockImplementation((fn: (m: unknown) => unknown) => fn({ query: jest.fn() }));
      const notice = jest.spyOn(moderationNotice, 'noticeBioErased').mockResolvedValue('told');
      await expect(controller.bioErased('shared-secret', 'TARGET', body)).resolves.toEqual({
        told: 'told',
      });
      expect(notice).toHaveBeenCalledWith(expect.anything(), {
        erasureId,
        targetUserId: 'target',
        place,
        reason: 'insult',
      });
    });

    it('refuses a caller without the secret, and a malformed question, before writing anything', async () => {
      const notice = jest.spyOn(moderationNotice, 'noticeBioErased');
      await expect(controller.bioErased('wrong', 't', body)).rejects.toBeInstanceOf(
        ForbiddenException
      );
      for (const bad of [{}, { ...body, erasureId: 'x' }]) {
        await expect(controller.bioErased('shared-secret', 't', bad)).rejects.toBeInstanceOf(
          BadRequestException
        );
      }
      expect(transaction).not.toHaveBeenCalled();
      expect(notice).not.toHaveBeenCalled();
    });
  });
});

/** `assertModeratesUser` composes the door and the scoped predicate, and classifies the refusal. */
describe('AssociationsService.assertModeratesUser', () => {
  const make = (door: boolean, scoped: boolean) => {
    const service = Object.create(AssociationsService.prototype) as AssociationsService;
    const refuse = jest
      .spyOn(service, 'refuseModeration')
      .mockRejectedValue(new ForbiddenException({ code: 'CLASSIFIED' }));
    jest.spyOn(service, 'isContentModerator').mockResolvedValue(door);
    const scope = jest.spyOn(service, 'mayModerateUser').mockResolvedValue(scoped);
    return { service, refuse, scope };
  };

  it('passes a moderator whose scope covers the person', async () => {
    const { service, refuse } = make(true, true);
    await expect(service.assertModeratesUser('m', 't')).resolves.toBeUndefined();
    expect(refuse).not.toHaveBeenCalled();
  });

  it('classifies a refusal for a moderator outside the scope', async () => {
    const { service, refuse } = make(true, false);
    await expect(service.assertModeratesUser('m', 't')).rejects.toBeInstanceOf(ForbiddenException);
    expect(refuse).toHaveBeenCalledWith('m', { kind: 'user', id: 't' });
  });

  it('classifies a refusal for a caller who moderates nowhere, without asking the scope', async () => {
    const { service, refuse, scope } = make(false, true);
    await expect(service.assertModeratesUser('m', 't')).rejects.toBeInstanceOf(ForbiddenException);
    expect(refuse).toHaveBeenCalledTimes(1);
    expect(scope).not.toHaveBeenCalled();
  });
});
