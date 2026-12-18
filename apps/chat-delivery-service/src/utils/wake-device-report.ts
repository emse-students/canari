import type { WakeDeviceOutcome } from './push-delivery-records';

/**
 * The header an Android device carries on `GET /mls/push/wake` to report what became of the visible
 * wakes it received (`libs/contracts/wake-device-report.json`, docs/wiki/services/chat-delivery-push-delivery-records.md,
 * "What the device reports"). Counts only: `received=3,held=1`.
 */
export const WAKE_DEVICE_REPORT_HEADER = 'x-canari-wake-report';

/** Tokens a report may carry, the contract's. */
export const WAKE_DEVICE_OUTCOMES: readonly WakeDeviceOutcome[] = [
  'failed',
  'foreground',
  'held',
  'received',
  'recovered',
];

/** A device bounds its counters at this; a larger claim is not a count a device made. */
const MAX_COUNT = 1000;

/** The header's value is a handful of pairs: anything longer is not one. */
const MAX_LENGTH = 200;

export interface ParsedWakeDeviceReport {
  /** The counts to add, one per token present. */
  counts: Array<{ outcome: WakeDeviceOutcome; n: number }>;
  /** Pairs read and dropped (unknown token, not a positive whole number within the bound). */
  dropped: number;
}

/**
 * Reads a report header. Never throws: a malformed pair is dropped and counted in `dropped`, so the
 * route can say it once. A repeated token keeps its first value.
 */
export function parseWakeDeviceReport(raw: string | string[] | undefined): ParsedWakeDeviceReport {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const out: ParsedWakeDeviceReport = { counts: [], dropped: 0 };
  if (!value) return out;
  if (value.length > MAX_LENGTH) return { counts: [], dropped: 1 };
  const seen = new Set<string>();
  for (const pair of value.split(',')) {
    const [token, digits, ...rest] = pair.split('=');
    const n = /^[0-9]{1,4}$/.test(digits ?? '') ? Number(digits) : NaN;
    const known = (WAKE_DEVICE_OUTCOMES as readonly string[]).includes(token);
    if (rest.length > 0 || !known || seen.has(token) || !(n >= 1 && n <= MAX_COUNT)) {
      out.dropped++;
      continue;
    }
    seen.add(token);
    out.counts.push({ outcome: token as WakeDeviceOutcome, n });
  }
  return out;
}
