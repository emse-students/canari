import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { UserResourceThrottlerGuard } from '../common/guards/user-resource-throttler.guard';
import { AssociationCreationRequestsController } from './association-creation-requests.controller';
import { AssociationsModule } from './associations.module';
import { AssociationsController } from './associations.controller';

/**
 * The creation-request routes: signed in is the whole door (the DECISION is judged by the service
 * with `mayAct`), the literal path wins over `associations/:id`, and `X-Global-Admin` is read as the
 * exact string `true` and nothing looser.
 */
describe('AssociationCreationRequestsController', () => {
  function make(over: Record<string, unknown> = {}) {
    const service = {
      requestableBdes: jest.fn(async () => [{ id: 'b', name: 'BDE', slug: 'bde' }]),
      pendingAllowance: jest.fn(async () => ({ pending: 1, limit: 3 })),
      file: jest.fn(async () => ({ id: 'r' })),
      mine: jest.fn(async () => []),
      mayDecideSomething: jest.fn(async () => false),
      pendingFor: jest.fn(async () => [{ id: 'r' }]),
      accept: jest.fn(async (..._args: unknown[]) => ({ id: 'r' })),
      refuse: jest.fn(async (..._args: unknown[]) => ({ id: 'r' })),
      withdraw: jest.fn(async () => ({ id: 'r' })),
      ...over,
    };
    return { service, controller: new AssociationCreationRequestsController(service as never) };
  }

  it('guards every route with the auth and the per-user throttle guards, and no role guard', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, AssociationCreationRequestsController);
    expect(guards).toEqual([NginxAuthGuard, UserResourceThrottlerGuard]);
  });

  it('is registered BEFORE the controller whose `:id` route would swallow `requests`', () => {
    expect(Reflect.getMetadata(PATH_METADATA, AssociationCreationRequestsController)).toBe(
      'associations/requests'
    );
    const controllers = Reflect.getMetadata('controllers', AssociationsModule) as unknown[];
    expect(controllers.indexOf(AssociationCreationRequestsController)).toBeGreaterThanOrEqual(0);
    expect(controllers.indexOf(AssociationCreationRequestsController)).toBeLessThan(
      controllers.indexOf(AssociationsController)
    );
  });

  it('answers the form its BDEs and the places the caller has left', async () => {
    const { controller } = make();
    expect(await controller.options('u1')).toEqual({
      bdes: [{ id: 'b', name: 'BDE', slug: 'bde' }],
      pending: 1,
      limit: 3,
    });
  });

  it('shows the queue to nobody who decides nothing', async () => {
    const { controller, service } = make();
    expect(await controller.pending('u1', undefined)).toEqual({ canDecide: false, requests: [] });
    expect(service.pendingFor).not.toHaveBeenCalled();
  });

  it('shows the queue to a decider, scoped by the service', async () => {
    const { controller, service } = make({ mayDecideSomething: jest.fn(async () => true) });
    expect(await controller.pending('m1', undefined)).toEqual({
      canDecide: true,
      requests: [{ id: 'r' }],
    });
    expect(service.pendingFor).toHaveBeenCalledWith('m1', false);
  });

  it('reads X-Global-Admin as exactly "true": a look-alike is not an admin', async () => {
    const { controller, service } = make();
    await controller.accept('u1', 'TRUE', 'r');
    await controller.refuse('u1', '1', 'r', { reason: 'no' });
    await controller.accept('a1', 'true', 'r');
    expect(service.accept.mock.calls.map((c) => c[1])).toEqual([false, true]);
    expect(service.refuse).toHaveBeenCalledWith('u1', false, 'r', 'no');
  });

  it('files, lists and withdraws for the caller only', async () => {
    const { controller, service } = make();
    await controller.file('u1', { name: 'X', type: 'list' });
    await controller.mine('u1');
    await controller.withdraw('u1', 'r');
    expect(service.file).toHaveBeenCalledWith('u1', { name: 'X', type: 'list' });
    expect(service.mine).toHaveBeenCalledWith('u1');
    expect(service.withdraw).toHaveBeenCalledWith('u1', 'r');
  });
});
