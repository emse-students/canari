/// <reference types="jest" />

/**
 * `POST media/internal/reclaim-orphans`: `apply: true` is refused while `MEDIA_ORPHAN_RECLAIM_APPLY`
 * is off, so a manual call does not get around the owner's switch.
 */
import { BadRequestException } from '@nestjs/common';
import { MediaController } from './media.controller';
import type { MediaService } from './media.service';

const SECRET = 'reclaim-secret';

function build() {
  const svc = { reclaimOrphans: jest.fn(() => Promise.resolve({ applied: false })) };
  const controller = new MediaController(svc as unknown as MediaService, {} as never, {} as never);
  return { controller, svc };
}

const prevSecret = process.env.INTERNAL_SECRET;
const prevSwitch = process.env.MEDIA_ORPHAN_RECLAIM_APPLY;
beforeAll(() => {
  process.env.INTERNAL_SECRET = SECRET;
});
afterEach(() => {
  if (prevSwitch === undefined) delete process.env.MEDIA_ORPHAN_RECLAIM_APPLY;
  else process.env.MEDIA_ORPHAN_RECLAIM_APPLY = prevSwitch;
});
afterAll(() => {
  if (prevSecret === undefined) delete process.env.INTERNAL_SECRET;
  else process.env.INTERNAL_SECRET = prevSecret;
});

describe('POST media/internal/reclaim-orphans', () => {
  it('refuses apply while the switch is off, and runs the dry-run', async () => {
    delete process.env.MEDIA_ORPHAN_RECLAIM_APPLY;
    const { controller, svc } = build();
    await expect(controller.reclaimOrphans({ apply: true }, SECRET)).rejects.toBeInstanceOf(
      BadRequestException
    );
    expect(svc.reclaimOrphans).not.toHaveBeenCalled();
    await controller.reclaimOrphans({}, SECRET);
    expect(svc.reclaimOrphans).toHaveBeenCalledWith(false);
  });

  it('honours apply once the switch is on', async () => {
    process.env.MEDIA_ORPHAN_RECLAIM_APPLY = '1';
    const { controller, svc } = build();
    await controller.reclaimOrphans({ apply: true }, SECRET);
    expect(svc.reclaimOrphans).toHaveBeenCalledWith(true);
  });
});
