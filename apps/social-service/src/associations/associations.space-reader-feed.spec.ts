import { InternalServerErrorException } from '@nestjs/common';
import { AssociationsService } from './associations.service';

/**
 * A SPACE-READER FEED FAILS CLOSED (review of #4342): `spaceReader` lifts the anonymous restriction,
 * so it is refused before any query unless a campus AND a formation narrow it.
 */
describe('listAggregatedCalendarFeed with spaceReader', () => {
  const call = (selection: unknown) => {
    const self = { logger: { error: jest.fn() } };
    const run = AssociationsService.prototype.listAggregatedCalendarFeed.call(
      self as unknown as AssociationsService,
      undefined,
      undefined,
      undefined,
      { spaceReader: true, selection } as never
    );
    return { run, self };
  };

  it.each([undefined, {}, { campus: 'saint-etienne' }, { formation: 'ICM' }])(
    'refuses a selection missing a half (%j), and accuses it at error',
    async (selection) => {
      const { run, self } = call(selection);
      await expect(run).rejects.toBeInstanceOf(InternalServerErrorException);
      expect(self.logger.error).toHaveBeenCalled();
    }
  );
});
