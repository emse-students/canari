import { GUARDS_METADATA } from '@nestjs/common/constants';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { CanaquizEnabledGuard } from './canaquiz-enabled.guard';
import { CanaquizGameController } from './canaquiz-game.controller';

describe('CanaquizGameController', () => {
  it('asks the deploy lock BEFORE the auth guard, like the authoring controller', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, CanaquizGameController) as unknown[];
    expect(guards).toEqual([CanaquizEnabledGuard, NginxAuthGuard]);
  });

  it('hands the caller and the body to the service as they come', async () => {
    const service = {
      createGame: jest.fn().mockResolvedValue({}),
      join: jest.fn().mockResolvedValue({}),
      accessOf: jest.fn().mockResolvedValue({ pseudonyms: false }),
      next: jest.fn().mockResolvedValue({}),
      answer: jest.fn().mockResolvedValue({}),
      setJoinsOpen: jest.fn().mockResolvedValue({}),
    };
    const controller = new CanaquizGameController(service as never);
    await controller.create('u1', 'quiz', { mode: 'phones', guestsAllowed: true });
    await controller.joins('u1', 'game', { open: false });
    await controller.joins('u1', 'game', { open: 'false' }); // only a real true opens
    await controller.join('u2', { code: '123456', pseudonym: 'Zo' });
    await controller.access('u2', '123456');
    await controller.access('u2', undefined as never);
    await controller.next('u1', 'game', { from: 'reveal' });
    await controller.next('u1', 'game', { from: 'question', phase: 'group' });
    await controller.answer('u2', 'game', { questionIndex: 0, answer: { value: true } });
    expect(service.createGame).toHaveBeenCalledWith('u1', 'quiz', 'phones', {
      guestsAllowed: true,
      pseudonyms: false,
    });
    expect(service.setJoinsOpen).toHaveBeenNthCalledWith(1, 'game', 'u1', false);
    expect(service.setJoinsOpen).toHaveBeenNthCalledWith(2, 'game', 'u1', false);
    expect(service.join).toHaveBeenCalledWith('u2', '123456', 'Zo');
    expect(service.accessOf).toHaveBeenNthCalledWith(1, 'u2', '123456');
    expect(service.accessOf).toHaveBeenNthCalledWith(2, 'u2', '');
    expect(service.next).toHaveBeenNthCalledWith(1, 'game', 'u1', 'reveal', undefined);
    expect(service.next).toHaveBeenNthCalledWith(2, 'game', 'u1', 'question', 'group');
    expect(service.answer).toHaveBeenCalledWith('game', 'u2', 0, { value: true });
  });
});

describe('the results of a game (owner, 2026-12-26: an admin does not see an association quiz answers without elevation)', () => {
  it('asks the service with the caller alone, so no admin marker can widen who reads them', async () => {
    const service = { resultsFor: jest.fn().mockResolvedValue({}) };
    const controller = new CanaquizGameController(service as never);
    await controller.results('u1', 'game');
    expect(service.resultsFor).toHaveBeenCalledTimes(1);
    expect(service.resultsFor).toHaveBeenCalledWith('game', 'u1');
    expect(CanaquizGameController.prototype.results.length).toBe(2);
  });
});
