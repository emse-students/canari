import type { DistributionSeat, NoHolderFacts } from '$lib/mls-client/IMlsService';

/**
 * The parsers of the server's no-holder answer, split from `noHolder.svelte.ts` so the MLS service
 * (which also runs in the browser-wide worker, where a Svelte rune module cannot be evaluated) reads
 * the facts without reaching the reactive reading. Pure: no store, no storage.
 */

/** Parses the `facts` of a server answer, `undefined` for anything that is not exactly that shape. */
export function parseNoHolderFacts(raw: unknown): NoHolderFacts | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as { base?: unknown; seat?: unknown; holders?: unknown };
  let base: NoHolderFacts['base'];
  if (r.base === null) base = null;
  else if (
    r.base &&
    typeof r.base === 'object' &&
    Number.isFinite((r.base as { baseEpoch?: unknown }).baseEpoch) &&
    Number.isFinite((r.base as { activeEpoch?: unknown }).activeEpoch)
  ) {
    const b = r.base as { baseEpoch: number; activeEpoch: number };
    base = { baseEpoch: b.baseEpoch, activeEpoch: b.activeEpoch };
  } else return undefined;
  const seat = parseSeat(r.seat);
  const holders = parseHolders(r.holders);
  return seat && holders ? { base, seat, holders } : undefined;
}

/** Parses `holders`; `undefined` (so the whole answer reads as unknown) for any other shape. */
function parseHolders(raw: unknown): NoHolderFacts['holders'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const h = raw as { liveHolderDevices?: unknown; wakeSent?: unknown };
  if (!Number.isInteger(h.liveHolderDevices) || (h.liveHolderDevices as number) < 0) {
    return undefined;
  }
  if (typeof h.wakeSent !== 'boolean') return undefined;
  return { liveHolderDevices: h.liveHolderDevices as number, wakeSent: h.wakeSent };
}

/** Parses a served seat ({@link DistributionSeat}); `undefined` for any other shape. */
export function parseSeat(raw: unknown): DistributionSeat | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const s = raw as { status?: unknown; welcomeQueued?: unknown; addInFlight?: unknown };
  if (s.status === 'none' || s.status === 'active') return { status: s.status };
  if (s.status !== 'pending' || typeof s.welcomeQueued !== 'boolean') return undefined;
  return typeof s.addInFlight === 'boolean'
    ? { status: 'pending', welcomeQueued: s.welcomeQueued, addInFlight: s.addInFlight }
    : { status: 'pending', welcomeQueued: s.welcomeQueued };
}
