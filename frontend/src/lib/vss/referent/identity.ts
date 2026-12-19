import { globalSession } from '$lib/stores/globalChatSingleton.svelte';
import { toBase64 } from '$lib/utils/hex';
import { Log } from '$lib/utils/Log';
import { identityKey } from './native';
import type { OpenDossier } from './space.svelte';

/**
 * What the report's identity signature is worth, as the dossier page says it.
 *
 * - `anonymous`: the report names nobody.
 * - `checked`: a referent recorded the key that verified it; `holds` is this phone's own check of the
 *   signature against that key, so a forged record is told and not believed.
 * - `refused`: a referent recorded that the device's published keys did not sign it.
 * - `unchecked`: nothing could be checked yet (no key published, or no answer); nothing is recorded,
 *   so the next opening tries again.
 */
export type IdentityVerdict =
  | { kind: 'anonymous' }
  | { kind: 'checked'; by: string; holds: boolean }
  | { kind: 'refused'; by: string }
  | { kind: 'unchecked' };

/**
 * Judges the report's identity: from the first check the log records, or by checking it now against
 * the keys the server lists for the signing device and recording the verdict
 * (docs/wiki/vss-referents-space.md, "The screens").
 */
export async function judgeIdentity(
  dossier: OpenDossier,
  recorded = false
): Promise<IdentityVerdict> {
  const identity = dossier.report?.identity;
  if (!identity) return { kind: 'anonymous' };
  const { account, device } = identity;
  const claim = { account, device, signature: identity.signature };
  const first = dossier.checks.find(
    (c) => c.check.account === account && c.check.device === device
  );
  if (first) {
    if (first.check.key === null) return { kind: 'refused', by: first.account };
    const key = await identityKey(dossier.team.hex, dossier.id, claim, [first.check.key]);
    if (key === null) Log.w('VSS', 'a recorded identity check does not hold against its key');
    return { kind: 'checked', by: first.account, holds: key !== null };
  }
  if (recorded) {
    Log.w('VSS', 'the identity check was recorded and is not in the log read back');
    return { kind: 'unchecked' };
  }
  const published = await globalSession.ensureMls().fetchDeviceSignatureKeys(account, device);
  if (published.kind !== 'keys' || published.keys.length === 0) {
    Log.d('VSS', `identity left unchecked: ${published.kind === 'keys' ? 'no key' : 'no answer'}`);
    return { kind: 'unchecked' };
  }
  const key = await identityKey(dossier.team.hex, dossier.id, claim, published.keys.map(toBase64));
  if (!(await dossier.recordCheck({ account, device, key }))) return { kind: 'unchecked' };
  await dossier.sync();
  return judgeIdentity(dossier, true);
}
