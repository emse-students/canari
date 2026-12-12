import { GUARDS_METADATA } from '@nestjs/common/constants';
import { CanaquizEnabledGuard } from './canaquiz-enabled.guard';
import { CanaquizController } from './canaquiz.controller';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';

describe('CanaquizController', () => {
  it('asks the deploy lock BEFORE the auth guard, so a closed estate answers every caller alike', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, CanaquizController) as unknown[];
    expect(guards).toEqual([CanaquizEnabledGuard, NginxAuthGuard]);
  });

  it('hands the caller identity to the service as the headers carry it', async () => {
    const service = {
      listMine: jest.fn().mockResolvedValue([]),
      get: jest.fn().mockResolvedValue({}),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    const controller = new CanaquizController(service as never);
    await controller.list('u1');
    await controller.get('u1', 'true', 'q1');
    await controller.get('u1', undefined, 'q1');
    await controller.remove('u1', 'false', 'q1');
    expect(service.listMine).toHaveBeenCalledWith('u1');
    expect(service.get).toHaveBeenNthCalledWith(1, 'q1', 'u1', true);
    expect(service.get).toHaveBeenNthCalledWith(2, 'q1', 'u1', false);
    expect(service.remove).toHaveBeenCalledWith('q1', 'u1', false);
    expect(controller.status()).toEqual({ enabled: true });
  });
});
