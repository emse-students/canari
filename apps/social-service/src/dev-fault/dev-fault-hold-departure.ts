import { AsyncLocalStorage } from 'node:async_hooks';
import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/** The only estate that may arm the seam: the first `FRONTEND_URL` origin's host must be this one. */
export const DEV_FAULT_ESTATE_HOST = 'dev.canari-emse.fr';

/** The query parameter a request carries to ask for the hold (milliseconds). */
export const HOLD_QUERY_PARAM = 'devHoldDepartureMs';

/** The longest hold honoured, so a typo can never wedge a departure for long. */
export const MAX_HOLD_MS = 60_000;

const log = new Logger('DevFault');
const armed = new AsyncLocalStorage<{ holdMs: number }>();

/**
 * True when EVERY `FRONTEND_URL` origin is the dev estate's canonical host: a list that also names
 * another origin (dev first, production second, say) is not the dev estate alone.
 */
export function isDevFaultEstate(frontendUrl: string | undefined): boolean {
  const origins = (frontendUrl ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (origins.length === 0) return false;
  try {
    return origins.every((o) => new URL(o).hostname === DEV_FAULT_ESTATE_HOST);
  } catch {
    return false;
  }
}

/** True only when the switch is exactly `true` AND the estate is dev: both, never either. */
export function devFaultEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.DEV_FAULT_HOLD_DEPARTURE === 'true' && isDevFaultEstate(env.FRONTEND_URL);
}

/**
 * Boot guard. `DEV_FAULT_HOLD_DEPARTURE` set to anything but empty/`false` on an estate that is not
 * dev REFUSES TO BOOT: the seam is impossible to enable elsewhere, and a typo is loud.
 */
export function assertDevFaultConfigured(env: NodeJS.ProcessEnv): boolean {
  const raw = env.DEV_FAULT_HOLD_DEPARTURE;
  if (raw === undefined || raw === '' || raw === 'false') {
    log.log('[DEV_FAULT] hold-departure seam off');
    return false;
  }
  if (!isDevFaultEstate(env.FRONTEND_URL)) {
    throw new Error(
      `DEV_FAULT_HOLD_DEPARTURE is set but FRONTEND_URL is not the dev estate (${DEV_FAULT_ESTATE_HOST}): ` +
        'refusing to boot. This seam exists on the dev estate only.'
    );
  }
  if (raw !== 'true') {
    throw new Error(`DEV_FAULT_HOLD_DEPARTURE must be exactly "true" or empty, got "${raw}"`);
  }
  log.warn('[DEV_FAULT] hold-departure seam ON (dev estate): a request may hold a departure open');
  return true;
}

/** Parses the hold a query value asks for; null when absent, malformed or not positive. */
export function parseHoldMs(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{1,6}$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 ? Math.min(n, MAX_HOLD_MS) : null;
}

/**
 * Express middleware, REGISTERED ONLY when {@link devFaultEnabled}: a request carrying
 * `?devHoldDepartureMs=N` runs inside a scope that asks {@link holdDepartureIfArmed} to wait.
 * Elsewhere the middleware does not exist, so the parameter is an ordinary ignored query value.
 */
export function devFaultMiddleware(req: Request, _res: Response, next: NextFunction): void {
  const holdMs = parseHoldMs(req.query?.[HOLD_QUERY_PARAM]);
  if (holdMs === null) return next();
  log.warn(`[DEV_FAULT] armed hold-departure ${holdMs}ms for ${req.method} ${req.path}`);
  armed.run({ holdMs }, next);
}

/**
 * Called by a departure between its begin (first eviction) and its roster write. A no-op unless the
 * calling request armed the hold, which only the dev-only middleware can do. The wait is a fixed
 * duration, never a release signal: the window it opens is bounded by construction.
 */
export async function holdDepartureIfArmed(label: string): Promise<void> {
  const store = armed.getStore();
  if (!store) return;
  log.warn(`[DEV_FAULT] holding departure open ${store.holdMs}ms (${label})`);
  await new Promise<void>((resolve) => setTimeout(resolve, store.holdMs));
  log.warn(`[DEV_FAULT] departure released (${label})`);
}
