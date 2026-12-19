import { globalSession } from '$lib/stores/globalChatSingleton.svelte';
import { currentUserId } from '$lib/stores/userState.svelte';
import { toBase64 } from '$lib/utils/hex';
import { Log } from '$lib/utils/Log';
import type { IdentityCheck } from '../content';
import { readSignerName } from './api';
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
 * - `unchecked`: no key listed and no conclusive verdict recorded, or no answer: nothing is shown as
 *   proved.
 */
export type IdentityVerdict =
  | { kind: 'anonymous' }
  | { kind: 'verified'; holds: boolean; disputedBy: string | null }
  | { kind: 'recorded'; by: string; holds: boolean | null }
  | { kind: 'unchecked' };

type Claim = { account: string; device: string; signature: string };

/**
 * The first CONCLUSIVE verdict recorded about this claim (a key, or none matched), with who wrote it,
 * or null. A verdict that found no key listed concludes nothing: it is there to be the one note.
 */
function firstRecord(notes: DossierNotes, claim: Claim) {
  const [first] = notes.checks;
  if (!first || !('account' in first.check) || 'unlisted' in first.check) return null;
  const { check } = first;
  if (check.account !== claim.account || check.device !== claim.device) return null;
  return { by: first.account, key: check.key };
}

/**
 * What the server lists today: the claim's device keys, or - for a report naming nobody - THIS
 * phone's own, a DECOY. Every opening of every dossier asks the route once, so their COUNT and timing
 * do not sort the dossiers; the route keeps no access line (nginx) and chat-delivery names nobody when
 * it serves it. The decoy does NOT hide anything from a server watching live: it sees who asks, and
 * asking about oneself is the decoy (the chain names referents by their scheme keys, not by the MLS
 * devices this route takes, so no colleague can stand in). Said in
 * docs/wiki/protocols/vss-dossiers-anonymous-path.md, "What the server still learns".
 */
async function lookUp(claim: Claim | null): Promise<'unanswered' | 'unlisted' | Uint8Array[]> {
  const mls = globalSession.ensureMls();
  const own = currentUserId();
  const listed = claim
    ? await mls.fetchDeviceSignatureKeys(claim.account, claim.device)
    : own
      ? await mls.fetchDeviceSignatureKeys(own, mls.getDeviceId())
      : null;
  if (!claim && own === null) Log.w('VSS', 'no decoy lookup: no account signed in');
  if (listed === null || listed.kind !== 'keys') {
    if (claim) Log.d('VSS', 'identity not checked now: no answer');
    return 'unanswered';
  }
  return listed.keys.length > 0 ? listed.keys : 'unlisted';
}

/**
 * Checks the claim against the keys listed today: the key that verified it, null when none did,
 * `unlisted` when the device lists none, `undefined` when nothing answered.
 */
async function checkNow(
  dossier: OpenDossier,
  claim: Claim
): Promise<string | null | 'unlisted' | undefined> {
  const listed = await lookUp(claim);
  if (listed === 'unanswered') return undefined;
  if (listed === 'unlisted') {
    Log.d('VSS', 'identity not checked now: no key listed');
    return 'unlisted';
  }
  return identityKey(dossier.team.hex, dossier.id, claim, listed.map(toBase64));
}

/** The verdict note a check writes: EVERY answer writes one (no answer is tried again later). */
function verdictOf(claim: Claim, now: string | null | 'unlisted'): IdentityCheck {
  const { account, device } = claim;
  return now === 'unlisted' ? { account, device, unlisted: true } : { account, device, key: now };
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

/**
 * A report naming nobody: the decoy lookup, then its note - only when the decoy was answered, as a
 * signed report writes nothing on no answer, so the two kinds are written on the same condition.
 */
async function recordAnonymous(notes: DossierNotes): Promise<void> {
  if ((await lookUp(null)) === 'unanswered') return;
  await record(notes, { anonymous: true });
}

/**
 * The name of the account the report says signed it, null for a report naming nobody or an account
 * no longer there. Asked under `/api/vss/` (no access line, never `/api/users`, which keeps one), and
 * asked for EVERY report: one naming nobody asks this phone's own account, a decoy with the same
 * limit as the keys' (`lookUp`).
 */
export async function signerNameOf(dossier: OpenDossier): Promise<string | null> {
  const claim = claimOf(dossier);
  const asked = claim?.account ?? currentUserId();
  if (asked === null) return null;
  const name = await readSignerName(dossier.id, asked);
  return claim ? name : null;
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
    await recordAnonymous(notes);
    return { kind: 'anonymous' };
  }
  const first = firstRecord(notes, claim);
  const now = await checkNow(dossier, claim);
  if (now !== undefined) await record(notes, verdictOf(claim, now));
  if (now !== undefined && now !== 'unlisted') {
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
 * tell an identified report by its notes, nor by the lookup (a decoy for an anonymous one). Nothing
 * is fetched once a verdict is there; a lookup nobody answered is tried again at the next walk.
 */
export async function recordFirstSight(dossier: OpenDossier, notes: DossierNotes): Promise<void> {
  if (notes.checks.length > 0 || notes.pending !== null || dossier.report === null) return;
  const claim = claimOf(dossier);
  if (!claim) return recordAnonymous(notes);
  const now = await checkNow(dossier, claim);
  if (now !== undefined) await record(notes, verdictOf(claim, now));
}
