import { globalSession } from '$lib/stores/globalChatSingleton.svelte';
import { toBase64 } from '$lib/utils/hex';
import { Log } from '$lib/utils/Log';
import type { IdentityCheck } from '../content';
import { identityKey } from './native';
import type { DossierNotes, OpenDossier } from './space.svelte';

/**
 * What the report's identity signature is worth, as the dossier page says it
 * (docs/wiki/vss-referents-space.md, "The screens").
 *
 * - `anonymous`: the report names nobody.
 * - `verified`: THIS PHONE checked the signature against the keys the server lists for the device
 *   today; `holds` is the answer. `disputedBy` names the colleague whose recorded verdict says
 *   otherwise: a record is never believed over a check, it is told.
 * - `recorded`: the device is listed no more, so only the first verdict the referents recorded is
 *   left, NAMED: `holds` is this phone's check of the signature against the key it recorded (false: the
 *   record is broken), null when it recorded that no key matched.
 * - `unchecked`: no key listed and no verdict recorded, or no answer: nothing is shown as proved.
 */
export type IdentityVerdict =
  | { kind: 'anonymous' }
  | { kind: 'verified'; holds: boolean; disputedBy: string | null }
  | { kind: 'recorded'; by: string; holds: boolean | null }
  | { kind: 'unchecked' };

type Claim = { account: string; device: string; signature: string };

/** The first verdict recorded about this claim, with who wrote it, or null. */
function firstRecord(notes: DossierNotes, claim: Claim) {
  const first = notes.checks.find(
    ({ check }) =>
      'account' in check && check.account === claim.account && check.device === claim.device
  );
  return first ? { by: first.account, key: (first.check as { key: string | null }).key } : null;
}

/**
 * Checks the claim against the keys the server lists for its device today: the key that verified it
 * (null when none did), or `undefined` when nothing is listed or nothing answered.
 */
async function checkNow(dossier: OpenDossier, claim: Claim): Promise<string | null | undefined> {
  const listed = await globalSession
    .ensureMls()
    .fetchDeviceSignatureKeys(claim.account, claim.device);
  if (listed.kind !== 'keys' || listed.keys.length === 0) {
    Log.d('VSS', `identity not checked now: ${listed.kind === 'keys' ? 'no key' : 'no answer'}`);
    return undefined;
  }
  return identityKey(dossier.team.hex, dossier.id, claim, listed.keys.map(toBase64));
}

/**
 * Writes the first verdict when none is there yet. Best effort: the verdict shown never depends on it
 * (a later phone checks for itself), so a note that cannot be written now is written by the next one.
 */
async function record(notes: DossierNotes, check: IdentityCheck): Promise<void> {
  if (notes.checks.length > 0) return;
  try {
    await notes.recordCheck(check);
  } catch (e) {
    Log.d('VSS', `the identity verdict was not recorded: ${String(e)}`);
  }
}

/** The claim a report makes, or null when it names nobody. */
function claimOf(dossier: OpenDossier): Claim | null {
  const identity = dossier.report?.identity;
  return identity
    ? { account: identity.account, device: identity.device, signature: identity.signature }
    : null;
}

/**
 * Judges the report's identity on this phone, and records the first verdict if nobody has. Both
 * `dossier` and `notes` must be read already.
 */
export async function judgeIdentity(
  dossier: OpenDossier,
  notes: DossierNotes
): Promise<IdentityVerdict> {
  // A report this phone cannot read says nothing of whom it names: nothing is judged or recorded.
  if (dossier.report === null) return { kind: 'unchecked' };
  const claim = claimOf(dossier);
  if (!claim) {
    await record(notes, { anonymous: true });
    return { kind: 'anonymous' };
  }
  const first = firstRecord(notes, claim);
  const now = await checkNow(dossier, claim);
  if (now !== undefined) {
    await record(notes, { account: claim.account, device: claim.device, key: now });
    const agrees = first === null || first.key === now;
    if (!agrees) Log.w('VSS', 'a recorded identity verdict disagrees with the check of today');
    return { kind: 'verified', holds: now !== null, disputedBy: agrees ? null : first.by };
  }
  if (first === null) return { kind: 'unchecked' };
  if (first.key === null) return { kind: 'recorded', by: first.by, holds: null };
  const held = await identityKey(dossier.team.hex, dossier.id, claim, [first.key]);
  if (held === null) Log.w('VSS', 'a recorded identity verdict does not hold against its key');
  return { kind: 'recorded', by: first.by, holds: held !== null };
}

/**
 * THE DESK WALK's part: the first phone to see a dossier records what it saw of its identity, whether
 * or not anybody opens it, so EVERY dossier gets exactly one verdict note, early - the server cannot
 * tell an identified report by its notes. Nothing is fetched once a verdict is there.
 */
export async function recordFirstSight(dossier: OpenDossier, notes: DossierNotes): Promise<void> {
  if (notes.checks.length > 0 || notes.pending !== null || dossier.report === null) return;
  const claim = claimOf(dossier);
  if (!claim) return record(notes, { anonymous: true });
  const now = await checkNow(dossier, claim);
  if (now !== undefined) {
    await record(notes, { account: claim.account, device: claim.device, key: now });
  }
}
