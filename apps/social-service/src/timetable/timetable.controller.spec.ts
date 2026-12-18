import { THROTTLER_LIMIT } from '@nestjs/throttler/dist/throttler.constants';
import { ROUTE_PARAMS_KEY } from '../common/route-params';
import {
  TIMETABLE_READS_PER_MINUTE,
  TIMETABLE_TESTS_PER_MINUTE,
  TimetableController,
} from './timetable.controller';

describe('TimetableController', () => {
  it('answers settings and feeds with Cache-Control: no-store', async () => {
    const service = {
      state: jest.fn(async () => ({ enabled: true, links: [] })),
      feeds: jest.fn(async () => ({ links: [] })),
    };
    const controller = new TimetableController(service as any);
    const res = { setHeader: jest.fn() };
    await controller.settings('u1', res as any);
    await controller.feeds('u1', res as any);
    expect(res.setHeader).toHaveBeenCalledTimes(2);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(service.feeds).toHaveBeenCalledWith('u1');
  });

  it('rate-limits the outbound reads per user, tighter than the cheap writes', () => {
    const limitOf = (name: keyof TimetableController): number =>
      Reflect.getMetadata(`${THROTTLER_LIMIT}default`, TimetableController.prototype[name]);
    expect(limitOf('feeds')).toBe(TIMETABLE_READS_PER_MINUTE);
    expect(limitOf('test')).toBe(TIMETABLE_TESTS_PER_MINUTE);
    expect(limitOf('add')).toBe(TIMETABLE_TESTS_PER_MINUTE);
    expect(limitOf('feeds')).toBeLessThan(limitOf('settings'));
  });

  it('declares its path parameter as a uuid', () => {
    expect(Reflect.getMetadata(ROUTE_PARAMS_KEY, TimetableController)).toEqual({ id: 'uuid' });
  });
});
