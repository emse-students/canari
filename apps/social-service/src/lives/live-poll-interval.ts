import { Logger } from '@nestjs/common';
import { LIVE_POLL_TIERS } from './live.constants';

const logger = new Logger('LivePollInterval');

/**
 * HOW LONG A CLIENT WAITS BEFORE ITS NEXT MANIFEST POLL, in ms - told by the server in the manifest
 * (`pollAfterMs`), as `retryAfterMs` is told, so the interval follows the audience without a client
 * release. A pure function of the viewer count ({@link LIVE_POLL_TIERS}): no clock, no per-viewer
 * state. `null` (the broadcaster's count did not answer) gets the first tier, the fastest.
 */
export function livePollAfterMs(viewers: number | null): number {
  const count = viewers ?? 0;
  const tier =
    LIVE_POLL_TIERS.find((t) => count <= t.upTo) ?? LIVE_POLL_TIERS[LIVE_POLL_TIERS.length - 1];
  logger.debug(`[LIVE_POLL] ${count} viewer(s) -> poll every ${tier.ms} ms`);
  return tier.ms;
}
