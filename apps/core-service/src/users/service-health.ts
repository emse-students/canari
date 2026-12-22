import { Logger } from '@nestjs/common';
import axios from 'axios';
import { chatDeliveryUrl, mediaUrl, socialUrl } from '../internal/service-urls';

/** The services the status page draws a tile for (the gateway's live connections have their own). */
export const SERVICE_HEALTH_IDS = ['core', 'social', 'chat-delivery', 'media'] as const;
export type ServiceHealthId = (typeof SERVICE_HEALTH_IDS)[number];

/** One service's reading: answered healthy or not, and how long the answer took (null: no answer). */
export interface ServiceHealthReading {
  id: ServiceHealthId;
  ok: boolean;
  ms: number | null;
}

/** How long a probe waits: a status page that hangs on a dead service says nothing. */
export const SERVICE_HEALTH_TIMEOUT_MS = 2500;

/** A single probe: resolves when the service is healthy, rejects otherwise. */
export type HealthProbe = () => Promise<unknown>;

/** The liveness URL of each peer service (core-service probes itself through the database instead). */
export function peerHealthUrls(): Record<Exclude<ServiceHealthId, 'core'>, string> {
  return {
    social: socialUrl('health'),
    'chat-delivery': chatDeliveryUrl('health'),
    media: mediaUrl('health'),
  };
}

/** The HTTP probe of `url`: a 2xx is healthy, anything else (a 5xx, a refusal, a timeout) rejects. */
export function httpProbe(url: string): HealthProbe {
  return () => axios.get(url, { timeout: SERVICE_HEALTH_TIMEOUT_MS });
}

/**
 * READS EVERY SERVICE'S HEALTH, each probe on its own: one dead service never hides the others, and a
 * failed probe is a MEASURED `ok: false` (logged), never an absent tile. `now` is injected so a test
 * asserts the duration without a wall clock. Order is {@link SERVICE_HEALTH_IDS}'s.
 */
export async function readServiceHealth(
  probes: Record<ServiceHealthId, HealthProbe>,
  now: () => number,
  logger: Logger
): Promise<ServiceHealthReading[]> {
  return Promise.all(
    SERVICE_HEALTH_IDS.map(async (id): Promise<ServiceHealthReading> => {
      const started = now();
      try {
        await probes[id]();
        return { id, ok: true, ms: Math.max(0, now() - started) };
      } catch (e) {
        logger.warn(
          `[HEALTH] ${id} did not answer healthy after ${Math.max(0, now() - started)} ms: ${e instanceof Error ? e.message : String(e)}`
        );
        return { id, ok: false, ms: null };
      }
    })
  );
}
