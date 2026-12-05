import 'reflect-metadata';
import { BadRequestException, ForbiddenException, Logger } from '@nestjs/common';
import { AssociationsService } from '../associations/associations.service';
import { InternalModerationController } from './internal-moderation.controller';

/**
 * The question core-service asks before a BDE moderator erases a bio (owner, 2026-11-15, decision 16):
 * the route is internal-only, answers the ONE predicate the mute reads, and forwards its typed refusal.
 */
describe('InternalModerationController', () => {
  const env = { ...process.env };
  const assertModeratesUser = jest.fn();
  const controller = new InternalModerationController({
    assertModeratesUser,
  } as unknown as AssociationsService);

  beforeEach(() => {
    process.env.INTERNAL_SECRET = 'shared-secret';
    assertModeratesUser.mockReset().mockResolvedValue(undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  it('answers allowed when the predicate passes, asking it in the lowercase spelling', async () => {
    await expect(
      controller.mayModerateUser('shared-secret', 'TARGET', { moderatorId: 'Mod' })
    ).resolves.toEqual({ allowed: true });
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
