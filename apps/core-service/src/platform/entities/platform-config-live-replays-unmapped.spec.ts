import { getMetadataArgsStorage } from 'typeorm';
import { PlatformConfig } from './platform-config.entity';

/**
 * `platform_config.live_replays_mode` is a dead column (the switch was removed on 2026-12-24) and is
 * UNMAPPED so that the held migration dropping it (docs/wiki/backlog.d/drop-live-replays-mode-column.md)
 * can follow in a LATER release: TypeORM names every mapped column in each SELECT and INSERT, so a
 * drop shipped while an image still maps it fails every platform_config statement. This spec pins
 * the unmapping; re-adding the field fails it.
 */
describe('PlatformConfig live_replays_mode', () => {
  it('is no longer mapped by the entity', () => {
    const mapped = getMetadataArgsStorage()
      .columns.filter((c) => c.target === PlatformConfig)
      .map((c) => c.options.name ?? c.propertyName);
    expect(mapped.length).toBeGreaterThan(5);
    expect(mapped).not.toContain('live_replays_mode');
    expect(mapped).not.toContain('liveReplaysMode');
  });
});
