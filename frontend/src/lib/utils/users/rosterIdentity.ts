/**
 * WHAT TELLS TWO MEMBERS OF ONE NAME APART, FOR A ROSTER (D56). The mention list is fed from a
 * conversation's members, not from a directory search, so its rows carry no promo or formation. The
 * profile fetch that already names each member passes through {@link noteRosterIdentity}, which keeps
 * the earliest cursus entry (the server's `earliestCursus` rule) and whether the account is a
 * duplicate waiting for its Alumni merge; the picker reads it back with {@link peekRosterIdentity},
 * never with a request of its own.
 */
import { registerPerReaderCache } from '$lib/utils/sharedCache';
import { Log } from '$lib/utils/Log';

/** The identity facts a picker row may need beside a name. */
export interface RosterIdentity {
  promo: number | null;
  formation: string | null;
  /** The account is the duplicate of an open Alumni merge: the same person as its target. */
  merging: boolean;
}

const identities = new Map<string, RosterIdentity>();
registerPerReaderCache(() => identities.clear());

/** The profile fields this module reads. */
interface IdentitySource {
  promo?: number | null;
  formation?: string | null;
  cursus?: { formation: string; promo: number }[];
  merging?: boolean;
}

/** Keeps the identity of one resolved profile. */
export function noteRosterIdentity(id: string, profile: IdentitySource): void {
  const entries = (Array.isArray(profile.cursus) ? profile.cursus : []).filter(
    (e) => !!e && typeof e.formation === 'string' && e.formation !== '' && Number.isInteger(e.promo)
  );
  const earliest =
    entries.length > 0 ? entries.reduce((a, b) => (b.promo < a.promo ? b : a)) : null;
  const identity: RosterIdentity = {
    promo: earliest ? earliest.promo : (profile.promo ?? null),
    formation: earliest ? earliest.formation : (profile.formation ?? null),
    merging: profile.merging === true,
  };
  Log.d('rosterIdentity', 'noted', { id: id.slice(0, 8), merging: identity.merging });
  identities.set(id.toLowerCase(), identity);
}

/** What is known of `id`, or `null` when its profile has not been read on this device. */
export function peekRosterIdentity(id: string): RosterIdentity | null {
  return identities.get(id.toLowerCase()) ?? null;
}
