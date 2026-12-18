import { THROTTLER_LIMIT } from '@nestjs/throttler/dist/throttler.constants';
import { ROUTE_PARAMS_KEY } from '../common/route-params';
import {
  TIMETABLE_READS_PER_MINUTE,
  TIMETABLE_TESTS_PER_MINUTE,
  TimetableController,
} from './timetable.controller';

describe('TimetableController', () => {
  it('answers settings and events with Cache-Control: no-store', async () => {
    const service = {
      state: jest.fn(async () => ({ enabled: true, links: [] })),
      events: jest.fn(async () => ({ from: 'a', to: 'b', links: [] })),
    };
    const controller = new TimetableController(service as any);
    const res = { setHeader: jest.fn() };
    await controller.settings('u1', res as any);
    await controller.events('u1', 'a', 'b', res as any);
    expect(res.setHeader).toHaveBeenCalledTimes(2);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(service.events).toHaveBeenCalledWith('u1', 'a', 'b');
  });

  it('rate-limits the outbound reads per user, tighter than the cheap writes', () => {
    const limitOf = (name: keyof TimetableController): number =>
      Reflect.getMetadata(`${THROTTLER_LIMIT}default`, TimetableController.prototype[name]);
    expect(limitOf('events')).toBe(TIMETABLE_READS_PER_MINUTE);
    expect(limitOf('test')).toBe(TIMETABLE_TESTS_PER_MINUTE);
    expect(limitOf('add')).toBe(TIMETABLE_TESTS_PER_MINUTE);
    expect(limitOf('events')).toBeLessThan(limitOf('settings'));
  });

  it('declares its path parameter as a uuid', () => {
    expect(Reflect.getMetadata(ROUTE_PARAMS_KEY, TimetableController)).toEqual({ id: 'uuid' });
  });
});
